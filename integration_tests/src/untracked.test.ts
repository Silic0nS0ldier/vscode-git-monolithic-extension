import * as assert from "node:assert";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { after, before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Locator, Page } from "playwright-core";
import { setLocalConfig, setUserConfig, status, unsetLocalConfig, unsetUserConfig, userGit } from "./git.js";
import {
    closeOutputPanel,
    connect,
    createScenario,
    filteredOutputPanelText,
    groupCount,
    invokeGroupAction,
    invokeRowAction,
    LOAD_TIMEOUT_MS,
    openScmView,
    openWorkbench,
    pollUntil,
    resourceRow,
    runCommand,
    scmView,
    showGitOutput,
    traceGitOutput,
    workspaceDir,
} from "./harness.js";

/** The extension's defaults for `git_monolithic.autorefreshDebounce` and `git_monolithic.watcherDebounce`. */
const AUTOREFRESH_DEBOUNCE_MS = 1_000;
const WATCHER_DEBOUNCE_MS = 500;

/** Row labels of the untracked files `fixtures/untracked.sh` writes. `lib` is the nested repository `vendor/lib`. */
const INITIAL = [
    "root.txt",
    "beside.txt",
    ".gitignore",
    "a.txt",
    "b.txt",
    "lib",
    "bad.txt",
    "colon.txt",
    "magic.txt",
    "star.txt",
    "brackets.txt",
    "dash.txt",
    "space.txt",
    "unicode.txt",
    "ab.txt",
    "upper.txt",
];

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

async function write(relativePath: string, content: string): Promise<void> {
    const path = join(workspaceDir(), relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
}

async function untrackedCount(view: Locator, count: number): Promise<void> {
    await groupCount(view, "Untracked").filter({ hasText: new RegExp(`^${count}$`, "u") }).waitFor({
        state: "visible",
    });
}

scenario("every untracked file is listed, including those inside wholly untracked folders", async () => {
    const view = await openScmView(page);

    await untrackedCount(view, INITIAL.length);
    for (const label of INITIAL) {
        await resourceRow(view, label).waitFor({ state: "visible" });
    }
    // Ignored-only and empty folders contribute nothing, which the count already shows.
    assert.strictEqual(await resourceRow(view, "only.log").count(), 0);
});

scenario("a file added inside a wholly untracked folder is listed", async () => {
    const view = scmView(page);

    await write("new/deep/c.txt", "c\n");

    await resourceRow(view, "c.txt").waitFor({ state: "visible" });
    await untrackedCount(view, INITIAL.length + 1);
});

scenario("the files of a new untracked folder are listed", async () => {
    const view = scmView(page);

    await write("fresh/nested/fresh.txt", "fresh\n");

    await resourceRow(view, "fresh.txt").waitFor({ state: "visible" });
    await untrackedCount(view, INITIAL.length + 2);
});

scenario("deleting the last file of an untracked folder removes it from the list", async () => {
    const view = scmView(page);

    await rm(join(workspaceDir(), "fresh", "nested", "fresh.txt"));

    await resourceRow(view, "fresh.txt").waitFor({ state: "detached" });
    await untrackedCount(view, INITIAL.length + 1);
});

scenario("a pattern added to an ignore file inside an untracked folder hides what it matches", async () => {
    const view = scmView(page);

    await write("new/.gitignore", "deep/\n");

    await resourceRow(view, "b.txt").waitFor({ state: "detached" });
    await resourceRow(view, "c.txt").waitFor({ state: "detached" });
    await untrackedCount(view, INITIAL.length - 1);
});

scenario("a file written as a refresh starts is listed", async () => {
    const view = scmView(page);

    // Whether the write lands before, during or after the refresh's git calls, a watcher event
    // follows it, and that event schedules a refresh of its own.
    await runCommand(page, "Git: Refresh");
    await write("new/late.txt", "late\n");

    await resourceRow(view, "late.txt").waitFor({ state: "visible" });
    await untrackedCount(view, INITIAL.length);
});

scenario("staging a file from a wholly untracked folder stages only that file", async () => {
    const view = scmView(page);

    await invokeRowAction(view, "a.txt", "Stage Changes");

    const current = await pollUntil("new/a.txt to be staged", status, s => s["new/a.txt"] === "A ");
    assert.strictEqual(current["new/late.txt"], "??");
    await groupCount(view, "Staged").filter({ hasText: /^1$/u }).waitFor({ state: "visible" });
    await untrackedCount(view, INITIAL.length - 1);
});

/** The latest git invocation the output panel shows a line mentioning `text` for, by its sequence number. */
async function latestInvocation(text: string): Promise<number> {
    const rendered = await filteredOutputPanelText(page, text);
    return Math.max(...[...rendered.matchAll(/CMD_0_(\d+) > git/gu)].map(([, id]) => parseId(id)));
}

function parseId(id: string | undefined): number {
    assert.ok(id !== undefined && /^\d+$/u.test(id), `unexpected invocation id ${id}`);
    return [...id].reduce((value, digit) => value * 10 + digit.charCodeAt(0) - 48, 0);
}

function invocationCount(rendered: string, command: string): number {
    return rendered.split(`> git ${command}`).length - 1;
}

scenario("a refresh reads the status git's untracked cache serves, and lists only collapsed folders", async () => {
    await traceGitOutput(page);
    await write("traced/traced.txt", "traced\n");
    await resourceRow(scmView(page), "traced.txt").waitFor({ state: "visible" });
    await showGitOutput(page);

    await filteredOutputPanelText(
        page,
        "> git -c diff.ignoreSubmodules=untracked status -z --porcelain=v2 --branch --untracked-files=normal",
    );
    await filteredOutputPanelText(page, "> git --literal-pathspecs ls-files -z --others --exclude-standard --");
});

scenario("ordinary refreshes reuse the config deciding how status is read", async () => {
    const statusConfigCommand = "config --get status.showUntrackedFiles";
    const submoduleConfigCommand = "config --get diff.ignoreSubmodules";
    await runCommand(page, "Git: Refresh");
    const beforeStatus = invocationCount(
        await filteredOutputPanelText(page, statusConfigCommand),
        statusConfigCommand,
    );
    const beforeSubmodules = invocationCount(
        await filteredOutputPanelText(page, submoduleConfigCommand),
        submoduleConfigCommand,
    );

    await write("config-cached/config-cached.txt", "cached\n");
    await resourceRow(scmView(page), "config-cached.txt").waitFor({ state: "visible" });

    assert.strictEqual(
        invocationCount(await filteredOutputPanelText(page, statusConfigCommand), statusConfigCommand),
        beforeStatus,
    );
    assert.strictEqual(
        invocationCount(await filteredOutputPanelText(page, submoduleConfigCommand), submoduleConfigCommand),
        beforeSubmodules,
    );
});

scenario("a local config change invalidates the cached status config", async () => {
    const before = await latestInvocation("--untracked-files=normal");

    await setLocalConfig("status.showUntrackedFiles", "all");

    await pollUntil(
        "the status config change to be refreshed",
        () => latestInvocation("--untracked-files=all"),
        invocation => invocation > before,
    );
    await unsetLocalConfig("status.showUntrackedFiles");
    await pollUntil(
        "the restored status config to be refreshed",
        () => latestInvocation("--untracked-files=normal"),
        invocation => invocation > before,
    );
});

scenario("a deliberate refresh invalidates config not covered by the repository watcher", async () => {
    await setUserConfig("diff.ignoreSubmodules", "all");
    await write("global-config/global-config.txt", "global\n");
    await resourceRow(scmView(page), "global-config.txt").waitFor({ state: "visible" });

    assert.match(
        await pollUntil(
            "the cached status options to remain in use",
            async () =>
                (await filteredOutputPanelText(page, "--untracked-files=normal"))
                    .split("CMD_0_").at(-1) ?? "",
            line => line.includes("--untracked-files=normal"),
        ),
        /diff\.ignoreSubmodules=untracked/u,
    );

    await runCommand(page, "Git: Refresh");
    await pollUntil(
        "the global config change to take effect after refresh",
        async () =>
            (await filteredOutputPanelText(page, "--untracked-files=normal"))
                .split("CMD_0_").at(-1) ?? "",
        line => line.includes("--untracked-files=normal") && !line.includes("diff.ignoreSubmodules=untracked"),
    );

    await unsetUserConfig("diff.ignoreSubmodules");
    await runCommand(page, "Git: Refresh");
    await pollUntil(
        "the global config removal to take effect",
        async () =>
            (await filteredOutputPanelText(page, "--untracked-files=normal"))
                .split("CMD_0_").at(-1) ?? "",
        line => line.includes("diff.ignoreSubmodules=untracked"),
    );
});

scenario("automatic refreshes stop without saving the untracked cache, while manual refresh saves it", async () => {
    await userGit("update-index", "--no-untracked-cache");
    const before = await latestInvocation("--untracked-files=normal");
    await setLocalConfig("core.untrackedCache", "true");
    await write("cached/cached.txt", "cached\n");
    await resourceRow(scmView(page), "cached.txt").waitFor({ state: "visible" });
    assert.ok(await latestInvocation("--untracked-files=normal") > before, "the change was not refreshed");
    assert.ok(
        !(await readFile(join(workspaceDir(), ".git", "index"))).includes("UNTR"),
        "automatic refresh saved the untracked cache",
    );

    const quiet = AUTOREFRESH_DEBOUNCE_MS + WATCHER_DEBOUNCE_MS + 2_000;
    await pollUntil(
        "refreshes to stop",
        async () => {
            const before = await latestInvocation("--untracked-files=normal");
            await delay(quiet);
            return before === await latestInvocation("--untracked-files=normal");
        },
        settled => settled,
        30_000,
    );

    await runCommand(page, "Git: Refresh");
    await pollUntil(
        "manual refresh to save the untracked cache",
        () => readFile(join(workspaceDir(), ".git", "index")),
        index => index.includes("UNTR"),
    );
    await pollUntil(
        "cache-only index writes not to trigger another refresh",
        async () => {
            const before = await latestInvocation("--untracked-files=normal");
            await delay(quiet);
            return before === await latestInvocation("--untracked-files=normal");
        },
        settled => settled,
        30_000,
    );

    await closeOutputPanel(page);
});

scenario("semantic index comparison handles split indexes", async () => {
    await showGitOutput(page);
    await userGit("update-index", "--index-version=4");
    await userGit("update-index", "--split-index");
    await userGit("update-index", "--no-untracked-cache");

    const before = await latestInvocation("--untracked-files=normal");
    await runCommand(page, "Git: Refresh");
    await pollUntil(
        "manual refresh to save the split index untracked cache",
        () => readFile(join(workspaceDir(), ".git", "index")),
        index => index.includes("UNTR"),
    );
    assert.ok(await latestInvocation("--untracked-files=normal") > before, "the manual refresh did not run");

    const quiet = AUTOREFRESH_DEBOUNCE_MS + WATCHER_DEBOUNCE_MS + 2_000;
    await pollUntil(
        "split-index cache writes not to trigger another refresh",
        async () => {
            const before = await latestInvocation("--untracked-files=normal");
            await delay(quiet);
            return before === await latestInvocation("--untracked-files=normal");
        },
        settled => settled,
        30_000,
    );
});

scenario("the untracked group exposes controls for a decoupled refresh", async () => {
    const view = scmView(page);

    await invokeGroupAction(view, "Untracked", "Toggle Untracked Refresh");
    await view.locator(".resource-group .name").filter({ hasText: /^Untracked\*$/u })
        .waitFor({ state: "visible" });
    await view.getByRole("button", { name: "Refresh Untracked Files" }).waitFor({ state: "visible" });
    await view.getByRole("button", { name: "Toggle Untracked Refresh" }).waitFor({ state: "visible" });
});

scenario("tracked refreshes preserve untracked files while a separate refresh discovers new ones", async () => {
    const view = scmView(page);

    await resourceRow(view, "root.txt").waitFor({ state: "visible" });
    await write("decoupled/new.txt", "new\n");
    await runCommand(page, "Git: Refresh");

    await resourceRow(view, "root.txt").waitFor({ state: "visible" });
    assert.strictEqual(await resourceRow(view, "new.txt").count(), 0);

    const fullBeforeSeparateRefresh = await latestInvocation("--untracked-files=normal");
    await invokeGroupAction(view, "Untracked", "Refresh Untracked Files");
    await resourceRow(view, "new.txt").waitFor({ state: "visible" });
    assert.strictEqual(await latestInvocation("--untracked-files=normal"), fullBeforeSeparateRefresh);
});

scenario("linking untracked refresh performs a full refresh", async () => {
    const view = scmView(page);

    await write("decoupled/linked.txt", "linked\n");
    await runCommand(page, "Git: Refresh");
    assert.strictEqual(await resourceRow(view, "linked.txt").count(), 0);

    await invokeGroupAction(view, "Untracked", "Toggle Untracked Refresh");
    await resourceRow(view, "linked.txt").waitFor({ state: "visible" });
    await view.locator(".resource-group .name").filter({ hasText: /^Untracked$/u })
        .waitFor({ state: "visible" });
});
