import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { parseArguments } from "./cli.ts";
import { createReport } from "./report.ts";
import { sampleCgroups } from "./sampler.ts";

const { command, intervalMs, outputDir } = parseArguments(process.argv.slice(2));
await fs.mkdir(outputDir, { recursive: true });
const compactLogPath = path.join(outputDir, "execution.log.zst");
const samplesPath = path.join(outputDir, "samples.jsonl");
const samplesFile = await fs.open(samplesPath, "w");
const commandWithLog = [...command, `--execution_log_compact_file=${compactLogPath}`];
const executable = commandWithLog[0];
if (!executable) {
    throw new Error("The monitored command is empty");
}
const child: ChildProcess = spawn(executable, commandWithLog.slice(1), {
    env: process.env,
    stdio: "inherit",
});
if (child.pid === undefined) {
    throw new Error(`Could not start ${executable}`);
}
const childPid = child.pid;
let sampling = true;
let samplingError: unknown;
const sampler = (async () => {
    while (sampling) {
        try {
            await sampleCgroups(
                samplesFile,
                childPid,
                process.env.BAZEL_CGROUP_ROOT ?? "/sys/fs/cgroup",
            );
        } catch (error) {
            samplingError = error;
        }
        await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
})();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => child.kill(signal));
}

const code = await new Promise<number>(resolve => {
    child.once("error", error => {
        console.error(error);
        resolve(1);
    });
    child.once("exit", (exitCode, signal) => {
        resolve(exitCode ?? (signal ? 128 : 1));
    });
});
sampling = false;
await sampler;
await samplesFile.close();

if (samplingError) {
    console.error("Bazel action monitor encountered an error:", samplingError);
}
try {
    const report = await createReport(outputDir, compactLogPath);
    console.log(
        `Bazel action resource report: ${report.groups.filter(group => group.action).length}/`
            + `${report.groups.length} groups matched`,
    );
} catch (error) {
    console.error("Could not create Bazel action resource report:", error);
}
process.exit(code);
