import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
    getFileTimelinePage,
    orderedTimestamp,
    parseFileCursor,
    readStableHistory,
    remainingLiveOffset,
} from "./paging.js";

test("History resolves and rereads a stable tip when repository status has not supplied one", async () => {
    const head = "a".repeat(40);
    const reads: (string | undefined)[] = [];
    const result = await readStableHistory(
        undefined,
        tip => {
            reads.push(tip);
            return Promise.resolve(tip ? ["stable"] : ["possibly stale"]);
        },
        () => Promise.resolve(head),
    );
    assert.deepStrictEqual(result, { tip: head, commits: ["stable"] });
    assert.deepStrictEqual(reads, [undefined, head]);

    const empty = await readStableHistory(undefined, () => Promise.resolve([]), () => {
        assert.fail("An empty history does not need its unborn HEAD resolved");
        return Promise.resolve(undefined);
    });
    assert.deepStrictEqual(empty, { tip: undefined, commits: [] });
    await assert.rejects(
        readStableHistory(undefined, () => Promise.resolve(["commit"]), () => Promise.resolve("--all")),
    );
});

test("Live entries and commits share the file Timeline page budget", () => {
    const commits = Array.from({ length: 9 }, (_, index) => index);
    for (const liveCount of [0, 1, 2]) {
        const page = getFileTimelinePage(commits, 5, liveCount);
        assert.strictEqual(page.liveCount, liveCount);
        assert.strictEqual(page.commitCount, 5 - liveCount);
        assert.strictEqual(page.nextLiveOffset, undefined);
    }
});

test("One-item pages retain live entries before committed history", () => {
    const commits = [0, 1];
    assert.deepStrictEqual(getFileTimelinePage(commits, 1, 2), {
        liveCount: 1,
        commitCount: 0,
        nextLiveOffset: 1,
    });
    assert.deepStrictEqual(getFileTimelinePage(commits, 1, 2, 1), {
        liveCount: 1,
        commitCount: 0,
        nextLiveOffset: undefined,
    });
    assert.deepStrictEqual(getFileTimelinePage([0], 1, 0, 1), {
        liveCount: 0,
        commitCount: 1,
        nextLiveOffset: undefined,
    });
});

test("A status change between pages does not skip the remaining staged entry", () => {
    const working = { ref: "" };
    const staged = { ref: "~" };
    assert.strictEqual(remainingLiveOffset([working, staged], 1), 1);
    assert.strictEqual(remainingLiveOffset([staged], 1), 0);
    assert.strictEqual(remainingLiveOffset([working], 1), 1);
    assert.strictEqual(remainingLiveOffset([], 1), 0);
    const offset = remainingLiveOffset([staged], 1);
    assert.deepStrictEqual(getFileTimelinePage([0], 1, 1, offset), {
        liveCount: 1,
        commitCount: 0,
        nextLiveOffset: undefined,
    });
});

test("Timeline timestamps preserve Git traversal order across page boundaries", () => {
    assert.strictEqual(orderedTimestamp(100), 100);
    assert.strictEqual(orderedTimestamp(90, 100), 90);
    assert.strictEqual(orderedTimestamp(100, 100), 99);
    assert.strictEqual(orderedTimestamp(120, 99), 98);
    assert.strictEqual(orderedTimestamp(50, 98), 50);
    assert.throws(() => orderedTimestamp(Number.NaN));
    assert.throws(() => orderedTimestamp(0, Number.POSITIVE_INFINITY));
    assert.throws(() => orderedTimestamp(-8_640_000_000_000_000, -8_640_000_000_000_000));
});

test("File Timeline cursors retain their tip, path, offset and ordering timestamp", () => {
    const cursor = { hash: "a".repeat(40), path: "old\nfile", skip: 50, before: 99 };
    assert.deepStrictEqual(parseFileCursor(JSON.stringify(cursor)), cursor);
    assert.deepStrictEqual(parseFileCursor(JSON.stringify({ path: "file", skip: 1, before: 0 })), {
        hash: undefined,
        path: "file",
        skip: 1,
        before: 0,
    });
    assert.throws(() => parseFileCursor("{\"hash\":\"--all\",\"path\":\"file\",\"skip\":1,\"before\":0}"));
    for (const skip of [-1, 1.5, "1", null]) {
        assert.throws(() => parseFileCursor(JSON.stringify({ path: "file", skip, before: 0 })));
    }
    for (const before of [null, 1.5, "1", 8_640_000_000_000_001]) {
        assert.throws(() => parseFileCursor(JSON.stringify({ path: "file", skip: 1, before })));
    }
    for (const liveOffset of [0, 2, -1, 1.5, "1", null]) {
        assert.throws(() => parseFileCursor(JSON.stringify({ path: "file", skip: 0, before: 99, liveOffset })));
    }
    assert.deepStrictEqual(parseFileCursor(JSON.stringify({ path: "file", skip: 0, before: 99, liveOffset: 1 })), {
        hash: undefined,
        path: "file",
        skip: 0,
        before: 99,
        liveOffset: 1,
    });
    assert.throws(() => parseFileCursor("{\"path\":\"file\"}"));
});
