import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as process from "node:process";
import { loadExecutionLog, type SpawnAction } from "./execution-log.ts";

interface ProcessSample {
    argv: string[];
    cpuUsec: number;
    ioBytes: Record<string, number>;
    pid: number;
    ppid: number;
    rssBytes: number;
    threads: number;
}

interface PressureReading {
    avg10: number;
    avg60: number;
    avg300: number;
    total: number;
}

interface ResourceSample {
    actionCgroup: boolean;
    cgroupPath: string;
    cpuStat?: Record<string, number>;
    cpuPressure?: Record<string, PressureReading>;
    ioStat?: Record<string, Record<string, number>>;
    ioPressure?: Record<string, PressureReading>;
    memoryMax?: string;
    memoryCurrentBytes?: number;
    memoryEvents?: Record<string, number>;
    memoryPeakBytes?: number;
    memoryPressure?: Record<string, PressureReading>;
    processCpuUsec: number;
    processPssBytes: number;
    processRssBytes: number;
    processes: ProcessSample[];
    timestampMs: number;
}

interface GroupSummary {
    action?: SpawnAction;
    actionCgroup: boolean;
    commands: string[][];
    cgroupPath: string;
    cpuUsageUsec: number;
    cpuPressure?: Record<string, PressureSummary>;
    firstTimestampMs: number;
    lastTimestampMs: number;
    ioPressure?: Record<string, PressureSummary>;
    matchScore?: number;
    maxMemoryCurrentBytes: number;
    maxMemoryPeakBytes: number;
    memoryMax?: string;
    maxProcessCpuUsec: number;
    maxProcessPssBytes: number;
    maxProcessRssBytes: number;
    memoryEvents: Record<string, number>;
    memoryPressure?: Record<string, PressureSummary>;
    observedWallTimeMs: number;
    pids: number[];
    sampleCount: number;
}

interface PressureSummary {
    avg10: number;
    avg60: number;
    avg300: number;
    firstTotal: number;
    lastTotal: number;
    totalDelta: number;
}

interface PublicAction extends Omit<SpawnAction, "args"> {
    executable: string | undefined;
}

interface PublicGroup extends Omit<GroupSummary, "action" | "commands" | "pids"> {
    action?: PublicAction;
    commandExecutables: (string | undefined)[];
    pids: number[];
}

interface ResourceReport {
    actions: PublicAction[];
    groups: PublicGroup[];
}

async function readText(filePath: string): Promise<string | undefined> {
    try {
        return await fs.readFile(filePath, "utf8");
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            return undefined;
        }
        throw error;
    }
}

function commandSimilarity(actionArgs: string[], processArgs: string[]): number {
    if (actionArgs.length === 0 || processArgs.length === 0) {
        return 0;
    }
    if (actionArgs.join("\0") === processArgs.join("\0")) {
        return 1;
    }
    const length = Math.min(actionArgs.length, processArgs.length);
    let suffix = 0;
    while (
        suffix < length
        && actionArgs[actionArgs.length - suffix - 1] === processArgs[processArgs.length - suffix - 1]
    ) {
        suffix++;
    }
    if (suffix === actionArgs.length) {
        return 0.95;
    }
    if (suffix >= 2) {
        return 0.6 + (suffix / actionArgs.length) * 0.25;
    }
    const actionExecutable = actionArgs[0];
    const processExecutable = processArgs[0];
    return actionExecutable !== undefined
            && processExecutable !== undefined
            && path.basename(actionExecutable) === path.basename(processExecutable)
        ? 0.4
        : 0;
}

function summarizeGroups(samples: ResourceSample[]): GroupSummary[] {
    const groups = new Map<string, Omit<GroupSummary, "pids"> & { pids: Set<number> }>();
    for (const sample of samples) {
        let group = groups.get(sample.cgroupPath);
        if (!group) {
            group = {
                actionCgroup: sample.actionCgroup,
                commands: [],
                cgroupPath: sample.cgroupPath,
                cpuUsageUsec: 0,
                firstTimestampMs: sample.timestampMs,
                lastTimestampMs: sample.timestampMs,
                maxMemoryCurrentBytes: 0,
                maxMemoryPeakBytes: 0,
                memoryMax: sample.memoryMax,
                maxProcessCpuUsec: 0,
                maxProcessPssBytes: 0,
                maxProcessRssBytes: 0,
                memoryEvents: {},
                observedWallTimeMs: 0,
                pids: new Set<number>(),
                sampleCount: 0,
            };
            groups.set(sample.cgroupPath, group);
        }
        group.sampleCount++;
        group.firstTimestampMs = Math.min(group.firstTimestampMs, sample.timestampMs);
        group.lastTimestampMs = Math.max(group.lastTimestampMs, sample.timestampMs);
        group.maxMemoryCurrentBytes = Math.max(group.maxMemoryCurrentBytes, sample.memoryCurrentBytes ?? 0);
        group.maxMemoryPeakBytes = Math.max(group.maxMemoryPeakBytes, sample.memoryPeakBytes ?? 0);
        group.memoryMax = sample.memoryMax ?? group.memoryMax;
        group.maxProcessCpuUsec = Math.max(group.maxProcessCpuUsec, sample.processCpuUsec ?? 0);
        group.maxProcessPssBytes = Math.max(group.maxProcessPssBytes, sample.processPssBytes ?? 0);
        group.maxProcessRssBytes = Math.max(group.maxProcessRssBytes, sample.processRssBytes ?? 0);
        group.cpuUsageUsec = Math.max(group.cpuUsageUsec, sample.cpuStat?.usage_usec ?? 0);
        group.cpuPressure = summarizePressure(group.cpuPressure, sample.cpuPressure);
        group.memoryPressure = summarizePressure(group.memoryPressure, sample.memoryPressure);
        group.ioPressure = summarizePressure(group.ioPressure, sample.ioPressure);
        for (const [key, value] of Object.entries(sample.memoryEvents ?? {})) {
            group.memoryEvents[key] = Math.max(group.memoryEvents[key] ?? 0, value);
        }
        for (const processInfo of sample.processes ?? []) {
            group.pids.add(processInfo.pid);
            if (!group.commands.some(command => command.join("\0") === processInfo.argv.join("\0"))) {
                group.commands.push(processInfo.argv);
            }
        }
    }
    return Array.from(groups.values()).map(group => ({
        ...group,
        observedWallTimeMs: group.lastTimestampMs - group.firstTimestampMs,
        pids: Array.from(group.pids).sort((left, right) => left - right),
    }));
}

function summarizePressure(
    summary: Record<string, PressureSummary> | undefined,
    sample: Record<string, PressureReading> | undefined,
): Record<string, PressureSummary> | undefined {
    if (sample === undefined) {
        return summary;
    }
    const result = summary ?? {};
    for (const [kind, reading] of Object.entries(sample)) {
        const previous = result[kind];
        result[kind] = {
            avg10: Math.max(previous?.avg10 ?? 0, reading.avg10),
            avg60: Math.max(previous?.avg60 ?? 0, reading.avg60),
            avg300: Math.max(previous?.avg300 ?? 0, reading.avg300),
            firstTotal: previous?.firstTotal ?? reading.total,
            lastTotal: reading.total,
            totalDelta: reading.total - (previous?.firstTotal ?? reading.total),
        };
    }
    return result;
}

function matchGroupsToActions(groups: GroupSummary[], actions: SpawnAction[]): GroupSummary[] {
    return groups.map(group => {
        let best: { actionIndex: number; score: number } | undefined;
        for (const [index, action] of actions.entries()) {
            const actionEnd = action.startTimeMs + action.executionWallTimeMs;
            const overlap = group.firstTimestampMs <= actionEnd + 2000
                && group.lastTimestampMs >= action.startTimeMs - 2000;
            if (!overlap) {
                continue;
            }
            const commandScore = Math.max(
                0,
                ...group.commands.map(command => commandSimilarity(action.args, command)),
            );
            if (commandScore > 0 && (!best || commandScore > best.score)) {
                best = { actionIndex: index, score: commandScore };
            }
        }
        return {
            ...group,
            action: best ? actions[best.actionIndex] : undefined,
            matchScore: best?.score ?? 0,
        };
    });
}

function formatBytes(bytes: number): string {
    if (!bytes) {
        return "0";
    }
    const units = ["B", "KiB", "MiB", "GiB"];
    const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    return `${(bytes / (1024 ** exponent)).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function observedMemoryPeak(group: GroupSummary | PublicGroup): number {
    return group.actionCgroup
        ? Math.max(group.maxMemoryPeakBytes, group.maxProcessPssBytes)
        : group.maxProcessPssBytes;
}

function textReport(report: ResourceReport): string {
    const lines = [
        "Bazel action resource report",
        `Actions in execution log: ${report.actions.length}`,
        `Observed cgroup/process groups: ${report.groups.length}`,
        `Matched groups: ${report.groups.filter(group => group.action).length}`,
        "",
    ];
    const sorted = [...report.groups].sort((left, right) => observedMemoryPeak(right) - observedMemoryPeak(left));
    for (const group of sorted.slice(0, 50)) {
        const action = group.action;
        const wallTimeMs = action?.executionWallTimeMs ?? group.observedWallTimeMs;
        lines.push(
            action
                ? `${action.mnemonic} ${action.targetLabel}`
                : `UNMATCHED ${group.cgroupPath}`,
            `  observed peak: ${formatBytes(observedMemoryPeak(group))}`,
            `  attribution source: ${group.actionCgroup ? "action cgroup" : "process tree (approximate)"}`,
            `  cgroup limit: ${
                group.memoryMax === undefined
                    ? "unknown"
                    : group.memoryMax === "max"
                    ? "unlimited"
                    : formatBytes(Number(group.memoryMax))
            }`,
            `  process PSS peak: ${formatBytes(group.maxProcessPssBytes)}`,
            `  process RSS sum: ${formatBytes(group.maxProcessRssBytes)}`,
            `  wall: ${(wallTimeMs / 1000).toFixed(3)}s`,
            `  CPU: ${((group.cpuUsageUsec || group.maxProcessCpuUsec) / 1_000_000).toFixed(3)}s`,
            `  PIDs: ${group.pids.join(", ") || "none"}`,
        );
        const pressureLines = pressureText(group);
        if (pressureLines) {
            lines.push(pressureLines);
        }
        if (action?.measuredMemoryPeakBytes) {
            lines.push(`  Bazel measured peak: ${formatBytes(action.measuredMemoryPeakBytes)}`);
        }

        function pressureText(group: PublicGroup): string | undefined {
            const lines = [];
            for (
                const [resource, pressure] of [
                    ["CPU", group.cpuPressure],
                    ["memory", group.memoryPressure],
                    ["I/O", group.ioPressure],
                ] as const
            ) {
                if (pressure === undefined) {
                    continue;
                }
                const parts = Object.entries(pressure).map(([kind, reading]) =>
                    `${kind}: peak avg10=${reading.avg10.toFixed(2)}%, stalled=${
                        (reading.totalDelta / 1_000_000).toFixed(3)
                    }s`
                );
                lines.push(`  ${resource} PSI: ${parts.join("; ")}`);
            }
            return lines.length === 0 ? undefined : lines.join("\n");
        }
        lines.push("");
    }
    return `${lines.join("\n")}\n`;
}

export async function createReport(outputDir: string, compactLogPath: string): Promise<ResourceReport> {
    const samplesPath = path.join(outputDir, "samples.jsonl");
    const sampleText = await readText(samplesPath) ?? "";
    const samples = sampleText.split("\n").filter(Boolean).map(line => JSON.parse(line) as ResourceSample);
    const actions = await loadExecutionLog(compactLogPath, process.cwd());
    const groups = matchGroupsToActions(summarizeGroups(samples), actions);
    const publicAction = (action: SpawnAction | undefined): PublicAction | undefined => {
        if (!action) {
            return undefined;
        }
        const { args, ...result } = action;
        return { ...result, executable: args[0] };
    };
    const report: ResourceReport = {
        actions: actions.map(action => publicAction(action)!),
        groups: groups.map(group => {
            const { action, commands, ...result } = group;
            return {
                ...result,
                action: publicAction(action),
                commandExecutables: [...new Set(commands.map(command => command[0]).filter(Boolean))],
            };
        }),
    };
    await fs.writeFile(path.join(outputDir, "report.json"), JSON.stringify(report, undefined, 2));
    await fs.writeFile(path.join(outputDir, "report.txt"), textReport(report));
    return report;
}
