import * as assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import Watcher from "watcher";

async function waitFor(predicate: () => boolean): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!predicate()) {
        if (Date.now() >= deadline) {
            throw new Error("Timed out waiting for watcher event");
        }
        await delay(20);
    }
}

test("Recursive close visits only the removed subtree and supports reopening it", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "watcher-close-"));
    const removed = path.join(root, "removed");
    const child = path.join(removed, "child");
    const grandchild = path.join(child, "grandchild");
    const sibling = path.join(root, "removed-other");
    const watcher = new Watcher();
    try {
        await fs.mkdir(grandchild, { recursive: true });
        await fs.mkdir(sibling);
        await watcher._readyWait;
        for (const folder of [removed, child, grandchild, sibling]) {
            await watcher.watchDirectories([folder], { recursive: false }, () => {});
        }

        let enumerations = 0;
        watcher._watchers = new Proxy(watcher._watchers, {
            ownKeys(target) {
                enumerations++;
                return Reflect.ownKeys(target);
            },
        });
        watcher.watchersClose(removed);
        assert.strictEqual(enumerations, 0);
        assert.strictEqual(watcher._watchers[removed], undefined);
        assert.strictEqual(watcher._watchers[child], undefined);
        assert.strictEqual(watcher._watchers[grandchild], undefined);
        assert.strictEqual(watcher._watchers[sibling]?.length, 1);

        await watcher.watchDirectories([child], { recursive: false }, () => {});
        watcher.watchersClose(removed);
        assert.strictEqual(enumerations, 0);
        assert.strictEqual(watcher._watchers[child], undefined);
        assert.strictEqual(watcher._watchers[sibling]?.length, 1);
    } finally {
        watcher.close();
        await fs.rm(root, { recursive: true, force: true });
    }
});

test("Filtered and non-recursive closes preserve other watcher configurations", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "watcher-filter-"));
    const child = path.join(root, "child");
    const first = path.join(root, "first");
    const second = path.join(root, "second");
    const watcher = new Watcher();
    try {
        await fs.mkdir(child);
        await fs.writeFile(first, "");
        await fs.writeFile(second, "");
        await watcher._readyWait;
        await watcher.watchDirectories([root], { recursive: false }, () => {}, first);
        await watcher.watchDirectories([root], { recursive: false }, () => {}, second);
        await watcher.watchDirectories([child], { recursive: false }, () => {}, first);
        await watcher.watchDirectories([child], { recursive: false }, () => {}, second);

        watcher.watchersClose(root, first, false);
        assert.deepStrictEqual(watcher._watchers[root]?.map(config => config.filePath), [second]);
        assert.strictEqual(watcher._watchers[child]?.length, 2);

        watcher.watchersClose(root, first);
        assert.deepStrictEqual(watcher._watchers[child]?.map(config => config.filePath), [second]);
        assert.deepStrictEqual(watcher._watchers[root]?.map(config => config.filePath), [second]);

        watcher.watchersClose(root, second);
        assert.strictEqual(watcher._watchers[root], undefined);
        assert.strictEqual(watcher._watchers[child], undefined);
    } finally {
        watcher.close();
        await fs.rm(root, { recursive: true, force: true });
    }
});

test("Watching continues after a directory is removed and recreated", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "watcher-recreate-"));
    const removed = path.join(root, "removed");
    const nested = path.join(removed, "nested");
    const sibling = path.join(root, "sibling");
    const recreatedFile = path.join(removed, "new.txt");
    const siblingFile = path.join(sibling, "new.txt");
    await fs.mkdir(nested, { recursive: true });
    await fs.mkdir(sibling);

    const events: [string, string][] = [];
    const errors: Error[] = [];
    const watcher = new Watcher(root, { debounce: 20, ignoreInitial: true, recursive: true }, (event, target) => {
        events.push([event, target]);
    });
    watcher.on("error", (error: Error) => errors.push(error));
    try {
        await watcher._readyWait;
        await fs.rm(removed, { recursive: true });
        await waitFor(() => events.some(([event, target]) => event === "unlinkDir" && target === removed));
        assert.strictEqual(watcher._watchers[nested], undefined);

        await fs.mkdir(removed);
        await waitFor(() => events.some(([event, target]) => event === "addDir" && target === removed));
        if (process.platform !== "darwin" && process.platform !== "win32") {
            await waitFor(() => watcher._watchers[removed] !== undefined);
        }
        await fs.writeFile(recreatedFile, "recreated");
        await fs.writeFile(siblingFile, "sibling");
        await waitFor(() =>
            [recreatedFile, siblingFile].every(file =>
                events.some(([event, target]) => event === "add" && target === file)
            )
        );
        assert.deepStrictEqual(errors, []);
    } finally {
        watcher.close();
        await fs.rm(root, { recursive: true, force: true });
    }
});
