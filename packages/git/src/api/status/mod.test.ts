import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { ERROR_GENERIC } from "../../errors.js";
import { isErr, isOk, ok, unwrap } from "../../func-result.js";
import { status, supportsStatus } from "./mod.js";

const MODES =
    "N... 100644 100644 100644 78981922613b2afb6025042ff6bd878ac1994e85 9ddeb5c4846e8d831655fbafc24f9fe331753a77";

/** Feeds `chunks` to stdout as separate writes, so records can straddle them. */
function contextStreaming(
    chunks: string[],
    version = "2.53.0",
): { calls: string[][]; envs: (Record<string, string | undefined> | undefined)[]; git: GitContext } {
    const calls: string[][] = [];
    const envs: (Record<string, string | undefined> | undefined)[] = [];
    return {
        calls,
        envs,
        git: {
            cli: (context, args) => {
                calls.push(args);
                envs.push(context.env);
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

test("Lists untracked entries alongside tracked changes, keeping a collapsed folder's trailing slash", async () => {
    const { calls, git } = contextStreaming([
        ["# branch.head main", `1 .M ${MODES} tracked.txt`, "? new/", "? root.txt", "? :(icase)odd name/"]
            .join("\0") + "\0",
    ]);

    const res = await status(git, "/cwd", { untracked: "normal" });

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).files, [{
            modes: { head: "100644", index: "100644", worktree: "100644" },
            path: "tracked.txt",
            rename: undefined,
            x: " ",
            y: "M",
        }]);
        assert.deepStrictEqual(unwrap(res).untracked, ["new/", "root.txt", ":(icase)odd name/"]);
    }
    assert.deepStrictEqual(calls, [["status", "-z", "--porcelain=v2", "--branch", "--untracked-files=normal"]]);
});

test("Keeps each side's mode, so a change to the mode alone can be told apart", async () => {
    const hashes = "78981922613b2afb6025042ff6bd878ac1994e85 78981922613b2afb6025042ff6bd878ac1994e85";
    const { git } = contextStreaming([
        [
            `1 MM N... 100644 100755 120000 ${hashes} chmod then symlink.sh`,
            `1 A. N... 000000 100644 100644 ${hashes} added.txt`,
            `2 R. N... 100755 100755 100755 ${hashes} R100 new.sh`,
            "old.sh",
        ].join("\0") + "\0",
    ]);

    const res = await status(git, "/cwd", { untracked: "no" });

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).files.map(file => file.modes), [
            { head: "100644", index: "100755", worktree: "120000" },
            { head: "000000", index: "100644", worktree: "100644" },
            { head: "100755", index: "100755", worktree: "100755" },
        ]);
    }
});

test("Rejects a mode git would never print", async () => {
    const { git } = contextStreaming([
        `1 .M N... 100644 100644 10064 ${MODES.split(" ").slice(4).join(" ")} short.txt\0`,
    ]);

    const res = await status(git, "/cwd", { untracked: "no" });

    assert.ok(isErr(res));
});

test("Joins an untracked entry split across chunks", async () => {
    const output = "# branch.head main\0? first.txt\0? second/\0";
    const split = output.indexOf("second") + 2;
    const { git } = contextStreaming([output.slice(0, split), output.slice(split)]);

    const res = await status(git, "/cwd", { untracked: "all" });

    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res).untracked, ["first.txt", "second/"]);
    }
});

test("Rejects untracked entries when none were asked for", async () => {
    const { git } = contextStreaming(["# branch.head main\0? surprise.txt\0"]);

    const res = await status(git, "/cwd", { untracked: "no" });

    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_GENERIC);
    }
});

test("Rejects ignored entries, which are never asked for", async () => {
    const { git } = contextStreaming(["# branch.head main\0! ignored.log\0"]);

    const res = await status(git, "/cwd", { untracked: "normal" });

    assert.ok(isErr(res));
});

test("Asks for the given untracked mode", async () => {
    for (const untracked of ["no", "normal", "all"] as const) {
        const { calls, git } = contextStreaming([""]);

        await status(git, "/cwd", { untracked });

        assert.deepStrictEqual(calls, [[
            "status",
            "-z",
            "--porcelain=v2",
            "--branch",
            `--untracked-files=${untracked}`,
        ]]);
    }
});

test("Hides untracked content in submodules by defaulting diff.ignoreSubmodules", async () => {
    const { calls, git } = contextStreaming([""]);

    await status(git, "/cwd", { hideUntrackedInSubmodules: true, untracked: "normal" });

    assert.deepStrictEqual(calls, [[
        "-c",
        "diff.ignoreSubmodules=untracked",
        "status",
        "-z",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=normal",
    ]]);
});

test("Ignoring submodules entirely leaves no default to set", async () => {
    const { calls, git } = contextStreaming([""]);

    await status(git, "/cwd", { hideUntrackedInSubmodules: true, ignoreSubmodules: true, untracked: "normal" });

    assert.deepStrictEqual(calls, [[
        "status",
        "-z",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=normal",
        "--ignore-submodules",
    ]]);
});

test("Needs git 2.11 or later", () => {
    assert.ok(!supportsStatus(contextStreaming([], "2.10.5").git));
    assert.ok(supportsStatus(contextStreaming([], "2.11.0").git));
});

test("Disables optional locks via GIT_OPTIONAL_LOCKS=0 only when optionalLocks is false", async () => {
    const disabled = contextStreaming([""]);
    await status(disabled.git, "/cwd", { optionalLocks: false, untracked: "normal" });
    assert.deepStrictEqual(disabled.envs, [{ GIT_OPTIONAL_LOCKS: "0" }]);

    for (const optionalLocks of [undefined, true] as const) {
        const enabled = contextStreaming([""]);
        await status(enabled.git, "/cwd", { optionalLocks, untracked: "normal" });
        assert.deepStrictEqual(enabled.envs, [undefined]);
    }
});
