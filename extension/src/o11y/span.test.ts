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
import { currentSpan, maxSpanLinks, span, withSpan } from "./span.js";
import { generateTraceId, type SpanContext } from "./trace.js";

/** A span that has already ended, as those which requested queued work often have. */
async function endedSpan(name: string): Promise<SpanContext> {
    using _ended = await span({ name, traceId: generateTraceId() });
    return currentSpan()!;
}

const captureSpan = (): Promise<SpanContext> => Promise.resolve(currentSpan()!);

test("span restores its parent when disposed", async () => {
    using _outer = await span({ name: "outer" });
    assert.strictEqual(currentSpan()?.name, "outer");
    {
        using _inner = await span({ name: "inner" });
        assert.strictEqual(currentSpan()?.name, "inner");
    }

    assert.strictEqual(currentSpan()?.name, "outer");

    using _sibling = await span({ name: "sibling" });
    assert.strictEqual(currentSpan()?.name, "sibling");
});

test("span scope ends at the using block", async () => {
    {
        using _scoped = await span({ name: "scoped" });
        assert.strictEqual(currentSpan()?.name, "scoped");
    }
    assert.strictEqual(currentSpan(), undefined);

    using _unscoped = await span({ name: "unscoped" });
    assert.strictEqual(currentSpan()?.name, "unscoped");
});

test("spans don't leak into the callers of async functions, whatever the calls look like", async () => {
    // Seeded, so that a failure can be reproduced.
    let seed = 42;
    const random = (limit: number): number => {
        seed = (seed * 48_271) % 2_147_483_647;
        return seed % limit;
    };
    const waits: (() => Promise<unknown>)[] = [
        () => Promise.resolve(),
        () => new Promise(resolve => setImmediate(resolve)),
        () => new Promise<void>(resolve => process.nextTick(resolve)),
        () => new Promise(resolve => setTimeout(resolve, random(2))),
    ];
    const detached: Promise<unknown>[] = [];
    let spanCount = 0;
    let wrong = 0;
    const expectSpan = (actual: unknown, expected: unknown): void => {
        if (actual !== expected) wrong++;
    };

    async function open(depth: number, parent: SpanContext | undefined): Promise<void> {
        using _span = await span({ name: `depth ${depth}` });
        const own = currentSpan()!;
        spanCount++;
        expectSpan(own.parentId, parent?.spanId);
        for (let step = random(4); step >= 0; step--) {
            const action = depth < 5 ? random(5) : 0;
            if (action <= 1) await waits[random(waits.length)]!();
            else if (action === 2) await call(depth + 1, own);
            else if (action === 3) await Promise.all([1, 2, 3].map(() => call(depth + 1, own)));
            else detached.push(call(depth + 1, own));
            expectSpan(currentSpan(), own);
        }
        if (random(8) === 0) throw new Error("expected");
    }
    function call(depth: number, parent: SpanContext | undefined): Promise<void> {
        const result = open(depth, parent).catch((error: Error) => assert.equal(error.message, "expected"));
        expectSpan(currentSpan(), parent);
        return result;
    }

    for (let batch = 0; batch < 20; batch++) {
        await Promise.all(Array.from({ length: 10 }, () => call(0, undefined)));
        expectSpan(currentSpan(), undefined);
    }
    // Detached calls can detach more.
    for (const pending of detached) await pending;

    assert.ok(spanCount > 1_000, `Only opened ${spanCount} spans`);
    assert.equal(wrong, 0);
});

test("a span can be opened by a helper function", async () => {
    const helper = async () => span({ name: "from helper" });
    using _scoped = await helper();
    assert.equal(currentSpan()?.name, "from helper");
});

test("a span must be awaited", () => {
    // Never called: only that this fails to compile matters, as using a span early would leak it into the caller.
    void function() {
        // @ts-expect-error -- A promise is not disposable.
        using _early = span({ name: "early" });
    };
});

test("withSpan starts its work synchronously, keeping the span from the caller", async () => {
    using _outer = await span({ name: "outer" });
    const outer = currentSpan()!;
    let started: SpanContext | undefined;

    const pending = withSpan({
        name: "inner",
        run: async () => {
            started = currentSpan();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(currentSpan(), started);
        },
    });
    assert.equal(started?.name, "inner");
    assert.equal(started.parentId, outer.spanId);
    assert.equal(currentSpan(), outer);
    await pending;
    assert.equal(currentSpan(), outer);
});

test("withSpan ends its span when the work throws, leaving its status to the work", async () => {
    const boom = new Error("boom");
    const completions: unknown[] = [];
    await assert.rejects(
        withSpan({
            name: "failing",
            onExit: (_context, { status, error }) => completions.push({ status, error }),
            run: () => {
                throw boom;
            },
        }),
        error => error === boom,
    );
    assert.deepEqual(completions, [{ status: "unset", error: undefined }]);
});

test("a single origin replaces the current span as the parent", async () => {
    using _ambient = await span({ name: "ambient" });
    const origin = await endedSpan("origin");
    const context = await withSpan({ name: "work", origins: [origin, undefined, origin], run: captureSpan });

    assert.equal(context.traceId, origin.traceId);
    assert.equal(context.parentId, origin.spanId);
    assert.deepEqual(context.links, []);
});

test("several origins are each linked from a new trace", async () => {
    using _ambient = await span({ name: "ambient" });
    const a = await endedSpan("a");
    const b = await endedSpan("b");
    const context = await withSpan({ name: "work", origins: [a, b, a], run: captureSpan });

    assert.equal(context.parentId, undefined);
    assert.ok(![a.traceId, b.traceId, currentSpan()!.traceId].includes(context.traceId));
    assert.deepEqual(context.links, [
        { traceId: a.traceId, spanId: a.spanId },
        { traceId: b.traceId, spanId: b.spanId },
    ]);
});

test("work without a known origin starts a new trace", async () => {
    using _ambient = await span({ name: "ambient" });
    const context = await withSpan({ name: "work", origins: [undefined], run: captureSpan });

    assert.equal(context.parentId, undefined);
    assert.notEqual(context.traceId, currentSpan()!.traceId);
    assert.deepEqual(context.links, []);
});

test("links are capped, counting those dropped", async () => {
    const origins = await Promise.all(
        Array.from({ length: maxSpanLinks + 2 }, (_, i) => endedSpan(`origin ${i}`)),
    );
    const context = await withSpan({ name: "work", origins, droppedOriginsCount: 3, run: captureSpan });

    assert.equal(context.links.length, maxSpanLinks);
    assert.equal(context.droppedLinksCount, 5);
});

async function persistedSpans(work: () => Promise<void>): Promise<Record<string, unknown>[]> {
    const directory = await mkdtemp(join(tmpdir(), "git-monolithic-spans-"));
    try {
        await setSpanFileOutput(directory, createObservabilitySession());
        await work();
        await unsetSpanFileOutput();

        const [file] = await readdir(directory);
        assert.ok(file);
        const lines = (await readFile(join(directory, file), "utf8")).trimEnd().split("\n");
        return lines.flatMap(line => {
            const data = JSON.parse(line) as {
                readonly resourceSpans: { readonly scopeSpans: { readonly spans: Record<string, unknown>[] }[] }[];
            };
            return data.resourceSpans[0]!.scopeSpans[0]!.spans;
        });
    } finally {
        await unsetSpanFileOutput();
        await rm(directory, { recursive: true, force: true });
    }
}

test("persists span links", async () => {
    const origins = [await endedSpan("a"), await endedSpan("b")];
    const [persisted] = await persistedSpans(() =>
        withSpan({ name: "work", origins, droppedOriginsCount: 1, run: async () => {} })
    );
    assert.ok(persisted);
    assert.ok(!("parentSpanId" in persisted));
    assert.deepEqual(persisted.links, origins.map(({ traceId, spanId }) => ({ traceId, spanId })));
    assert.equal(persisted.droppedLinksCount, 1);
});

test("persists why a span failed, unless it went on to succeed", async () => {
    const [failed, recovered] = await persistedSpans(async () => {
        {
            using scoped = await span({ name: "failed" });
            scoped.fail(new TypeError("boom"));
        }
        {
            using scoped = await span({ name: "recovered" });
            scoped.fail(new TypeError("boom"));
            scoped.succeed();
        }
    });
    const errorType = { key: "error.type", value: { stringValue: "TypeError" } };

    assert.deepEqual(failed?.status, { code: 2, message: "boom" });
    assert.deepEqual((failed?.attributes as unknown[]).slice(1), [errorType]);
    assert.deepEqual(recovered?.status, { code: 1 });
    assert.deepEqual((recovered?.attributes as unknown[]).slice(1), []);
});

test("span stores its callsite", async () => {
    const callsite: Callsite = {
        file: "extension/src/example.ts",
        line: 12,
        column: 5,
    };
    using _scoped = await span({ name: "scoped" }, callsite);
    assert.strictEqual(currentSpan()?.callsite, callsite);
});

test("span uses a fallback callsite without an injected location", async () => {
    using _scoped = await span({ name: "scoped" });
    assert.strictEqual(currentSpan()?.callsite, unknownCallsite);
});

test("span can report its completion to the output channel", async () => {
    const logged: string[] = [];
    setOutputChannel({
        trace: (message: string) => logged.push(message),
    } as unknown as LogOutputChannel);
    try {
        {
            using _scoped = await span({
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
        const handle = await span({ name: "scoped" }, callsite);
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
            {
                key: "code.location",
                value: { stringValue: `${callsite.file}:${callsite.line}:${callsite.column}` },
            },
            { key: "git.command.id", value: { stringValue: "CMD_0_1" } },
        ]);
    } finally {
        await unsetSpanFileOutput();
        await rm(directory, { recursive: true, force: true });
    }
});
