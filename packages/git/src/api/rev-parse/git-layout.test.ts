import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { createError, ERROR_GENERIC, unwrapOk } from "../../errors.js";
import { err, isErr, ok } from "../../func-result.js";
import { gitLayout } from "./git-layout.js";

test("Requests absolute common and object directories without trimming directory spaces", async () => {
    const signal = new AbortController().signal;
    const calls: string[][] = [];
    const git: GitContext = {
        path: "",
        version: "",
        cli: (context, args) => {
            calls.push(args);
            assert.strictEqual(context.cwd, "/repo");
            assert.ok(!context.signal?.aborted);
            intoStream(args.includes("--git-common-dir") ? "/repo/.git  \n" : "/objects  \n").pipe(context.stdout!);
            return Promise.resolve(ok(undefined));
        },
    };
    assert.deepStrictEqual(unwrapOk(await gitLayout(git, "/repo", signal)), {
        commonDir: "/repo/.git  ",
        objectsDir: "/objects  ",
    });
    assert.deepStrictEqual(calls, [
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    ]);
});

test("Preserves Git failures", async () => {
    const git: GitContext = {
        path: "",
        version: "",
        cli: context => {
            intoStream("").pipe(context.stdout!);
            return Promise.resolve(err(createError(ERROR_GENERIC, "failed")));
        },
    };
    assert.ok(isErr(await gitLayout(git, "/repo")));
});

test("Preserves a newline at the end of a Git directory name", async () => {
    const git: GitContext = {
        path: "",
        version: "",
        cli: (context, args) => {
            intoStream(args.includes("--git-common-dir") ? "/repo/.git\n\n" : "/objects\n\n").pipe(context.stdout!);
            return Promise.resolve(ok(undefined));
        },
    };
    assert.deepStrictEqual(unwrapOk(await gitLayout(git, "/repo")), {
        commonDir: "/repo/.git\n",
        objectsDir: "/objects\n",
    });
});

test("Rejects missing or relative common and object directories", async () => {
    for (const [common, objects] of [["", "/objects"], [".git\n", "/objects"], ["/repo/.git", "objects"]]) {
        const git: GitContext = {
            path: "",
            version: "",
            cli: (context, args) => {
                intoStream(args.includes("--git-common-dir") ? common! : objects!).pipe(context.stdout!);
                return Promise.resolve(ok(undefined));
            },
        };
        assert.ok(isErr(await gitLayout(git, "/repo")));
    }
});
