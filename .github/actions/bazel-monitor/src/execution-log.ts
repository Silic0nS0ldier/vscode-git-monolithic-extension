import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as process from "node:process";
import { fieldBytes, fieldNumber, fieldText, type ProtobufField, protobufFields, readVarint } from "./protobuf.ts";

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export interface SpawnAction {
    args: string[];
    executionWallTimeMs: number;
    exitCode: number;
    measuredMemoryPeakBytes: number;
    mnemonic: string;
    runner: string;
    startTimeMs: number;
    status: string;
    targetLabel: string;
}

function protobufTimestamp(fields: ProtobufField[]): number {
    const timestamp = fieldBytes(fields, 20);
    if (!timestamp) {
        return 0;
    }
    const timestampFields = protobufFields(timestamp);
    return fieldNumber(timestampFields, 1) * 1000 + Math.floor(fieldNumber(timestampFields, 2) / 1_000_000);
}

function protobufDurationMilliseconds(fields: ProtobufField[]): number {
    const duration = fieldBytes(fields, 8);
    if (!duration) {
        return 0;
    }
    const durationFields = protobufFields(duration);
    return fieldNumber(durationFields, 1) * 1000 + Math.floor(fieldNumber(durationFields, 2) / 1_000_000);
}

function findZstd(executableDirectory: string): string {
    const configured = process.env.ZSTD_BIN;
    if (configured) {
        return configured;
    }
    const systemZstd = spawnSync("which", ["zstd"], { encoding: "utf8" });
    if (systemZstd.status === 0) {
        return systemZstd.stdout.trim();
    }
    const outputBase = execFileSync(process.env.BAZEL_BIN ?? "bazel", ["info", "output_base"], {
        cwd: executableDirectory,
        encoding: "utf8",
    }).trim();
    const external = path.join(outputBase, "external");
    for (const entry of readdirSync(external, { withFileTypes: true })) {
        if (!entry.name.includes("zstd_") || !entry.isSymbolicLink()) {
            continue;
        }
        const candidate = path.join(external, entry.name, "zstd");
        if (existsSync(candidate)) {
            return candidate;
        }
    }
    throw new Error("Could not locate zstd; set ZSTD_BIN or install zstd");
}

function parseCompactExecutionLog(buffer: Buffer): SpawnAction[] {
    const spawns: SpawnAction[] = [];
    let offset = 0;
    while (offset < buffer.length) {
        const [length, dataStart] = readVarint(buffer, offset);
        const dataEnd = dataStart + Number(length);
        const entryFields = protobufFields(buffer.subarray(dataStart, dataEnd));
        offset = dataEnd;
        const spawn = fieldBytes(entryFields, 7);
        if (!spawn) {
            continue;
        }
        const spawnFields = protobufFields(spawn);
        const metricFieldsValue = fieldBytes(spawnFields, 18);
        const metricFields = metricFieldsValue ? protobufFields(metricFieldsValue) : [];
        spawns.push({
            args: spawnFields.filter(field => field.number === 1 && field.wireType === 2)
                .map(field => field.value.toString()),
            executionWallTimeMs: protobufDurationMilliseconds(metricFields),
            exitCode: fieldNumber(spawnFields, 9),
            measuredMemoryPeakBytes: fieldNumber(metricFields, 21),
            mnemonic: fieldText(spawnFields, 8),
            runner: fieldText(spawnFields, 11),
            startTimeMs: protobufTimestamp(metricFields),
            status: fieldText(spawnFields, 10),
            targetLabel: fieldText(spawnFields, 7),
        });
    }
    return spawns;
}

export async function loadExecutionLog(filePath: string, executableDirectory: string): Promise<SpawnAction[]> {
    let buffer = await fs.readFile(filePath);
    if (buffer.subarray(0, ZSTD_MAGIC.length).equals(ZSTD_MAGIC)) {
        const zstd = findZstd(executableDirectory);
        const decompressed = spawnSync(zstd, ["-d", "-c", filePath], {
            encoding: null,
            maxBuffer: 1024 * 1024 * 1024,
        });
        if (decompressed.status !== 0) {
            throw new Error(`zstd failed: ${decompressed.stderr?.toString()}`);
        }
        buffer = decompressed.stdout;
    }
    return parseCompactExecutionLog(buffer);
}
