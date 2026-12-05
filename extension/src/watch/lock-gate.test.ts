import * as assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createLockGate, transientGitLocks } from "./lock-gate.js";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "git-lock-gate-"));
    try {
        await fn(dir);
    } finally {
        await fs.rm(dir, { force: true, recursive: true });
    }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() >= deadline) {
            throw new Error("timed out waiting for lock recall");
        }
        await delay(10);
    }
}

test("Passes events straight through when no lock file exists", async () => {
    await withTempDir(dotGit => {
        const recalled: [string, string][] = [];
        const gate = createLockGate<string>(transientGitLocks(dotGit), [], entries => {
            recalled.push(...entries.entries());
        });
        try {
            assert.strictEqual(gate.handle("change", "/repo/file.txt", true), false);
            assert.deepStrictEqual(recalled, []);
        } finally {
            gate.dispose();
        }
        return Promise.resolve();
    });
});

test("Flushes remembered working-tree and important events as soon as .git locks clear without needing more events", async () => {
    await withTempDir(async dotGit => {
        const gitignore = "/repo/.gitignore";
        const locks = transientGitLocks(dotGit);
        const indexLock = path.join(dotGit, "index.lock");
        const headLock = path.join(dotGit, "HEAD.lock");
        const recalled: [string, string][] = [];

        await fs.writeFile(indexLock, "");
        await fs.writeFile(headLock, "");

        const gate = createLockGate<string>(locks, [gitignore], entries => {
            recalled.push(...entries.entries());
        });
        try {
            // Non-watchable directory events do not occupy the first-event slot.
            assert.ok(gate.handle("addDir", "/repo/sub", false));
            assert.ok(gate.handle("change", "/repo/first.txt", true));
            assert.ok(gate.handle("change", "/repo/other.txt", true));
            assert.ok(gate.handle("change", gitignore, true));
            assert.deepStrictEqual(recalled, []);

            // Removing only one of the two locks keeps events held.
            await fs.unlink(indexLock);
            await delay(50);
            assert.deepStrictEqual(recalled, []);

            // Removing the remaining lock flushes automatically via the .git release watcher.
            await fs.unlink(headLock);
            await waitFor(() => recalled.length > 0);
            assert.deepStrictEqual(recalled, [
                ["/repo/first.txt", "change"],
                [gitignore, "change"],
            ]);
        } finally {
            gate.dispose();
        }
    });
});

test("Disposing while locked drops remembered events and stops watching", async () => {
    await withTempDir(async dotGit => {
        const indexLock = path.join(dotGit, "index.lock");
        await fs.writeFile(indexLock, "");

        const recalled: [string, string][] = [];
        const gate = createLockGate<string>(transientGitLocks(dotGit), [], entries => {
            recalled.push(...entries.entries());
        });

        assert.ok(gate.handle("change", "/repo/file.txt", true));
        gate.dispose();

        await fs.unlink(indexLock);
        await delay(50);
        assert.deepStrictEqual(recalled, []);
    });
});
