import * as assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { LogOutputChannel } from "vscode";
import { type Callsite, setCallsiteFilter } from "./callsite.js";
import { info, setFileOutput, setOutputChannel, unsetFileOutput, unsetOutputChannel, warn } from "./log.js";
import { createObservabilitySession } from "./otel.js";
import { spanOutput } from "./span-output.js";
import { span } from "./span.js";
import { generateTraceId } from "./trace.js";

const logged: string[] = [];
const channel = {
    info: (msg: string) => logged.push(`info ${msg}`),
    warn: (msg: string) => logged.push(`warn ${msg}`),
} as unknown as LogOutputChannel;

const watch: Callsite = { file: "extension/src/watch/watch.ts", line: 12, column: 5 };
const git: Callsite = { file: "extension/src/git.ts", line: 120, column: 9 };

beforeEach(() => {
    logged.length = 0;
    setOutputChannel(channel);
});

afterEach(async () => {
    await unsetFileOutput();
    unsetOutputChannel();
    setCallsiteFilter(undefined);
});

test("logs every call when no filter is set", () => {
    info("a", watch);
    warn("b", git);
    info("c");
    assert.deepStrictEqual(logged, ["info a", "warn b", "info c"]);
});

test("treats a list containing `.*` as no filter, without matching against it", () => {
    // The bundle never produces this file name; it is what `.*` would fail to match.
    const multiline: Callsite = { file: "extension/src/new\nline.ts", line: 1, column: 1 };
    setCallsiteFilter(["nothing", ".*"]);
    info("a", multiline);
    setCallsiteFilter(["(?:.*)"]);
    info("b", multiline);
    assert.deepStrictEqual(logged, ["info a"]);
});

test("logs only calls whose location matches the filter", () => {
    setCallsiteFilter(["extension/src/watch/.*"]);
    info("a", watch);
    warn("b", git);
    assert.deepStrictEqual(logged, ["info a"]);
});

test("logs calls whose location matches any pattern", () => {
    setCallsiteFilter(["extension/src/watch/.*", "extension/src/git\\.ts:120:9"]);
    info("a", watch);
    warn("b", git);
    setCallsiteFilter(["extension/src/watch/.*", "extension/src/git\\.ts:121:.*"]);
    info("c", watch);
    warn("d", git);
    assert.deepStrictEqual(logged, ["info a", "warn b", "info c"]);
});

test("logs no calls with a call site for an empty list", () => {
    setCallsiteFilter([]);
    info("a", watch);
    info("b");
    assert.deepStrictEqual(logged, ["info b"]);
});

test("matches the filter against the whole location", () => {
    setCallsiteFilter(["extension/src/git\\.ts"]);
    info("a", git);
    setCallsiteFilter(["extension/src/git\\.ts:120:9"]);
    info("b", git);
    assert.deepStrictEqual(logged, ["info b"]);
});

test("always logs calls without a call site", () => {
    setCallsiteFilter(["nothing"]);
    info("a");
    assert.deepStrictEqual(logged, ["info a"]);
});

test("applies a changed filter to call sites matched before", () => {
    setCallsiteFilter([".*"]);
    info("a", watch);
    setCallsiteFilter(["extension/src/git\\.ts:.*"]);
    info("b", watch);
    assert.deepStrictEqual(logged, ["info a"]);
});

test("rejects a list with an invalid pattern, keeping the current filter", () => {
    setCallsiteFilter(["extension/src/git\\.ts:.*"]);
    assert.throws(() => setCallsiteFilter(["extension/src/watch/.*", "["]), SyntaxError);
    info("a", watch);
    info("b", git);
    assert.deepStrictEqual(logged, ["info b"]);
});

interface PersistedLogs {
    readonly resourceLogs: {
        readonly resource: {
            readonly attributes: {
                readonly key: string;
                readonly value: Readonly<Record<string, string>>;
            }[];
        };
        readonly scopeLogs: {
            readonly scope: {
                readonly name: string;
                readonly version?: string;
            };
            readonly logRecords: {
                readonly timeUnixNano: string;
                readonly observedTimeUnixNano: string;
                readonly severityNumber: number;
                readonly severityText: string;
                readonly body: Readonly<Record<string, string>>;
                readonly traceId?: string;
                readonly spanId?: string;
                readonly flags?: number;
                readonly attributes: {
                    readonly key: string;
                    readonly value: Readonly<Record<string, string>>;
                }[];
            }[];
        }[];
    }[];
}

async function readPersistedLogs(directory: string): Promise<PersistedLogs[]> {
    const files = (await readdir(directory)).filter(file => file.endsWith(".jsonl")).sort();
    return Promise.all(files.map(async file => {
        const contents = await readFile(join(directory, file), "utf8");
        assert.equal(contents.endsWith("\n"), true);
        assert.equal(contents.slice(0, -1).includes("\n"), false);
        return JSON.parse(contents) as PersistedLogs;
    }));
}

test("persists OTLP JSON logs with callsite metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "git-monolithic-logs-"));
    try {
        const session = createObservabilitySession({
            serviceName: "git-monolithic-test",
            serviceVersion: "1.2.3",
        });
        await setFileOutput(directory, session);
        info("persisted", watch);
        await unsetFileOutput();

        const [data] = await readPersistedLogs(directory);
        assert.ok(data);
        const resourceLogs = data.resourceLogs[0];
        assert.ok(resourceLogs);
        assert.ok(
            resourceLogs.resource.attributes.some(attribute =>
                attribute.key === "service.name" && attribute.value.stringValue === "git-monolithic-test"
            ),
        );
        assert.ok(
            resourceLogs.resource.attributes.some(attribute =>
                attribute.key === "service.version" && attribute.value.stringValue === "1.2.3"
            ),
        );
        assert.deepEqual(resourceLogs.scopeLogs[0]?.scope, {
            name: "git-monolithic-test.extension",
            version: "1.2.3",
        });

        const record = resourceLogs.scopeLogs[0]?.logRecords[0];
        assert.ok(record);
        assert.match(record.timeUnixNano, /^\d+$/);
        assert.equal(record.observedTimeUnixNano, record.timeUnixNano);
        assert.equal(record.severityNumber, 9);
        assert.equal(record.severityText, "INFO");
        assert.equal(record.body.stringValue, "persisted");
        assert.deepEqual(record.attributes, [
            { key: "code.file.path", value: { stringValue: watch.file } },
            { key: "code.line.number", value: { intValue: watch.line.toString() } },
            { key: "code.column.number", value: { intValue: watch.column.toString() } },
        ]);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("rotates a session's log files by size", async () => {
    const directory = await mkdtemp(join(tmpdir(), "git-monolithic-logs-"));
    try {
        await setFileOutput(directory, createObservabilitySession(), { maxFileBytes: 1 });
        info("first");
        warn("second");
        await unsetFileOutput();

        const data = await readPersistedLogs(directory);
        assert.equal(data.length, 2);
        assert.equal(data[0]?.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]?.body.stringValue, "first");
        assert.equal(data[1]?.resourceLogs[0]?.scopeLogs[0]?.logRecords[0]?.body.stringValue, "second");
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("uses a new file set for each session", async () => {
    const directory = await mkdtemp(join(tmpdir(), "git-monolithic-logs-"));
    try {
        await setFileOutput(directory, createObservabilitySession());
        info("first session");
        await unsetFileOutput();
        const firstFiles = await readdir(directory);

        await setFileOutput(directory, createObservabilitySession());
        info("second session");
        await unsetFileOutput();
        const allFiles = await readdir(directory);

        assert.equal(firstFiles.length, 1);
        assert.equal(allFiles.length, 2);
        assert.notEqual(firstFiles[0], allFiles.find(file => !firstFiles.includes(file)));
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("correlates persisted logs without persisting chatty span announcements", async () => {
    const directory = await mkdtemp(join(tmpdir(), "git-monolithic-logs-"));
    try {
        await setFileOutput(directory, createObservabilitySession());
        {
            using _scoped = span({
                name: "correlated",
                traceId: generateTraceId(),
                attributes: {
                    "git.command.id": "CMD_0_42",
                    "process.pid": 1234,
                },
                ...spanOutput({
                    level: "info",
                    start: "span started",
                    complete: () => "span completed",
                }),
            });
            info("inside span");
        }
        await unsetFileOutput();

        const [data] = await readPersistedLogs(directory);
        const records = data?.resourceLogs[0]?.scopeLogs[0]?.logRecords;
        assert.equal(records?.length, 1);
        const record = records?.[0];
        assert.ok(record);
        assert.equal(record.body.stringValue, "inside span");
        assert.match(record.traceId ?? "", /^[0-9a-f]{32}$/);
        assert.match(record.spanId ?? "", /^[0-9a-f]{16}$/);
        assert.equal(record.flags, 1);
        assert.equal(logged.length, 3);
        assert.equal(logged[0], "info span started (git.command.id=\"CMD_0_42\"; process.pid=1234)");
        assert.equal(logged[1], "info inside span");
        assert.match(
            logged[2] ?? "",
            /^info span completed \(git\.command\.id="CMD_0_42"; process\.pid=1234; duration=\d+\.\dms\)$/,
        );
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
