import * as path from "node:path";

const DEFAULT_SAMPLE_INTERVAL_MS = 100;

interface CommandArguments {
    command: string[];
    intervalMs: number;
    outputDir: string;
}

export function parseArguments(argv: string[]): CommandArguments {
    let outputDir;
    let intervalMs = DEFAULT_SAMPLE_INTERVAL_MS;
    const separator = argv.indexOf("--");
    if (separator === -1 || separator === argv.length - 1) {
        throw new Error(
            "Usage: node main.mjs "
                + "[--output-dir <dir>] [--interval-ms <ms>] -- <bazel command>",
        );
    }

    for (let index = 0; index < separator; index++) {
        const argument = argv[index];
        if (argument === undefined) {
            throw new Error(`Missing argument at index ${index}`);
        }
        if (argument === "--output-dir") {
            outputDir = argv[++index];
        } else if (argument.startsWith("--output-dir=")) {
            outputDir = argument.slice("--output-dir=".length);
        } else if (argument === "--interval-ms") {
            intervalMs = Number(argv[++index]);
        } else if (argument.startsWith("--interval-ms=")) {
            intervalMs = Number(argument.slice("--interval-ms=".length));
        } else {
            throw new Error(`Unknown argument: ${argument}`);
        }
    }

    if (!outputDir) {
        throw new Error("--output-dir is required");
    }
    if (!Number.isInteger(intervalMs) || intervalMs < 20) {
        throw new Error("--interval-ms must be an integer of at least 20");
    }

    return {
        command: argv.slice(separator + 1),
        intervalMs,
        outputDir: path.resolve(outputDir),
    };
}
