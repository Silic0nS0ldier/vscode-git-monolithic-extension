import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { ERROR_GENERIC } from "../../errors.js";
import { isErr, isOk, ok, unwrap } from "../../func-result.js";
import { list } from "./list.js";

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

test("Parses every entry, newest first", async () => {
    const { git } = createContext(
        "stash@{0}: On main: Second stash\nstash@{1}: On main: First stash\n",
    );

    const res = await list(git, "/fake");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res), [
            { description: " On main: Second stash", index: 0 },
            { description: " On main: First stash", index: 1 },
        ]);
    }
});

test("Yields nothing when the stash is empty", async () => {
    const { git } = createContext("");

    const res = await list(git, "/fake");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res), []);
    }
});

test("Reports an index too large to fit a u32", async () => {
    const { git } = createContext("stash@{99999999999}: On main: Overflowed\n");

    const res = await list(git, "/fake");
    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_GENERIC);
    }
});

test("Invokes stash list", async () => {
    const { calls, git } = createContext("");

    await list(git, "/fake");

    assert.deepStrictEqual(calls, [["stash", "list"]]);
});
