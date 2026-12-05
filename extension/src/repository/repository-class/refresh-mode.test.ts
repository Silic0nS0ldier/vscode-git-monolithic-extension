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

    const first = requestRefresh("automatic");
    const pendingAutomatic = requestRefresh("automatic");
    const pendingManual = requestRefresh("manual");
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

    const automatic = requestRefresh("automatic");
    const manual = requestRefresh("manual");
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

    const first = requestRefresh("automatic");
    const manual = requestRefresh("manual");
    const automatic = requestRefresh("automatic");
    finishFirst();
    await Promise.all([first, manual, automatic]);

    assert.deepStrictEqual(modes, ["automatic", "manual"]);
});
