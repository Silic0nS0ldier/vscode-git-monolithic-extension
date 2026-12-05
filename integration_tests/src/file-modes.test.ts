import { after, before } from "node:test";
import type { Page } from "playwright-core";
import {
    connect,
    createScenario,
    groupCount,
    LOAD_TIMEOUT_MS,
    openScmView,
    openWorkbench,
    resourceRow,
} from "./harness.js";

let browser: Awaited<ReturnType<typeof connect>>;
let page: Page;

before(async () => {
    browser = await connect();
    page = await openWorkbench(browser);
}, { timeout: LOAD_TIMEOUT_MS });

after(async () => {
    await browser.close();
});

const scenario = createScenario(() => page);

scenario("a file replaced by a symbolic link is listed as changed", async () => {
    const view = await openScmView(page);

    await groupCount(view, "Staged").filter({ hasText: /^1$/u }).waitFor({ state: "visible" });
    await groupCount(view, "Tracked").filter({ hasText: /^2$/u }).waitFor({ state: "visible" });
    await resourceRow(view, "staged-link.txt").waitFor({ state: "visible" });
    await resourceRow(view, "unstaged-link.txt").waitFor({ state: "visible" });
    await resourceRow(view, "script.sh").waitFor({ state: "visible" });
});
