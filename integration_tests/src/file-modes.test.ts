import * as assert from "node:assert";
import { after, before } from "node:test";
import type { Locator, Page } from "playwright-core";
import {
    connect,
    createScenario,
    groupCount,
    LOAD_TIMEOUT_MS,
    openScmView,
    openWorkbench,
    pollUntil,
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

/** The badges VSCode joins after the row's label, e.g. `M, +x`. */
async function rowBadge(row: Locator): Promise<string> {
    // The badge is a pseudo-element, so it is absent from the rendered text.
    const content = await row.locator(".monaco-icon-label").first().evaluate(el =>
        getComputedStyle(el, "::after").content
    );
    return content === "none" ? "" : content.replaceAll("\"", "");
}

scenario("a file replaced by a symbolic link is listed as changed", async () => {
    const view = await openScmView(page);

    await groupCount(view, "Staged").filter({ hasText: /^1$/u }).waitFor({ state: "visible" });
    await groupCount(view, "Tracked").filter({ hasText: /^2$/u }).waitFor({ state: "visible" });
    await resourceRow(view, "staged-link.txt").waitFor({ state: "visible" });
    await resourceRow(view, "unstaged-link.txt").waitFor({ state: "visible" });
    await resourceRow(view, "script.sh").waitFor({ state: "visible" });
});

scenario("a change of mode is badged beside the status", async () => {
    const view = await openScmView(page);

    // VSCode badges a symbolic link itself, after the badges of extensions.
    const expected: [string, string][] = [
        ["script.sh", "M, +x"],
        ["unstaged-link.txt", "M, T, ⤷"],
        ["staged-link.txt", "M, T, ⤷"],
    ];
    for (const [fileName, badge] of expected) {
        await pollUntil(
            `${fileName} to be badged ${badge}`,
            () => rowBadge(resourceRow(view, fileName)),
            b => b === badge,
        );
    }
});

scenario("a change of mode is described in the row's tooltip", async () => {
    const view = await openScmView(page);

    const tooltip = (fileName: string) =>
        resourceRow(view, fileName).locator("[data-tooltip]").getAttribute("data-tooltip");
    assert.strictEqual(await tooltip("script.sh"), "Modified • Made executable (100644 → 100755)");
    assert.strictEqual(await tooltip("unstaged-link.txt"), "Modified • File → Symbolic link (100644 → 120000)");
});

scenario("the diff of a change of mode is titled with both modes", async () => {
    const view = await openScmView(page);

    await resourceRow(view, "script.sh").locator(".label-name").click();
    const title = page.locator(".part.editor .tab.active .label-name");
    const text = await pollUntil(
        "the diff to open",
        async () => await title.count() ? await title.innerText() : "",
        text => text.startsWith("script.sh"),
    );
    assert.strictEqual(text, "script.sh (Working Tree), Made executable (100644 → 100755)");
});
