import * as assert from "node:assert";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { type Browser, chromium, errors, type Locator, type Page, type Request, type Response } from "playwright-core";
import { COVERAGE_DIR, hasExtensionHostDump, rawCoverageDir, readExtensionDumps, writeCoverage } from "./coverage.js";

/** Timeout of the `before` hook opening the workbench. Generous: a cold extension host boot dominates it. */
export const LOAD_TIMEOUT_MS = 120_000;

/**
 * Everything is served locally, so the workbench's scripts load within 5s of the first request even on CI (p99 3.5s
 * over 320 runs). A navigation still going well past that has gone wrong, as when `workbench.js` once got no
 * response at all and the page never recovered, so it is abandoned and tried again.
 */
const NAVIGATION_TIMEOUT_MS = 10_000;
const NAVIGATION_ATTEMPTS = 2;

/** Left for capturing a screenshot once a wait inside a node:test hook or scenario gives up. */
const CAPTURE_GRACE_MS = 10_000;

/** Once the workbench is up, no single interaction should take anywhere near this long. */
const ACTION_TIMEOUT_MS = 30_000;

/** A scenario is a handful of interactions, each bounded by {@link ACTION_TIMEOUT_MS}. */
const SCENARIO_TIMEOUT_MS = 60_000;

/** Lets the waits inside a scenario, which share its deadline, report before the scenario does. */
const SCENARIO_GRACE_MS = 2_000;

/** The coverage hook: closing the workbench, waiting for the extension host's dump, and writing the reports. */
const COVERAGE_TIMEOUT_MS = 40_000;

/**
 * Kept back from {@link COVERAGE_TIMEOUT_MS} for mapping coverage to the sources and writing the
 * reports (well under a second locally), so a missing dump reports itself before the hook times out.
 */
const COVERAGE_REPORT_MS = 10_000;

/** Bazel's clock covers starting the services before this process, and stopping them after. */
const SERVICE_OVERHEAD_MS = 30_000;

/**
 * Bazel kills the test at `TEST_TIMEOUT` without reporting which wait was stuck. Every wait
 * is capped to this deadline, so the stuck one fails first with its own message.
 */
const SUITE_DEADLINE = ((): number => {
    const raw = process.env["TEST_TIMEOUT"] ?? "";
    assert.match(raw, /^[1-9][0-9]*$/u, "TEST_TIMEOUT is unset; this test must run via the service_test target");
    return Date.now() + Number(raw) * 1_000 - SERVICE_OVERHEAD_MS;
})();

/** The earlier of `timeoutMs` from now and the suite deadline. */
function deadlineIn(timeoutMs: number): number {
    return Math.min(Date.now() + timeoutMs, SUITE_DEADLINE);
}

/** Playwright treats a timeout of 0 as no timeout at all, so an expired deadline still yields 1ms. */
function playwrightTimeout(deadline: number): number {
    return Math.max(1, deadline - Date.now());
}

const TIMED_OUT = Symbol("timed out");

/** Settles with `work`, or with {@link TIMED_OUT} once `deadline` passes, whichever is first. */
async function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T | typeof TIMED_OUT> {
    const timer = new AbortController();
    try {
        return await Promise.race([
            work,
            delay(Math.max(0, deadline - Date.now()), TIMED_OUT, { signal: timer.signal }),
        ]);
    } finally {
        timer.abort();
    }
}

/** The browser defaults to 800x600, which squashes the SCM view and the screenshots. */
const WINDOW_SIZE = { height: 1_080, width: 1_920 };

const OUTPUT_PANEL = "[id=\"workbench.panel.output\"]";

/** The panel hosts the active view's filter in its own title bar, outside the view itself. */
const PANEL_FILTER = "[id=\"workbench.parts.panel\"] .viewpane-filter input";

const QUICK_INPUT = ".quick-input-widget";

function escapeRegExp(text: string): string {
    return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

/** Matches a rendered label in full, rather than as a substring. */
function exactly(label: string): RegExp {
    return new RegExp(`^${escapeRegExp(label)}$`, "u");
}

/**
 * `rules_itest` exports assigned ports keyed by canonical label. Matching on a suffix
 * keeps the test working regardless of how the repository is named, and of the suite
 * prefix each service target carries.
 */
function assignedPort(labelSuffix: string): number {
    const raw = process.env["ASSIGNED_PORTS"];
    assert.ok(raw, "ASSIGNED_PORTS is unset; this test must run via the service_test target");

    const ports = JSON.parse(raw) as Record<string, number>;
    const key = Object.keys(ports).find(candidate => candidate.endsWith(labelSuffix));
    assert.ok(key, `no service matching '${labelSuffix}' in ${Object.keys(ports).join(", ")}`);

    return ports[key]!;
}

/** Shared with the fixture task, which runs in the same test action. */
export function testTmpDir(): string {
    return process.env["TEST_TMPDIR"] ?? "/tmp";
}

export function workspaceDir(): string {
    const subdir = process.env["ITEST_WORKSPACE_SUBDIR"];
    assert.ok(subdir, "ITEST_WORKSPACE_SUBDIR is unset");
    return join(testTmpDir(), subdir);
}

/** Failures are always captured; `--test_env=ITEST_SCREENSHOTS=1` captures every scenario. */
const CAPTURE_ALL = process.env["ITEST_SCREENSHOTS"] === "1";

/** Screenshots land next to the test log, which Bazel zips into outputs.zip. */
async function capture(page: Page, name: string): Promise<void> {
    const dir = process.env["TEST_UNDECLARED_OUTPUTS_DIR"];
    if (dir === undefined) {
        return;
    }
    await mkdir(dir, { recursive: true });
    // Not the page default, which is all but spent when a scenario ran out of time.
    const png = await page.screenshot({ fullPage: true, timeout: CAPTURE_GRACE_MS });
    await writeFile(join(dir, `${name}.png`), png);
}

async function readRunfile(rlocationPath: string): Promise<string> {
    const runfiles = process.env["JS_BINARY__RUNFILES"] ?? process.env["RUNFILES_DIR"];
    assert.ok(runfiles, "RUNFILES_DIR is unset; this test must run via the service_test target");
    return (await readFile(join(runfiles, rlocationPath), "utf8")).trim();
}

export async function connect(): Promise<Browser> {
    const endpointFile = process.env["BROWSERLESS_ENDPOINT_FILE"];
    const tokenFile = process.env["BROWSERLESS_TOKEN_FILE"];

    let endpoint: URL;
    let token: string;
    if (endpointFile !== undefined) {
        assert.ok(tokenFile, "BROWSERLESS_TOKEN_FILE is unset");
        endpoint = new URL(await readRunfile(endpointFile));
        token = await readRunfile(tokenFile);
    } else {
        const envToken = process.env["BROWSERLESS_TOKEN"];
        assert.ok(envToken, "BROWSERLESS_TOKEN is unset");
        endpoint = new URL(`ws://127.0.0.1:${assignedPort("browserless_chromium_service")}`);
        token = envToken;
    }

    endpoint.searchParams.set("token", token);
    endpoint.searchParams.set(
        "launch",
        JSON.stringify({
            args: [`--window-size=${WINDOW_SIZE.width},${WINDOW_SIZE.height}`],
            defaultViewport: WINDOW_SIZE,
        }),
    );

    // CDP rather than Playwright's own protocol: it does not require the client version
    // to match the browser build shipped inside the browserless image.
    return await chromium.connectOverCDP(endpoint.toString());
}

let workbench: Page | undefined;

// Registered on import, so it runs ahead of each suite's own `after` closing the browser.
if (COVERAGE_DIR !== undefined) {
    const coverageDir = COVERAGE_DIR;
    after(async () => {
        if (workbench === undefined) {
            return;
        }
        const waitUntil = Date.now() + COVERAGE_TIMEOUT_MS - COVERAGE_REPORT_MS;
        // Closing the workbench asks the extension host to deactivate and exit, which is when
        // Node writes its coverage.
        await workbench.close();
        const rawDir = rawCoverageDir(testTmpDir());
        const dumps = await pollUntil(
            `the extension host to write its coverage to ${rawDir}`,
            async () => await readExtensionDumps(rawDir),
            hasExtensionHostDump,
            waitUntil - Date.now(),
        );
        await writeCoverage(dumps, coverageDir);
    }, { timeout: COVERAGE_TIMEOUT_MS });
}

/** Requests that have not finished, and how far each got, to tell a server that never answered from a slow body. */
function trackPendingRequests(page: Page): { describe: () => string; dispose: () => void } {
    const pending = new Map<Request, "awaiting response" | "receiving body">();
    const onRequest = (request: Request): void => void pending.set(request, "awaiting response");
    const onResponse = (response: Response): void => void pending.set(response.request(), "receiving body");
    const onDone = (request: Request): void => void pending.delete(request);

    page.on("request", onRequest);
    page.on("response", onResponse);
    page.on("requestfinished", onDone);
    page.on("requestfailed", onDone);

    return {
        describe: () =>
            pending.size === 0
                ? "no requests pending"
                : [...pending].map(([request, state]) => `${request.url()} (${state})`).join(", "),
        dispose: (): void => {
            page.off("request", onRequest);
            page.off("response", onResponse);
            page.off("requestfinished", onDone);
            page.off("requestfailed", onDone);
        },
    };
}

async function navigate(page: Page, url: string, deadline: number): Promise<void> {
    for (let attempt = 1;; attempt++) {
        const pending = trackPendingRequests(page);
        try {
            await page.goto(url, {
                timeout: Math.min(NAVIGATION_TIMEOUT_MS, playwrightTimeout(deadline)),
                waitUntil: "domcontentloaded",
            });
            return;
        } catch (error) {
            const stuck = `loading the workbench timed out on attempt ${attempt}; ${pending.describe()}`;
            if (!(error instanceof errors.TimeoutError)) {
                throw error;
            }
            if (attempt >= NAVIGATION_ATTEMPTS || Date.now() >= deadline) {
                throw new Error(stuck, { cause: error });
            }
            // Reported even when the retry succeeds, so how often this happens stays visible in the test log.
            console.warn(`${stuck}, retrying`);
        } finally {
            pending.dispose();
        }
    }
}

export async function openWorkbench(browser: Browser, workspaceFile?: string): Promise<Page> {
    const context = browser.contexts()[0] ?? await browser.newContext();
    const page = await context.newPage();
    // Fail inside the hook's own timeout, so the failure is captured rather than cut short.
    const loadDeadline = deadlineIn(LOAD_TIMEOUT_MS - CAPTURE_GRACE_MS);
    page.setDefaultTimeout(playwrightTimeout(loadDeadline));

    try {
        const editorUrl = new URL(`http://127.0.0.1:${assignedPort("code_server_service")}/`);
        editorUrl.searchParams.set(workspaceFile ? "workspace" : "folder", workspaceFile ?? workspaceDir());
        await navigate(page, editorUrl.toString(), loadDeadline);
        await page.locator(".monaco-workbench").waitFor({ state: "visible" });

        // The checkout entry is labelled by the repository's first status refresh. Waiting
        // for it here keeps a slow activation from eating into the first scenario's waits.
        await page.locator(".part.statusbar .statusbar-item")
            .filter({ has: page.locator(".codicon-git-branch"), hasText: /\S/u })
            .first()
            .waitFor({ state: "visible" });
    } catch (error) {
        await capture(page, "failure-open-workbench").catch(() => {});
        throw error;
    }

    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    workbench = page;

    return page;
}

/** Types a command into the palette and runs it. */
async function invokeCommand(page: Page, label: string): Promise<void> {
    const palette = page.locator(QUICK_INPUT);
    const row = pickerRow(palette, label);
    const deadline = deadlineIn(ACTION_TIMEOUT_MS);

    // VS Code evaluates `commandPalette` menu `when` clauses when the palette opens and
    // does not re-evaluate them while the palette is open. If a context key (such as
    // `resourceScheme` or an extension-set context) lands just after `Control+Shift+P`,
    // close and reopen the palette so the menu items are re-evaluated.
    for (let attemptTimeoutMs = 2_000;; attemptTimeoutMs = Math.min(attemptTimeoutMs * 2, 10_000)) {
        await page.keyboard.press("Control+Shift+P");
        await palette.waitFor({ state: "visible" });
        await page.keyboard.type(label);

        try {
            const remainingMs = playwrightTimeout(deadline);
            await row.first().waitFor({
                state: "visible",
                timeout: remainingMs <= attemptTimeoutMs ? remainingMs : attemptTimeoutMs,
            });
            break;
        } catch (error) {
            if (Date.now() >= deadline) {
                throw error;
            }
            await closePicker(page);
        }
    }

    // The builtin git extension contributes commands under labels identical to ours, and
    // hides only some of them, so an ambiguous label has to fail rather than pick one.
    assert.strictEqual(await row.count(), 1, `the palette lists more than one '${label}'`);

    // Clicked rather than accepted with the keyboard: the palette ranks a longer fuzzy
    // match above the exact one, so enter would run a neighbouring command.
    await row.click();
}

/** Runs a command by the label the command palette lists it under. */
export async function runCommand(page: Page, label: string): Promise<void> {
    await invokeCommand(page, label);
    await page.locator(QUICK_INPUT).waitFor({ state: "hidden" });
}

/**
 * Runs a command that replaces the palette with a quick pick of its own, identified by its
 * placeholder since the widget itself never closes in between.
 */
export async function openPicker(page: Page, label: string, placeholder: string): Promise<Locator> {
    await invokeCommand(page, label);

    const picker = page.locator(QUICK_INPUT);
    await picker.locator(`input[placeholder="${placeholder}"]`).waitFor({ state: "visible" });

    return picker;
}

/**
 * Runs a command that replaces the palette with an input box of its own, identified by the
 * value it opens with since the widget itself never closes in between. Returns the input.
 */
export async function openInputBox(page: Page, label: string, value: string): Promise<Locator> {
    await invokeCommand(page, label);

    const input = page.locator(QUICK_INPUT).locator("input").first();
    await pollUntil(`the input box to open with '${value}'`, () => input.inputValue(), current => current === value);

    return input;
}

/** Opens a workspace file, by its path relative to the workspace, as the active editor. */
export async function openFile(page: Page, relativePath: string): Promise<void> {
    const quickOpen = page.locator(QUICK_INPUT);

    await page.keyboard.press("Control+P");
    await quickOpen.waitFor({ state: "visible" });
    await page.keyboard.type(relativePath);

    // Recently opened files are listed before the typed filter applies, so wait for the match itself.
    const name = relativePath.split("/").at(-1) ?? relativePath;
    await pickerRow(quickOpen, name).first().click();
    await quickOpen.waitFor({ state: "hidden" });

    await page.locator(".part.editor .tab.active .label-name").filter({ hasText: exactly(name) })
        .waitFor({ state: "visible" });
    // The tab header renders before the editor body finishes loading and receives focus,
    // which is when VS Code updates `resourceScheme` and `window.activeTextEditor`.
    await page.locator(".part.editor .monaco-editor:focus-within .view-lines").first()
        .waitFor({ state: "visible" });
}

/**
 * Opens a quick pick from a status bar entry, identified by its placeholder since the
 * widget itself never closes in between.
 */
export async function openPickerFromStatusBar(
    page: Page,
    itemText: string,
    placeholder: string,
): Promise<Locator> {
    await statusBarItem(page, itemText).click();

    const picker = page.locator(QUICK_INPUT);
    await picker.locator(`input[placeholder="${placeholder}"]`).waitFor({ state: "visible" });

    return picker;
}

export async function closePicker(page: Page): Promise<void> {
    await page.keyboard.press("Escape");
    await page.locator(QUICK_INPUT).waitFor({ state: "hidden" });
}

/** The picker row whose label is exactly `label`. */
export function pickerRow(picker: Locator, label: string): Locator {
    return picker.locator(".monaco-list-row").filter({
        has: picker.page().locator(".label-name").filter({ hasText: exactly(label) }),
    });
}

/** Every row label the picker renders, in order, with the rendered padding collapsed. */
export async function pickerRowLabels(picker: Locator): Promise<string[]> {
    const labels = await picker.locator(".monaco-list-row .label-name").allInnerTexts();
    return labels.map(label => label.replaceAll(/\s+/gu, " ").trim());
}

/** The status bar entry rendering exactly `text`. */
function statusBarItem(page: Page, text: string): Locator {
    // Entries render an icon ahead of their text, which leaves whitespace in the match.
    const label = new RegExp(`^\\s*${escapeRegExp(text)}\\s*$`, "u");
    return page.locator(".part.statusbar .statusbar-item").filter({ hasText: label }).first();
}

/** Text the status bar is currently rendering, with its icons and padding collapsed. */
export async function statusBarText(page: Page): Promise<string> {
    return (await page.locator(".part.statusbar").innerText()).replaceAll(/\s+/gu, " ");
}

/**
 * Reveals the extension's output channel. `outputChannel.show()` focuses the output editor
 * some time after the panel appears, and a fill that lands in between loses its text to
 * that editor, so wait for focus to arrive first.
 */
export async function showGitOutput(page: Page): Promise<void> {
    await runCommand(page, "Git: Show Git Output");
    await page.locator(`${OUTPUT_PANEL}:focus-within`).waitFor({ state: "visible" });
}

/** Filter input of the view shown in the panel; inactive views may leave theirs in the DOM. */
function panelFilter(page: Page): Locator {
    return page.locator(PANEL_FILTER).filter({ visible: true });
}

/**
 * Lines of the output channel shown in the panel that mention `text`. The editor only
 * renders the tail, so filtering is the way to reach lines written during activation.
 * Reveal the panel with {@link showGitOutput} first.
 */
export async function filteredOutputPanelText(page: Page, text: string): Promise<string> {
    const filter = panelFilter(page);
    const lines = page.locator(OUTPUT_PANEL).locator(".view-lines");

    await lines.waitFor({ state: "visible" });
    await filter.fill(text);
    // Without this, a lost fill only surfaces as a timeout showing the unfiltered tail.
    assert.strictEqual(await filter.inputValue(), text, "the output filter did not receive the typed text");

    // Filtering is debounced, so the panel keeps rendering the unfiltered tail for a beat.
    return await pollUntil(
        `the output panel to render a line matching '${text}'`,
        // The editor word-wraps and renders spaces as non-breaking, so the rendered text
        // only resembles the logged line once whitespace is collapsed.
        async () => (await lines.innerText()).replaceAll(/\s+/gu, " "),
        rendered => rendered.includes(text),
    );
}

/** Shows the extension's trace-level lines, which include each git invocation, from then on. */
export async function traceGitOutput(page: Page): Promise<void> {
    const picker = await openPicker(page, "Developer: Set Log Level...", "Set Log Level");
    await pickerRow(picker, "Git Monolithic").click();
    await picker.locator(`input[placeholder=" Git Monolithic: Select log level"]`).waitFor({ state: "visible" });
    await pickerRow(picker, "Trace").click();
    await picker.waitFor({ state: "hidden" });
}

export async function closeOutputPanel(page: Page): Promise<void> {
    await page.getByRole("button", { name: "Hide Panel" }).click();
    await page.locator(OUTPUT_PANEL).waitFor({ state: "hidden" });
}

export async function closeAllEditors(page: Page): Promise<void> {
    await runCommand(page, "View: Close All Editors");
    await page.locator(".part.editor .tab").first().waitFor({ state: "hidden" });
}

/**
 * Text of the visible editor, with the rendered padding collapsed. Scoped to the editor
 * part so the SCM input box, which is a code editor of its own, cannot match.
 */
export async function editorText(page: Page): Promise<string> {
    const lines = page.locator(".part.editor .monaco-editor .view-lines").first();
    return (await lines.innerText()).replaceAll(/\s+/gu, " ").trim();
}

/**
 * Text rendered on each side of the visible diff editor, with the rendered padding
 * collapsed. Both sides load asynchronously, so callers have to poll.
 */
export async function diffEditorSides(page: Page): Promise<{ original: string; modified: string }> {
    const editor = page.locator(".monaco-diff-editor").first();

    async function side(name: "original" | "modified"): Promise<string> {
        const lines = editor.locator(`.editor.${name} .view-lines`);
        return (await lines.innerText()).replaceAll(/\s+/gu, " ").trim();
    }

    return { modified: await side("modified"), original: await side("original") };
}

export async function selectMenuItem(page: Page, title: string): Promise<void> {
    const item = page.getByRole("menuitem", { name: title, exact: true });
    await item.hover();
    await page.keyboard.press("Enter");
    await page.locator(".monaco-menu").waitFor({ state: "hidden" });
}

export async function loadTimelinePage(page: Page): Promise<boolean> {
    const tree = page.locator(".timeline-tree-view");
    const rows = tree.locator(".monaco-list-row");
    await tree.locator(".monaco-list").focus();
    await page.keyboard.press("End");
    await pollUntil(
        "the bottom of the Timeline page to render",
        () => rows.last().getAttribute("data-last-element"),
        last => last === "true",
    );
    const more = rows.filter({ hasText: "Load more" });
    if (!await more.count()) return false;
    const size = await rows.last().getAttribute("aria-setsize");
    const lastRow = tree.locator(".monaco-list-row[data-last-element=\"true\"]");
    await more.click();
    // A final page of one item takes the Load more row's place, leaving the size unchanged.
    await pollUntil(
        "the next Timeline page to arrive",
        async () => ({
            size: await rows.first().getAttribute("aria-setsize"),
            last: await lastRow.allInnerTexts(),
        }),
        next =>
            next.size !== null
            && (next.size !== size || (next.last.length === 1 && !/Load more|Loading/u.test(next.last[0] ?? ""))),
    );
    return true;
}

/**
 * A toast notification whose message matches `text`, e.g. from a non-modal
 * `window.showWarningMessage`.
 */
export function notification(page: Page, text: RegExp): Locator {
    return page.locator(".notifications-toasts .notification-list-item").filter({ hasText: text });
}

/** A modal dialog whose message matches `text`, e.g. from `window.showWarningMessage` with `modal: true`. */
export function dialog(page: Page, text: RegExp): Locator {
    return page.locator(".monaco-dialog-box").filter({ hasText: text });
}

/** The history view is a second `.scm-view`, and it renders commits rather than changes. */
export function scmView(page: Page): Locator {
    return page.locator(".scm-view:not(.scm-history-view)").first();
}

export async function openScmView(page: Page): Promise<Locator> {
    await page.keyboard.press("Control+Shift+G");
    const view = scmView(page);
    await view.waitFor({ state: "visible" });
    return view;
}

/**
 * The row of the SCM list whose resource label is exactly `fileName`. Repository header rows are
 * excluded, since a submodule's header carries the same label as its row in the parent.
 */
export function resourceRow(view: Locator, fileName: string): Locator {
    return view.locator(".monaco-list-row").filter({
        has: view.page().locator(".resource .label-name").filter({ hasText: exactly(fileName) }),
    });
}

/** Text of the commit message box, whose blank lines collapse into single spaces. */
export async function scmInputText(view: Locator): Promise<string> {
    const input = view.locator(".monaco-editor").first();
    return (await input.locator(".view-lines").innerText()).replaceAll(/\s+/gu, " ").trim();
}

/** The header row of an SCM resource group, e.g. `Staged`. */
function groupRow(view: Locator, group: string): Locator {
    // The header keeps the group name when populated and reads `Staged (empty)` otherwise.
    const name = new RegExp(`^${group}\\b`, "u");
    return view.locator(".monaco-list-row")
        .filter({ has: view.page().locator(".resource-group .name").filter({ hasText: name }) });
}

/** The count badge on the header row of an SCM resource group, e.g. `Staged`. */
export function groupCount(view: Locator, group: string): Locator {
    return groupRow(view, group).locator(".monaco-count-badge");
}

export async function invokeRowAction(view: Locator, fileName: string, action: string): Promise<void> {
    await clickHoverAction(resourceRow(view, fileName), action);
}

export async function invokeGroupAction(view: Locator, group: string, action: string): Promise<void> {
    await clickHoverAction(groupRow(view, group), action);
}

async function clickHoverAction(row: Locator, action: string): Promise<void> {
    const button = row.getByRole("button", { name: action });

    // Row actions only render while the row is hovered, and acting on one resource
    // re-renders the list out from under the pointer, so re-establish the hover on failure.
    for (let remaining = 3;; remaining--) {
        await row.hover();
        try {
            await button.click({ timeout: 5_000 });
            return;
        } catch (error) {
            if (remaining === 0) {
                throw error;
            }
        }
    }
}

/**
 * The extension writes to git asynchronously, so every git-side assertion has to wait for
 * the UI action to land rather than read once. A read still in flight at the deadline is
 * abandoned, since Playwright reads wait out their own, longer, timeout.
 */
export async function pollUntil<T>(
    describe: string,
    read: () => Promise<T>,
    predicate: (value: T) => boolean,
    timeoutMs = 30_000,
): Promise<T> {
    const deadline = deadlineIn(timeoutMs);
    let last = "no read completed";

    // Reads are cheap and usually settle on the first retry, so start tight and back off.
    for (let interval = 25;; interval = Math.min(interval * 2, 250)) {
        const value = await beforeDeadline(read(), deadline);
        if (value !== TIMED_OUT) {
            if (predicate(value)) {
                return value;
            }
            last = `last value: ${JSON.stringify(value)}`;
        }
        assert.ok(value !== TIMED_OUT && Date.now() < deadline, `timed out waiting for ${describe}; ${last}`);
        await delay(interval);
    }
}

/**
 * Builds the `scenario` declaration for a suite. Scenarios share one editor and one
 * repository, and each one builds on the state the previous left behind, so they must stay
 * in file order.
 */
export function createScenario(currentPage: () => Page): (name: string, body: () => Promise<void>) => void {
    return function scenario(name, body): void {
        const slug = name.replaceAll(/[^a-z0-9]+/giu, "-");

        // Timed here rather than by node:test, whose timeout skips the failure capture below.
        test(name, async () => {
            const deadline = deadlineIn(SCENARIO_TIMEOUT_MS);
            try {
                // Lets the stuck interaction itself report when the suite is almost out of time.
                currentPage().setDefaultTimeout(Math.min(ACTION_TIMEOUT_MS, playwrightTimeout(deadline)));
                const outcome = await beforeDeadline(body(), deadline + SCENARIO_GRACE_MS);
                assert.notStrictEqual(outcome, TIMED_OUT, "the scenario ran out of time; see the screenshot");
                if (CAPTURE_ALL) {
                    await capture(currentPage(), slug);
                }
            } catch (error) {
                // A closed page cannot be captured; the original failure is the useful one.
                await capture(currentPage(), `failure-${slug}`).catch(() => {});
                throw error;
            }
        });
    };
}
