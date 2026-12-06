import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createRefreshRequester } from "./refresh-mode.js";

test("Upgrades a queued automatic refresh to manual", async () => {
    const modes: string[] = [];
    let finishFirst!: () => void;
    const requestRefresh = createRefreshRequester(async mode => {
        modes.push(mode);
        if (modes.length === 1) {
            await new Promise<void>(resolve => {
                finishFirst = resolve;
            });
        }
    });

    const first = requestRefresh("automatic", "tracked");
    const pendingAutomatic = requestRefresh("automatic", "tracked");
    const pendingManual = requestRefresh("manual", "tracked");
    finishFirst();
    await Promise.all([first, pendingAutomatic, pendingManual]);

    assert.deepStrictEqual(modes, ["automatic", "manual"]);
});

test("Queues a manual refresh when an automatic refresh is already running", async () => {
    const modes: string[] = [];
    let finishAutomatic!: () => void;
    const requestRefresh = createRefreshRequester(async mode => {
        modes.push(mode);
        if (mode === "automatic") {
            await new Promise<void>(resolve => {
                finishAutomatic = resolve;
            });
        }
    });

    const automatic = requestRefresh("automatic", "tracked");
    const manual = requestRefresh("manual", "tracked");
    finishAutomatic();
    await Promise.all([automatic, manual]);

    assert.deepStrictEqual(modes, ["automatic", "manual"]);
});

test("Does not downgrade a queued manual refresh to automatic", async () => {
    const modes: string[] = [];
    let finishFirst!: () => void;
    const requestRefresh = createRefreshRequester(async mode => {
        modes.push(mode);
        if (modes.length === 1) {
            await new Promise<void>(resolve => {
                finishFirst = resolve;
            });
        }
    });

    const first = requestRefresh("automatic", "tracked");
    const manual = requestRefresh("manual", "tracked");
    const automatic = requestRefresh("automatic", "tracked");
    finishFirst();
    await Promise.all([first, manual, automatic]);

    assert.deepStrictEqual(modes, ["automatic", "manual"]);
});

test("Merges queued tracked and untracked refreshes into a full refresh", async () => {
    const targets: string[] = [];
    let finishFirst!: () => void;
    const requestRefresh = createRefreshRequester(async (_mode, target) => {
        targets.push(target);
        if (targets.length === 1) {
            await new Promise<void>(resolve => {
                finishFirst = resolve;
            });
        }
    });

    const first = requestRefresh("automatic", "tracked");
    const tracked = requestRefresh("automatic", "tracked");
    const untracked = requestRefresh("manual", "untracked");
    finishFirst();
    await Promise.all([first, tracked, untracked]);

    assert.deepStrictEqual(targets, ["tracked", "all"]);
});

test("Keeps an idle untracked request selective", async () => {
    const targets: string[] = [];
    const requestRefresh = createRefreshRequester((_mode, target) => {
        targets.push(target);
        return Promise.resolve();
    });

    await requestRefresh("manual", "untracked");

    assert.deepStrictEqual(targets, ["untracked"]);
});
