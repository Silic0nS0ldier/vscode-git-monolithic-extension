import * as assert from "node:assert/strict";
import { test } from "node:test";
import { currentSpan, span } from "../o11y/span.js";
import { generateTraceId, type SpanContext } from "../o11y/trace.js";
import { debounce } from "./debounce.js";

test("Runs once calls stop, attributed to only the calls it covers", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const runs: SpanContext[] = [];
    const debounced = debounce("work", () => void runs.push(currentSpan()!), 100);
    const callFrom = async (name: string): Promise<SpanContext> => {
        using _caller = await span({ name, traceId: generateTraceId() });
        debounced();
        return currentSpan()!;
    };

    const a = await callFrom("a");
    t.mock.timers.tick(99);
    const b = await callFrom("b");
    t.mock.timers.tick(99);
    assert.deepEqual(runs.map(run => run.name), []);
    t.mock.timers.tick(1);
    const c = await callFrom("c");
    t.mock.timers.tick(100);
    debounced();
    t.mock.timers.tick(100);

    const [shared, single, untraced] = runs;
    assert.equal(runs.length, 3);
    assert.equal(shared!.name, "work");
    assert.equal(shared!.parentId, undefined);
    assert.deepEqual(shared!.links, [a, b].map(({ traceId, spanId }) => ({ traceId, spanId })));
    assert.equal(single!.parentId, c.spanId);
    assert.equal(untraced!.parentId, undefined);
    assert.deepEqual(untraced!.links, []);
});
