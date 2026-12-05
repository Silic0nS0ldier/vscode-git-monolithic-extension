import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { isOk, ok, unwrap } from "../../func-result.js";
import { staged, unstaged } from "./path.js";

const DIFF = "diff --git a/file.txt b/file.txt\n";

function createContext(stdout: string): { git: GitContext; calls: string[][] } {
    const calls: string[][] = [];

    return {
        calls,
        git: {
            cli: (context, args) => {
                calls.push(args);
                if (context.stdout) {
                    intoStream(stdout).pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            path: "",
            version: "UNSET",
        },
    };
}

test("Asks git for the unstaged changes to the named path via plumbing diff-files", async () => {
    const { calls, git } = createContext(DIFF);

    await unstaged(git, "/fake", "file.txt");

    assert.deepStrictEqual(calls, [["diff-files", "-p", "--", "file.txt"]]);
});

test("Asks git for the staged changes to the named path", async () => {
    const { calls, git } = createContext(DIFF);

    await staged(git, "/fake", "file.txt");

    assert.deepStrictEqual(calls, [["diff", "--cached", "--", "file.txt"]]);
});

test("Uppercases a Windows drive letter before handing the path to git", async () => {
    const { calls, git } = createContext(DIFF);

    await unstaged(git, "/fake", String.raw`c:\repo\file.txt`);

    assert.deepStrictEqual(calls, [["diff-files", "-p", "--", String.raw`C:\repo\file.txt`]]);
});

test("Reports what git printed, verbatim", async () => {
    const { git } = createContext(DIFF);

    const res = await unstaged(git, "/fake", "file.txt");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), DIFF);
    }
});

test("Reports an empty string when the path has no changes", async () => {
    const { git } = createContext("");

    const res = await staged(git, "/fake", "file.txt");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "");
    }
});
