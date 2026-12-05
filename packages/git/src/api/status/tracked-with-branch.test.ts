import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { ERROR_GENERIC } from "../../errors.js";
import { isErr, isOk, ok, unwrap } from "../../func-result.js";
import { supportsTrackedWithBranch, trackedWithBranch } from "./tracked-with-branch.js";

const OID = "fd81b734cb24103bc31d1b1577587485ccce60cb";
const MODES =
    "N... 100644 100644 100644 78981922613b2afb6025042ff6bd878ac1994e85 9ddeb5c4846e8d831655fbafc24f9fe331753a77";
const FILE_MODES = { head: "100644", index: "100644", worktree: "100644" };

/** Feeds `chunks` to stdout as separate writes, so records can straddle them. */
function contextStreaming(chunks: string[], version = "2.53.0"): { git: GitContext; calls: string[][] } {
    const calls: string[][] = [];
    return {
        calls,
        git: {
            cli: (context, args) => {
                calls.push(args);
                if (context.stdout) {
                    intoStream(chunks).pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            path: "PATH",
            version,
        },
    };
}

test("Reads HEAD, its upstream and every kind of change from one status", async () => {
    const { calls, git } = contextStreaming([
        [
            `# branch.oid ${OID}`,
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +2 -3",
            `1 M. ${MODES} staged.txt`,
            `1 .M ${MODES} with space.txt`,
            `2 R. ${MODES} R100 new name.txt`,
            "old name.txt",
            `u UU N... 100644 100644 100644 100644 ${OID} ${OID} ${OID} conflicted.txt`,
        ].join("\0") + "\0",
    ]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res), {
            files: [
                { modes: FILE_MODES, path: "staged.txt", rename: undefined, x: "M", y: " " },
                { modes: FILE_MODES, path: "with space.txt", rename: undefined, x: " ", y: "M" },
                { modes: FILE_MODES, path: "old name.txt", rename: "new name.txt", x: "R", y: " " },
                { modes: undefined, path: "conflicted.txt", rename: undefined, x: "U", y: "U" },
            ],
            head: {
                ahead: 2,
                behind: 3,
                commit: OID,
                name: "main",
                upstream: { name: "main", remote: "origin" },
            },
        });
    }
    assert.deepStrictEqual(calls, [["status", "-z", "--porcelain=v2", "--branch", "--untracked-files=no"]]);
});

test("Joins records split across chunks, including a rename's two paths", async () => {
    const output = [
        `# branch.oid ${OID}`,
        "# branch.head main",
        `2 R. ${MODES} R100 new.txt`,
        "old.txt",
        `1 M. ${MODES} after.txt`,
    ].join("\0") + "\0";
    const renameSplit = output.indexOf("old.txt") - 1;
    const { git } = contextStreaming([
        output.slice(0, 20),
        output.slice(20, renameSplit),
        output.slice(renameSplit, renameSplit + 3),
        output.slice(renameSplit + 3),
    ]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).files, [
            { modes: FILE_MODES, path: "old.txt", rename: "new.txt", x: "R", y: " " },
            { modes: FILE_MODES, path: "after.txt", rename: undefined, x: "M", y: " " },
        ]);
        assert.strictEqual(unwrap(res).head.name, "main");
    }
});

test("A detached HEAD has a commit but no name", async () => {
    const { git } = contextStreaming([`# branch.oid ${OID}\0# branch.head (detached)\0`]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).head, {
            ahead: undefined,
            behind: undefined,
            commit: OID,
            name: undefined,
            upstream: undefined,
        });
    }
});

test("A branch without commits has a name but no commit", async () => {
    const { git } = contextStreaming(["# branch.oid (initial)\0# branch.head fresh\0"]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).head, {
            ahead: undefined,
            behind: undefined,
            commit: undefined,
            name: "fresh",
            upstream: undefined,
        });
    }
});

test("A gone upstream keeps its name but reports no distance", async () => {
    const { git } = contextStreaming([`# branch.oid ${OID}\0# branch.head main\0# branch.upstream origin/gone\0`]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).head.upstream, { name: "gone", remote: "origin" });
        assert.strictEqual(unwrap(res).head.ahead, undefined);
    }
});

test("Leaves out nested repositories, as tracked does", async () => {
    const { git } = contextStreaming([`# branch.head main\0` + `1 .M ${MODES} nested/\0`]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).files, []);
    }
});

test("Rejects a distance git would never print", async () => {
    const { git } = contextStreaming(["# branch.head main\0# branch.ab +1 -x\0"]);

    const res = await trackedWithBranch(git, "/cwd");

    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_GENERIC);
    }
});

test("Passes --ignore-submodules through", async () => {
    const { calls, git } = contextStreaming([""]);

    await trackedWithBranch(git, "/cwd", { ignoreSubmodules: true });

    assert.deepStrictEqual(calls, [[
        "status",
        "-z",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=no",
        "--ignore-submodules",
    ]]);
});

test("Needs git 2.11 or later", () => {
    assert.ok(!supportsTrackedWithBranch(contextStreaming([], "2.10.5").git));
    assert.ok(supportsTrackedWithBranch(contextStreaming([], "2.11.0").git));
});

test("Forwards optionalLocks: false as GIT_OPTIONAL_LOCKS=0", async () => {
    let seenEnv: Record<string, string | undefined> | undefined;
    const git: GitContext = {
        cli: (context) => {
            seenEnv = context.env;
            context.stdout?.end();
            return Promise.resolve(ok(void 0));
        },
        path: "PATH",
        version: "2.53.0",
    };

    await trackedWithBranch(git, "/cwd", { optionalLocks: false });
    assert.deepStrictEqual(seenEnv, { GIT_OPTIONAL_LOCKS: "0" });
});
