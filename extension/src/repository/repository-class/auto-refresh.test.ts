import * as assert from "node:assert/strict";
import { test } from "node:test";
import { currentSpan, maxSpanLinks, span } from "../../o11y/span.js";
import { generateTraceId, type SpanContext } from "../../o11y/trace.js";
import { createAutoRefresher } from "./auto-refresh.js";

function createFakeClock() {
    let current = 0;
    let nextId = 1;
    const timers = new Map<number, { readonly due: number; readonly callback: () => void }>();

    async function flushMicrotasks(): Promise<void> {
        for (let i = 0; i < 6; i++) {
            await Promise.resolve();
        }
    }

    return {
        async advance(ms: number): Promise<void> {
            const target = current + ms;
            while (true) {
                let earliest: [number, { readonly due: number; readonly callback: () => void }] | undefined;
                for (const entry of timers.entries()) {
                    if (entry[1].due <= target && (!earliest || entry[1].due < earliest[1].due)) {
                        earliest = entry;
                    }
                }
                if (!earliest) {
                    break;
                }
                timers.delete(earliest[0]);
                current = earliest[1].due;
                earliest[1].callback();
                await flushMicrotasks();
            }
            current = target;
            await flushMicrotasks();
        },
        flushMicrotasks,
        now: () => current,
        pendingTimers: () => timers.size,
        scheduleTimer(this: void, callback: () => void, delayMs: number): () => void {
            const id = nextId++;
            timers.set(id, { callback, due: current + delayMs });
            return () => {
                timers.delete(id);
            };
        },
    };
}

function createHarness(cooldownMs = 5_000, debounceMs = 1_000) {
    const clock = createFakeClock();
    const runs: number[] = [];
    const spans: SpanContext[] = [];
    const refresher = createAutoRefresher({
        cooldownMs: () => cooldownMs,
        debounceMs: () => debounceMs,
        now: clock.now,
        onError: err => {
            throw err;
        },
        refresh: () => {
            runs.push(clock.now());
            spans.push(currentSpan()!);
            return Promise.resolve();
        },
        scheduleTimer: clock.scheduleTimer,
        whenReady: async () => {},
    });
    return { clock, refresher, runs, spans };
}

test("Coalesces a burst of requests until a full trailing debounce window of quiet elapses", async () => {
    const { clock, refresher, runs } = createHarness();

    refresher.request();
    await clock.advance(400);
    refresher.request();
    await clock.advance(400);
    refresher.request();
    await clock.advance(999);
    assert.deepStrictEqual(runs, []);

    await clock.advance(1);
    assert.deepStrictEqual(runs, [1_800]);
});

test("Does not fire at cooldown expiry when requests are still arriving near the end of cooldown", async () => {
    const { clock, refresher, runs } = createHarness();

    // First refresh runs at t=1000; cooldown lasts until t=6000.
    refresher.request();
    await clock.advance(1_000);
    assert.deepStrictEqual(runs, [1_000]);

    // An early request at t=2000 plus ongoing rebase bursts at t=5500 and t=5950 push the next run past t=6000.
    await clock.advance(1_000);
    refresher.request();
    await clock.advance(3_500);
    refresher.request();
    await clock.advance(450);
    refresher.request();

    // Cooldown expires at t=6000, 50ms later, while trailing quiet requires waiting until t=6950.
    await clock.advance(50);
    assert.deepStrictEqual(runs, [1_000]);

    await clock.advance(949);
    assert.deepStrictEqual(runs, [1_000]);

    await clock.advance(1);
    assert.deepStrictEqual(runs, [1_000, 6_950]);
});

test("Runs promptly at cooldown expiry when the follow-up request settled well before cooldown ended", async () => {
    const { clock, refresher, runs } = createHarness();

    refresher.request();
    await clock.advance(1_000);
    assert.deepStrictEqual(runs, [1_000]);

    // Request at t=2000 (quiet by t=3000, while cooldown lasts until t=6000).
    await clock.advance(1_000);
    refresher.request();
    await clock.advance(3_999);
    assert.deepStrictEqual(runs, [1_000]);

    await clock.advance(1);
    assert.deepStrictEqual(runs, [1_000, 6_000]);
});

test("Schedules a follow-up refresh when a request arrives while a refresh is running", async () => {
    const clock = createFakeClock();
    const runs: number[] = [];
    let finishFirstRefresh!: () => void;
    let callCount = 0;

    const refresher = createAutoRefresher({
        cooldownMs: () => 2_000,
        debounceMs: () => 1_000,
        now: clock.now,
        onError: err => assert.fail(String(err)),
        refresh: async () => {
            runs.push(clock.now());
            if (++callCount === 1) {
                await new Promise<void>(resolve => {
                    finishFirstRefresh = resolve;
                });
            }
        },
        scheduleTimer: clock.scheduleTimer,
        whenReady: async () => {},
    });

    refresher.request();
    await clock.advance(1_000);
    assert.deepStrictEqual(runs, [1_000]);

    // Request arrives at t=1500 while first refresh is still in flight; refresh finishes at t=1800.
    await clock.advance(500);
    refresher.request();
    await clock.advance(300);
    finishFirstRefresh();
    await clock.flushMicrotasks();

    // Cooldown ends at t=3800 (1800 + 2000 > 1500 + 1000).
    await clock.advance(1_999);
    assert.deepStrictEqual(runs, [1_000]);
    await clock.advance(1);
    assert.deepStrictEqual(runs, [1_000, 3_800]);
});

test("Re-checks trailing quiet if new requests arrive while waiting for whenReady", async () => {
    const clock = createFakeClock();
    const runs: number[] = [];
    let unblockReady!: () => void;
    let firstWait = true;

    const refresher = createAutoRefresher({
        cooldownMs: () => 0,
        debounceMs: () => 1_000,
        now: clock.now,
        onError: err => assert.fail(String(err)),
        refresh: () => {
            runs.push(clock.now());
            return Promise.resolve();
        },
        scheduleTimer: clock.scheduleTimer,
        whenReady: async () => {
            if (firstWait) {
                firstWait = false;
                await new Promise<void>(resolve => {
                    unblockReady = resolve;
                });
            }
        },
    });

    refresher.request();
    await clock.advance(1_000);
    assert.deepStrictEqual(runs, []);

    // While unfocused, another event arrives at t=2500, then window focuses at t=2600.
    await clock.advance(1_500);
    refresher.request();
    await clock.advance(100);
    unblockReady();
    await clock.flushMicrotasks();
    assert.deepStrictEqual(runs, []);

    // Must wait until t=3500 (2500 + 1000).
    await clock.advance(899);
    assert.deepStrictEqual(runs, []);
    await clock.advance(1);
    assert.deepStrictEqual(runs, [3_500]);
});

test("Reports refresh errors via onError and cancels pending work on dispose", async () => {
    const clock = createFakeClock();
    const errors: unknown[] = [];
    const boom = new Error("boom");

    const refresher = createAutoRefresher({
        cooldownMs: () => 1_000,
        debounceMs: () => 500,
        now: clock.now,
        onError: err => errors.push(err),
        refresh: () => {
            throw boom;
        },
        scheduleTimer: clock.scheduleTimer,
        whenReady: async () => {},
    });

    refresher.request();
    await clock.advance(500);
    assert.deepStrictEqual(errors, [boom]);

    refresher.request();
    assert.strictEqual(clock.pendingTimers(), 1);
    refresher.dispose();
    assert.strictEqual(clock.pendingTimers(), 0);
    await clock.advance(5_000);
    assert.deepStrictEqual(errors, [boom]);
});

test("Attributes each refresh to only the requests it covers", async () => {
    const { clock, refresher, spans } = createHarness(0);
    const requestFrom = async (name: string): Promise<SpanContext> => {
        using _request = await span({ name, traceId: generateTraceId() });
        refresher.request();
        return currentSpan()!;
    };

    const a = await requestFrom("a");
    const b = await requestFrom("b");
    await clock.advance(1_000);
    const c = await requestFrom("c");
    await clock.advance(1_000);
    for (let i = 0; i < maxSpanLinks + 2; i++) {
        await requestFrom(`burst ${i}`);
    }
    await clock.advance(1_000);

    const [shared, single, burst] = spans;
    assert.strictEqual(shared!.parentId, undefined);
    assert.deepStrictEqual(shared!.links, [a, b].map(({ traceId, spanId }) => ({ traceId, spanId })));
    assert.strictEqual(single!.parentId, c.spanId);
    assert.deepStrictEqual(single!.links, []);
    assert.strictEqual(burst!.links.length, maxSpanLinks);
    assert.strictEqual(burst!.droppedLinksCount, 2);
});
