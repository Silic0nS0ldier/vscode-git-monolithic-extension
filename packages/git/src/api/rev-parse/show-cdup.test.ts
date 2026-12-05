import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { isOk, ok, unwrap } from "../../func-result.js";
import { showCdup } from "./show-cdup.js";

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

test("Asks git for the path from the current directory to the top of the work tree", async () => {
    const { calls, git } = createContext("\n");

    await showCdup(git, "/fake");

    assert.deepStrictEqual(calls, [["rev-parse", "--show-cdup"]]);
});

test("Reports the relative path git prints, without its line ending", async () => {
    const { git } = createContext("../../\n");

    const res = await showCdup(git, "/fake");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "../../");
    }
});

test("Reports an empty path at the top of a work tree", async () => {
    const { git } = createContext("\n");

    const res = await showCdup(git, "/fake");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "");
    }
});

test("Reports an empty path where git prints nothing at all", async () => {
    const { git } = createContext("");

    const res = await showCdup(git, "/fake");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "");
    }
});
