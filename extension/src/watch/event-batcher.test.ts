import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { WatchEvent } from "./backend.js";
import { createEventBatcher } from "./event-batcher.js";

test("Debounces to one latest event per path after changes stop", async () => {
    const events: WatchEvent[] = [];
    const batcher = createEventBatcher(10, batch => events.push(...batch));

    batcher.push({ event: "add", path: "/repo/a.txt", watchable: true });
    batcher.push({ event: "change", path: "/repo/a.txt", watchable: true });
    batcher.push({ event: "change", path: "/repo/b.txt", watchable: true });
    await delay(20);

    assert.deepStrictEqual(events, [
        { event: "change", path: "/repo/a.txt", watchable: true },
        { event: "change", path: "/repo/b.txt", watchable: true },
    ]);
    batcher.dispose();
});

test("Keeps a watchable event when a directory event follows for the same path", async () => {
    const events: WatchEvent[] = [];
    const batcher = createEventBatcher(0, batch => events.push(...batch));

    batcher.push({ event: "change", path: "/repo/file", watchable: true });
    batcher.push({ event: "unlinkDir", path: "/repo/file", watchable: false });
    await delay(10);

    assert.deepStrictEqual(events, [
        { event: "change", path: "/repo/file", watchable: true },
    ]);
    batcher.dispose();
});

test("Drops pending events when disposed", async () => {
    const events: WatchEvent[] = [];
    const batcher = createEventBatcher(10, batch => events.push(...batch));

    batcher.push({ event: "change", path: "/repo/file", watchable: true });
    batcher.dispose();
    await delay(20);

    assert.deepStrictEqual(events, []);
});
