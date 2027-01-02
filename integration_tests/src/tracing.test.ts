import * as assert from "node:assert";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before } from "node:test";
import type { Page } from "playwright-core";
import { status, userGit } from "./git.js";
import {
    connect,
    createScenario,
    groupCount,
    LOAD_TIMEOUT_MS,
    openScmView,
    openWorkbench,
    pollUntil,
    resourceRow,
    runCommand,
    scmView,
    testTmpDir,
    workspaceDir,
} from "./harness.js";

interface Span {
    readonly traceId: string;
    readonly spanId: string;
    readonly parentSpanId?: string;
    readonly name: string;
    readonly links: readonly { readonly traceId: string; readonly spanId: string }[];
}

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

/** Every span the extension has persisted. Spans are only written once they end. */
async function readSpans(): Promise<Span[]> {
    const logs = join(testTmpDir(), "code-server/user/logs");
    const files = (await readdir(logs, { recursive: true })).filter(file => /otel\/traces-[^/]+\.jsonl$/u.test(file));
    const contents = await Promise.all(files.map(file => readFile(join(logs, file), "utf8")));
    return contents
        // The last line can still be in the middle of being written.
        .flatMap(content => content.split("\n").slice(0, -1))
        .flatMap(line => {
            const data = JSON.parse(line) as {
                readonly resourceSpans: { readonly scopeSpans: { readonly spans: Span[] }[] }[];
            };
            return data.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans));
        });
}

/** The spans done on behalf of `root`: its descendants, and those of any work linked to them. */
function servedBy(root: Span, spans: readonly Span[]): Span[] {
    const served = new Map([[root.spanId, root]]);
    for (let size = 0; size !== served.size;) {
        size = served.size;
        for (const span of spans) {
            const requesters = [span.parentSpanId, ...span.links.map(link => link.spanId)];
            if (requesters.some(id => id !== undefined && served.has(id))) served.set(span.spanId, span);
        }
    }
    return [...served.values()].filter(span => span !== root);
}

/** Waits for a span called `name`, other than those in `before`, on whose behalf every span in `work` was done. */
async function triggerOf(name: string, work: readonly string[], before: readonly Span[] = []): Promise<Span> {
    const known = new Set(before.map(span => span.spanId));
    const find = (spans: readonly Span[]): Span | undefined =>
        spans.find(span => {
            if (span.name !== name || known.has(span.spanId)) return false;
            const served = servedBy(span, spans).map(({ name }) => name);
            return work.every(expected => served.includes(expected));
        });
    const spans = await pollUntil(`'${name}' to lead to ${work.join(", ")}`, readSpans, spans => !!find(spans));
    return find(spans)!;
}

scenario("opening the repository is traced to the extension being enabled", async () => {
    const enable = await triggerOf("extension.enable", ["repository.refresh", "git.command"]);
    assert.equal(enable.parentSpanId, undefined);
});

scenario("a command starts a trace containing the git commands and refresh it leads to", async () => {
    const view = await openScmView(page);
    await groupCount(view, "Tracked").filter({ hasText: /^1$/u }).waitFor({ state: "visible" });

    await runCommand(page, "Git: Stage All Changes");
    await pollUntil("tracked.txt to be staged", status, current => current["tracked.txt"] === "M ");

    const command = await triggerOf("command.stageAll", ["git.command", "repository.update_model_state"]);
    assert.equal(command.parentSpanId, undefined);
});

scenario("a file changed outside the editor starts its own trace, not one of the last command's", async () => {
    // Staging suspended the watchers, so they were recreated in the command's span.
    const before = await readSpans();
    await writeFile(join(workspaceDir(), "created.txt"), "created\n");
    await resourceRow(scmView(page), "created.txt").waitFor({ state: "visible" });

    const change = await triggerOf(
        "watcher.change",
        ["repository.auto_refresh", "repository.refresh", "git.command"],
        before,
    );
    assert.equal(change.parentSpanId, undefined);
    assert.ok(!before.some(span => span.traceId === change.traceId), "the change joined an earlier trace");
});

scenario("a changed setting starts one trace, shared by everything that reacts to it", async () => {
    const before = await readSpans();
    const file = join(workspaceDir(), ".vscode/settings.json");
    const settings = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...settings, "git_monolithic.commandTimeout": 45_000 }));

    const change = await triggerOf("configuration.change", [], before);
    assert.equal(change.parentSpanId, undefined);
    const changes = (await readSpans()).slice(before.length).filter(span => span.name === "configuration.change");
    assert.equal(changes.length, 1);
});

scenario("opening a diff traces the reads of its committed side", async () => {
    await resourceRow(scmView(page), "tracked.txt").click();
    const read = await triggerOf("file_system.read_file", ["git.command"]);
    assert.equal(read.parentSpanId, undefined);
});

scenario("scanning a new submodule is traced to the file changes that revealed it", async () => {
    const before = await readSpans();
    // Adding a submodule clones it, and cloning over the file transport is refused by default.
    await userGit("-c", "protocol.file.allow=always", "submodule", "add", "../tracing-submodule-origin", "sub");
    await triggerOf("watcher.change", ["repository.auto_refresh", "repository.scan"], before);
});

scenario("checking for ignored files, which VSCode asks for, is not traced to anything else", async () => {
    const checks = (await readSpans()).filter(span => span.name === "decorations.check_ignore");
    assert.ok(checks.length > 0);
    assert.deepStrictEqual(checks.filter(span => span.parentSpanId !== undefined || span.links.length > 0), []);
});

scenario("git commands are only ever run on behalf of a trigger", async () => {
    const spans = await readSpans();
    const orphans = spans.filter(span => span.name === "git.command" && span.parentSpanId === undefined);
    assert.deepStrictEqual(orphans, []);
});
