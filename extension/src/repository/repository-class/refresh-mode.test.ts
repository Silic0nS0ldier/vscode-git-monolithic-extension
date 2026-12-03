import test from "ava";
import { createRefreshRequester } from "./refresh-mode.js";

test("Upgrades a queued automatic refresh to manual", async t => {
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

    t.deepEqual(modes, ["automatic", "manual"]);
});

test("Queues a manual refresh when an automatic refresh is already running", async t => {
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

    t.deepEqual(modes, ["automatic", "manual"]);
});

test("Does not downgrade a queued manual refresh to automatic", async t => {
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

    t.deepEqual(modes, ["automatic", "manual"]);
});
