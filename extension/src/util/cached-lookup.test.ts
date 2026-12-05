import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createCachedLookup } from "./cached-lookup.js";

function countingLookup<T>(results: (() => Promise<T>)[]): { calls: () => number; load: () => Promise<T> } {
    let calls = 0;
    return {
        calls: () => calls,
        load: () => results[calls++]!(),
    };
}

test("Loads once until invalidated", async () => {
    const { calls, load } = countingLookup([() => Promise.resolve("first"), () => Promise.resolve("second")]);
    const lookup = createCachedLookup(load);

    assert.strictEqual(await lookup.get(), "first");
    assert.strictEqual(await lookup.get(), "first");
    assert.strictEqual(calls(), 1);

    lookup.invalidate();
    assert.strictEqual(await lookup.get(), "second");
    assert.strictEqual(calls(), 2);
});

test("Concurrent callers share one load", async () => {
    const { calls, load } = countingLookup([() => Promise.resolve("only")]);
    const lookup = createCachedLookup(load);

    assert.deepStrictEqual(await Promise.all([lookup.get(), lookup.get()]), ["only", "only"]);
    assert.strictEqual(calls(), 1);
});

test("A failed load is retried by the next caller", async () => {
    const { calls, load } = countingLookup([
        () => Promise.reject(new Error("unavailable")),
        () => Promise.resolve("ok"),
    ]);
    const lookup = createCachedLookup(load);

    await assert.rejects(lookup.get(), { message: "unavailable" });
    assert.strictEqual(await lookup.get(), "ok");
    assert.strictEqual(calls(), 2);
});

test("A failed load does not evict one started after invalidating", async () => {
    const failure = Promise.withResolvers<string>();
    const { calls, load } = countingLookup([() => failure.promise, () => Promise.resolve("fresh")]);
    const lookup = createCachedLookup(load);

    const stale = lookup.get();
    lookup.invalidate();
    assert.strictEqual(await lookup.get(), "fresh");

    failure.reject(new Error("stale"));
    await assert.rejects(stale);
    assert.strictEqual(await lookup.get(), "fresh");
    assert.strictEqual(calls(), 2);
});
