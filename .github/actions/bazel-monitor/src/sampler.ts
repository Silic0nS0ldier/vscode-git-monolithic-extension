import { execFileSync } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import * as fs from "node:fs/promises";
import * as path from "node:path";

const CLOCK_TICKS = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim());
const BAZEL_SANDBOX_CGROUP = /(?:^|\/)blaze_[^/]+_spawns\.slice\/sandbox_[^/]+\.scope$/u;
const PSS_SAMPLE_INTERVAL_MS = 1000;
let nextPssSampleMs = 0;

interface ProcessInfo {
    argv: string[];
    cpuUsec: number;
    ioBytes: Record<string, number>;
    pid: number;
    ppid: number;
    pssBytes: number;
    rssBytes: number;
    threads: number;
}

interface CgroupGroup {
    cgroupPath: string;
    processes: ProcessInfo[];
}

async function readText(filePath: string): Promise<string | undefined> {
    try {
        return await fs.readFile(filePath, "utf8");
    } catch (error) {
        if (
            error instanceof Error
            && "code" in error
            && (error.code === "ENOENT" || error.code === "ESRCH" || error.code === "EACCES")
        ) {
            return undefined;
        }
        throw error;
    }
}

function parseKeyValues(text: string | undefined): Record<string, number> {
    const result: Record<string, number> = {};
    for (const line of (text ?? "").split("\n")) {
        const [key, value] = line.trim().split(/\s+/, 2);
        if (key && value !== undefined) {
            result[key] = Number(value);
        }
    }
    return result;
}

function parseIo(text: string | undefined): Record<string, Record<string, number>> {
    const result: Record<string, Record<string, number>> = {};
    for (const line of (text ?? "").split("\n")) {
        const [device, ...parts] = line.trim().split(/\s+/);
        if (!device) {
            continue;
        }
        result[device] = Object.fromEntries(parts.map(value => {
            const separator = value.indexOf("=");
            return [value.slice(0, separator), Number(value.slice(separator + 1))];
        }));
    }
    return result;
}

interface PressureReading {
    avg10: number;
    avg60: number;
    avg300: number;
    total: number;
}

function parsePressure(text: string | undefined): Record<string, PressureReading> | undefined {
    if (text === undefined) {
        return undefined;
    }
    const result: Record<string, PressureReading> = {};
    for (const line of text.split("\n")) {
        const [kind, ...values] = line.trim().split(/\s+/);
        if (!kind || values.length === 0) {
            continue;
        }
        const parsed = Object.fromEntries(values.map(value => {
            const separator = value.indexOf("=");
            return [value.slice(0, separator), Number(value.slice(separator + 1))];
        }));
        result[kind] = {
            avg10: parsed.avg10 ?? 0,
            avg60: parsed.avg60 ?? 0,
            avg300: parsed.avg300 ?? 0,
            total: parsed.total ?? 0,
        };
    }
    return result;
}

async function readProcess(pid: number): Promise<ProcessInfo | undefined> {
    const [cmdline, stat, status, io] = await Promise.all([
        readText(`/proc/${pid}/cmdline`),
        readText(`/proc/${pid}/stat`),
        readText(`/proc/${pid}/status`),
        readText(`/proc/${pid}/io`),
    ]);
    if (cmdline === undefined) {
        return undefined;
    }
    const statusValues = Object.fromEntries(
        (status ?? "")
            .split("\n")
            .filter(line => line.includes(":"))
            .map(line => {
                const separator = line.indexOf(":");
                return [line.slice(0, separator), line.slice(separator + 1).trim()];
            }),
    );
    const ioValues = Object.fromEntries(
        (io ?? "")
            .split("\n")
            .filter(line => line.includes(":"))
            .map(line => {
                const separator = line.indexOf(":");
                return [line.slice(0, separator), Number(line.slice(separator + 1).trim())];
            }),
    );
    const statFields = stat?.slice(stat.lastIndexOf(")") + 2).split(/\s+/) ?? [];
    const cpuTicks = Number(statFields[11] ?? 0) + Number(statFields[12] ?? 0);
    return {
        argv: cmdline.split("\0").filter(Boolean),
        cpuUsec: cpuTicks * 1_000_000 / CLOCK_TICKS,
        ioBytes: ioValues,
        pid,
        ppid: Number(statusValues.PPid ?? 0),
        pssBytes: 0,
        rssBytes: Number(statusValues.VmRSS?.split(/\s+/, 1)[0] ?? 0) * 1024,
        threads: Number(statusValues.Threads ?? 0),
    };
}

async function readProcessPss(pid: number): Promise<number | undefined> {
    const smaps = await readText(`/proc/${pid}/smaps_rollup`);
    const pss = smaps?.match(/^Pss:\s+(\d+)\s+kB$/mu)?.[1];
    return pss === undefined ? undefined : Number(pss) * 1024;
}

async function listProcesses(): Promise<Map<number, ProcessInfo>> {
    const entries = await fs.readdir("/proc", { withFileTypes: true });
    const pids = entries.filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name))
        .map(entry => Number(entry.name));
    const processes = new Map<number, ProcessInfo>();
    await Promise.all(pids.map(async pid => {
        const processInfo = await readProcess(pid);
        if (processInfo) {
            processes.set(pid, processInfo);
        }
    }));
    return processes;
}

function isBazelProcess(processInfo: ProcessInfo): boolean {
    const command = processInfo.argv.join(" ");
    return /(?:^|\/)bazel(?:isk)?(?:\s|$)|bazel\(.+\)/.test(command);
}

function bazelDescendants(processes: Map<number, ProcessInfo>, bazelClientPid: number): Set<number> {
    const bazelPids = new Set([bazelClientPid]);
    for (const processInfo of processes.values()) {
        if (isBazelProcess(processInfo)) {
            bazelPids.add(processInfo.pid);
        }
    }

    const descendants = new Set(bazelPids);
    let changed = true;
    while (changed) {
        changed = false;
        for (const processInfo of processes.values()) {
            if (!descendants.has(processInfo.pid) && descendants.has(processInfo.ppid)) {
                descendants.add(processInfo.pid);
                changed = true;
            }
        }
    }
    return descendants;
}

async function processCgroup(pid: number, cgroupRoot: string): Promise<string | undefined> {
    const text = await readText(`/proc/${pid}/cgroup`);
    if (text === undefined) {
        return undefined;
    }
    for (const line of text.split("\n")) {
        const [controllers, cgroupPath] = line.split(":").slice(1);
        if (controllers === "" && cgroupPath) {
            return cgroupPath === "/" ? cgroupRoot : cgroupPath.startsWith("/")
                ? `${cgroupRoot}${cgroupPath}`
                : `${cgroupRoot}/${cgroupPath}`;
        }
    }
    return undefined;
}

async function readCgroup(directory: string) {
    const [
        memoryMax,
        memoryCurrent,
        memoryPeak,
        memoryEvents,
        cpuStat,
        ioStat,
        cpuPressure,
        memoryPressure,
        ioPressure,
    ] = await Promise.all([
        readText(path.join(directory, "memory.max")),
        readText(path.join(directory, "memory.current")),
        readText(path.join(directory, "memory.peak")),
        readText(path.join(directory, "memory.events")),
        readText(path.join(directory, "cpu.stat")),
        readText(path.join(directory, "io.stat")),
        readText(path.join(directory, "cpu.pressure")),
        readText(path.join(directory, "memory.pressure")),
        readText(path.join(directory, "io.pressure")),
    ]);
    return {
        cpuStat: parseKeyValues(cpuStat),
        cpuPressure: parsePressure(cpuPressure),
        ioStat: parseIo(ioStat),
        ioPressure: parsePressure(ioPressure),
        memoryCurrentBytes: memoryCurrent === undefined ? undefined : Number(memoryCurrent.trim()),
        memoryEvents: parseKeyValues(memoryEvents),
        memoryMax: memoryMax?.trim(),
        memoryPeakBytes: memoryPeak === undefined ? undefined : Number(memoryPeak.trim()),
        memoryPressure: parsePressure(memoryPressure),
    };
}

async function discoverRelevantGroups(
    bazelClientPid: number,
    cgroupRoot: string,
    samplePss: boolean,
): Promise<Map<string, CgroupGroup>> {
    const processes = await listProcesses();
    const descendants = bazelDescendants(processes, bazelClientPid);
    const groups = new Map<string, CgroupGroup>();

    for (const pid of descendants) {
        const processInfo = processes.get(pid);
        if (!processInfo || processInfo.pid === bazelClientPid || isBazelProcess(processInfo)) {
            continue;
        }
        const cgroupPath = await processCgroup(pid, cgroupRoot);
        if (!cgroupPath || !BAZEL_SANDBOX_CGROUP.test(cgroupPath)) {
            continue;
        }
        if (samplePss) {
            processInfo.pssBytes = (await readProcessPss(pid)) ?? processInfo.rssBytes;
        }
        let group = groups.get(cgroupPath);
        if (!group) {
            group = { cgroupPath, processes: [] };
            groups.set(cgroupPath, group);
        }
        group.processes.push(processInfo);
    }
    return groups;
}

export async function sampleCgroups(
    outputFile: FileHandle,
    bazelClientPid: number,
    cgroupRoot = "/sys/fs/cgroup",
): Promise<void> {
    const timestampMs = Date.now();
    const samplePss = timestampMs >= nextPssSampleMs;
    if (samplePss) {
        nextPssSampleMs = timestampMs + PSS_SAMPLE_INTERVAL_MS;
    }
    const groups = await discoverRelevantGroups(bazelClientPid, cgroupRoot, samplePss);
    const writes = [];
    for (const group of groups.values()) {
        const actionCgroup = group.cgroupPath !== cgroupRoot;
        const metrics = actionCgroup ? await readCgroup(group.cgroupPath) : {};
        writes.push(outputFile.write(`${
            JSON.stringify({
                ...metrics,
                actionCgroup,
                cgroupPath: path.relative(cgroupRoot, group.cgroupPath) || ".",
                processCpuUsec: group.processes.reduce((total, item) => total + item.cpuUsec, 0),
                processPssBytes: group.processes.reduce((total, item) => total + item.pssBytes, 0),
                processRssBytes: group.processes.reduce((total, item) => total + item.rssBytes, 0),
                processes: group.processes,
                timestampMs,
            })
        }\n`));
    }
    await Promise.all(writes);
}
