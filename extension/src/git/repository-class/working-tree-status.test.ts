import type { StatusOptions } from "monolithic-git-interop/api/status/mod";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import {
    readWorkingTreeStatus,
    type StatusConfig,
    statusOptions,
    type WorkingTreeStatusDeps,
} from "./working-tree-status.js";

const UNSET: StatusConfig = { "diff.ignoreSubmodules": undefined, "status.showUntrackedFiles": undefined };

/** Records each call in order, answering `status` with `untracked` and `expand` from `expansions`. */
function recordingDeps(
    untracked: string[],
    config: StatusConfig = UNSET,
    expand: (folders: string[]) => Promise<string[]> = folders => Promise.resolve(folders.map(f => `${f}file.txt`)),
) {
    const calls: (["status", StatusOptions] | ["expand", string[]])[] = [];
    let statusSettled = false;
    const deps: WorkingTreeStatusDeps<string> = {
        config: () => Promise.resolve(config),
        expand: async folders => {
            calls.push(["expand", folders]);
            if (!statusSettled) {
                throw new Error("expanded before status settled");
            }
            return expand(folders);
        },
        status: async opts => {
            calls.push(["status", opts]);
            await Promise.resolve();
            statusSettled = true;
            return { head: "HEAD", status: [], untracked };
        },
    };
    return { calls, deps };
}

test("Uses the mode git's untracked cache serves: all only when configured, normal otherwise", () => {
    const cases: [value: string | undefined, untracked: "normal" | "all"][] = [
        [undefined, "normal"],
        ["normal", "normal"],
        ["no", "normal"],
        ["all", "all"],
    ];
    for (const [value, untracked] of cases) {
        assert.strictEqual(
            statusOptions({ ...UNSET, "status.showUntrackedFiles": value }, false).untracked,
            untracked,
            value,
        );
    }
});

test("Hides untracked content in submodules unless the user's diff.ignoreSubmodules already hides more", () => {
    for (
        const [value, hide] of [
            [undefined, true],
            ["none", true],
            ["untracked", false],
            ["dirty", false],
            ["all", false],
        ] as const
    ) {
        assert.strictEqual(
            statusOptions({ ...UNSET, "diff.ignoreSubmodules": value }, false).hideUntrackedInSubmodules,
            hide,
            value,
        );
    }
});

test("Passes the ignore submodules setting through", () => {
    assert.ok(statusOptions(UNSET, true).ignoreSubmodules);
    assert.strictEqual(statusOptions(UNSET, false).ignoreSubmodules, false);
});

test("Can read tracked status without discovering untracked files", async () => {
    const { calls, deps } = recordingDeps(["root.txt"]);

    const result = await readWorkingTreeStatus(deps, false, false);

    assert.strictEqual(result.head, "HEAD");
    assert.strictEqual(result.untracked, undefined);
    assert.deepStrictEqual(calls, [[
        "status",
        { hideUntrackedInSubmodules: true, ignoreSubmodules: false, untracked: "no" },
    ]]);
});

test("Runs one status, then lists only the collapsed folders' files, once status has settled", async () => {
    const { calls, deps } = recordingDeps(["root.txt", "new/", "partial/beside.txt", ":colon/"]);

    const result = await readWorkingTreeStatus(deps, false);

    assert.strictEqual(result.head, "HEAD");
    assert.deepStrictEqual(await result.untracked, {
        files: ["root.txt", "partial/beside.txt", "new/file.txt", ":colon/file.txt"],
    });
    assert.deepStrictEqual(calls, [
        ["status", { hideUntrackedInSubmodules: true, ignoreSubmodules: false, untracked: "normal" }],
        ["expand", ["new/", ":colon/"]],
    ]);
});

test("Lists nothing more when no folder is collapsed", async () => {
    const { calls, deps } = recordingDeps(["root.txt"]);

    const result = await readWorkingTreeStatus(deps, false);

    assert.deepStrictEqual(await result.untracked, { files: ["root.txt"] });
    assert.strictEqual(calls.length, 1);
});

test("In all mode, a dir/ entry is a nested repository and is listed as it is", async () => {
    const { calls, deps } = recordingDeps(["new/file.txt", "vendor/lib/"], {
        ...UNSET,
        "status.showUntrackedFiles": "all",
    });

    const result = await readWorkingTreeStatus(deps, false);

    assert.deepStrictEqual(await result.untracked, { files: ["new/file.txt", "vendor/lib/"] });
    assert.deepStrictEqual(calls, [["status", {
        hideUntrackedInSubmodules: true,
        ignoreSubmodules: false,
        untracked: "all",
    }]]);
});

test("A failure to list a folder's files only fails the untracked files", async () => {
    const failure = new Error("timed out");
    const { deps } = recordingDeps(["new/"], UNSET, () => {
        throw failure;
    });

    const result = await readWorkingTreeStatus(deps, false);

    assert.strictEqual(result.head, "HEAD");
    assert.deepStrictEqual(await result.untracked, { reason: failure });
});

test("A failing status fails the whole read", async () => {
    const failure = new Error("timed out");
    const deps: WorkingTreeStatusDeps<string> = {
        config: () => Promise.resolve(UNSET),
        expand: () => assert.fail("nothing to expand"),
        status: () => {
            throw failure;
        },
    };

    await assert.rejects(readWorkingTreeStatus(deps, false), error => error === failure);
});

test("Turns off optional locks when optionalLocks reports false", async () => {
    const { calls, deps } = recordingDeps([]);
    await readWorkingTreeStatus({ ...deps, optionalLocks: () => Promise.resolve(false) }, false);

    assert.deepStrictEqual(calls, [[
        "status",
        { hideUntrackedInSubmodules: true, ignoreSubmodules: false, optionalLocks: false, untracked: "normal" },
    ]]);
});
