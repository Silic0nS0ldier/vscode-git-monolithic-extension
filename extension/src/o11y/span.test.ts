import * as assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LogOutputChannel } from "vscode";
import { type Callsite, unknownCallsite } from "./callsite.js";
import { setOutputChannel, unsetOutputChannel } from "./log.js";
import { createObservabilitySession } from "./otel.js";
import { setSpanFileOutput, unsetSpanFileOutput } from "./span-file.js";
import { spanOutput } from "./span-output.js";
import { currentSpan, span } from "./span.js";
import { generateTraceId } from "./trace.js";

test("span restores its parent when disposed", () => {
    using _outer = span({ name: "outer" });
    assert.strictEqual(currentSpan()?.name, "outer");
    {
        using _inner = span({ name: "inner" });
        assert.strictEqual(currentSpan()?.name, "inner");
    }

    assert.strictEqual(currentSpan()?.name, "outer");

    using _sibling = span({ name: "sibling" });
    assert.strictEqual(currentSpan()?.name, "sibling");
});

test("span scope ends at the using block", () => {
    {
        using _scoped = span({ name: "scoped" });
        assert.strictEqual(currentSpan()?.name, "scoped");
    }
    assert.strictEqual(currentSpan(), undefined);

    using _unscoped = span({ name: "unscoped" });
    assert.strictEqual(currentSpan()?.name, "unscoped");
});

test("asynchronous work created within a span retains that span", async () => {
    const child = (() => {
        using _scoped = span({ name: "scoped sync" });
        assert.strictEqual(currentSpan()?.name, "scoped sync");
        return Promise.resolve().then(() => {
            assert.strictEqual(currentSpan()?.name, "scoped sync");
            using _inherited = span({ name: "inherited async" });
            assert.strictEqual(currentSpan()?.name, "inherited async");
        });
    })();

    assert.strictEqual(currentSpan()?.name, undefined);
    await child;
    assert.strictEqual(currentSpan()?.name, undefined);
    using _unscoped = span({ name: "unscoped" });
    assert.strictEqual(currentSpan()?.name, "unscoped");
});

test("span stores its callsite", () => {
    const callsite: Callsite = {
        file: "extension/src/example.ts",
        line: 12,
        column: 5,
    };
    using _scoped = span({ name: "scoped" }, callsite);
    assert.strictEqual(currentSpan()?.callsite, callsite);
});

test("span uses a fallback callsite without an injected location", () => {
    using _scoped = span({ name: "scoped" });
    assert.strictEqual(currentSpan()?.callsite, unknownCallsite);
});

test("span can report its completion to the output channel", () => {
    const logged: string[] = [];
    setOutputChannel({
        trace: (message: string) => logged.push(message),
    } as unknown as LogOutputChannel);
    try {
        {
            using _scoped = span({
                name: "significant",
                attributes: {
                    "git.command.id": "CMD_0_1",
                    "process.pid": 42,
                },
                ...spanOutput({
                    start: "significant started",
                    complete: () => "significant completed",
                }),
                traceId: generateTraceId(),
            });
            _scoped.succeed();
        }
        assert.equal(
            logged[0],
            "significant started (git.command.id=\"CMD_0_1\"; process.pid=42)",
        );
        assert.match(
            logged[1] ?? "",
            /^significant completed \(git\.command\.id="CMD_0_1"; process\.pid=42; duration=\d+\.\dms\)$/,
        );
    } finally {
        unsetOutputChannel();
    }
});

test("persists a completed span as OTLP TracesData", async () => {
    const directory = await mkdtemp(join(tmpdir(), "git-monolithic-spans-"));
    try {
        const session = createObservabilitySession({
            serviceName: "git-monolithic-test",
            serviceVersion: "1.2.3",
        });
        await setSpanFileOutput(directory, session);
        const callsite: Callsite = {
            file: "extension/src/example.ts",
            line: 12,
            column: 5,
        };
        const handle = span({ name: "scoped" }, callsite);
        handle.setAttribute("git.command.id", "CMD_0_1");
        handle.recordEvent("spawned", { pid: 42 });
        handle.succeed();
        assert.equal((await readdir(directory)).length, 1);
        handle[Symbol.dispose]();
        handle[Symbol.dispose]();
        await unsetSpanFileOutput();

        const [file] = (await readdir(directory)).sort();
        assert.ok(file);
        const data = JSON.parse(await readFile(join(directory, file), "utf8")) as {
            readonly resourceSpans: {
                readonly scopeSpans: {
                    readonly scope: { readonly name: string; readonly version: string };
                    readonly spans: {
                        readonly traceId: string;
                        readonly spanId: string;
                        readonly name: string;
                        readonly startTimeUnixNano: string;
                        readonly endTimeUnixNano: string;
                        readonly status: { readonly code: number };
                        readonly events: { readonly name: string }[];
                        readonly attributes: {
                            readonly key: string;
                            readonly value: Readonly<Record<string, string>>;
                        }[];
                    }[];
                }[];
            }[];
        };
        const resourceSpans = data.resourceSpans[0];
        assert.ok(resourceSpans);
        assert.deepEqual(resourceSpans.scopeSpans[0]?.scope, {
            name: "git-monolithic-test.extension",
            version: "1.2.3",
        });
        const persisted = resourceSpans.scopeSpans[0]?.spans[0];
        assert.ok(persisted);
        assert.equal(persisted.name, "scoped");
        assert.match(persisted.traceId, /^[0-9a-f]{32}$/);
        assert.match(persisted.spanId, /^[0-9a-f]{16}$/);
        assert.match(persisted.startTimeUnixNano, /^\d+$/);
        assert.match(persisted.endTimeUnixNano, /^\d+$/);
        assert.equal(persisted.status.code, 1);
        assert.deepEqual(persisted.events.map(event => event.name), ["spawned"]);
        assert.deepEqual(persisted.attributes, [
            { key: "code.file.path", value: { stringValue: callsite.file } },
            { key: "code.line.number", value: { intValue: callsite.line.toString() } },
            { key: "code.column.number", value: { intValue: callsite.column.toString() } },
            { key: "git.command.id", value: { stringValue: "CMD_0_1" } },
        ]);
    } finally {
        await unsetSpanFileOutput();
        await rm(directory, { recursive: true, force: true });
    }
});
