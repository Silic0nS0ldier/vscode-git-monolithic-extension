import * as assert from "node:assert/strict";
import { test } from "node:test";
import { coalesce } from "./coalesce.js";

function gatedCalls(): { calls: number[]; gates: PromiseWithResolvers<void>[]; fn: (i: number) => Promise<number> } {
    const calls: number[] = [];
    const gates: PromiseWithResolvers<void>[] = [];
    return {
        calls,
        gates,
        fn: async (i: number) => {
            calls.push(i);
            const gate = Promise.withResolvers<void>();
            gates.push(gate);
            await gate.promise;
            return i;
        },
    };
}

test("Runs immediately when idle", async () => {
    const coalesced = coalesce("test", (x: number) => Promise.resolve(x * 2));
    assert.strictEqual(await coalesced(2), 4);
    assert.strictEqual(await coalesced(3), 6);
});

test("Merges calls made while busy into a single follow-up run", async () => {
    const { calls, gates, fn } = gatedCalls();
    const coalesced = coalesce("test", fn);

    const first = coalesced(1);
    const second = coalesced(2);
    const third = coalesced(3);
    const fourth = coalesced(4);

    assert.strictEqual(second, third);
    assert.strictEqual(third, fourth);
    assert.deepStrictEqual(calls, [1]);

    gates[0]!.resolve();
    assert.strictEqual(await first, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(calls, [1, 2]);

    gates[1]!.resolve();
    assert.deepStrictEqual(await Promise.all([second, third, fourth]), [2, 2, 2]);
    assert.deepStrictEqual(calls, [1, 2]);
});

test("Starts a new follow-up once the previous follow-up is running", async () => {
    const { calls, gates, fn } = gatedCalls();
    const coalesced = coalesce("test", fn);

    const first = coalesced(1);
    const second = coalesced(2);
    gates[0]!.resolve();
    await first;
    await new Promise(resolve => setImmediate(resolve));

    const third = coalesced(3);
    assert.notStrictEqual(third, second);
    gates[1]!.resolve();
    await second;
    await new Promise(resolve => setImmediate(resolve));
    gates[2]!.resolve();

    assert.strictEqual(await third, 3);
    assert.deepStrictEqual(calls, [1, 2, 3]);
});

test("Runs the follow-up after the current run rejects or throws synchronously", async () => {
    let calls = 0;
    const coalesced = coalesce("test", (mode: "throw" | "ok") => {
        calls++;
        if (mode === "throw") {
            throw new Error("sync");
        }
        return Promise.resolve(mode);
    });

    const first = coalesced("throw");
    const second = coalesced("ok");

    await assert.rejects(first, { message: "sync" });
    assert.strictEqual(await second, "ok");
    assert.strictEqual(calls, 2);
});

test("Keeps state per wrapper", async () => {
    const { calls, gates, fn } = gatedCalls();
    const a = coalesce("test", fn);
    const b = coalesce("test", fn);

    const pending = [a(1), b(2)];
    assert.deepStrictEqual(calls, [1, 2]);
    gates.forEach(gate => gate.resolve());
    assert.deepStrictEqual(await Promise.all(pending), [1, 2]);
});

test("Preserves the this binding of the wrapper", async () => {
    const obj = {
        value: 42,
        get: coalesce("test", function(this: { value: number }) {
            return Promise.resolve(this.value);
        }),
    };
    assert.strictEqual(await obj.get(), 42);
});
