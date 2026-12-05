import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { CLIContext, CLIErrors, GitContext } from "../../cli/context.js";
import { createNonZeroExitError } from "../../errors.js";
import { err, isErr, isOk, ok, type Result, unwrap } from "../../func-result.js";
import { newBranch } from "./new-branch.js";

type Invocation = { context: CLIContext; args: string[] };

/** Runs with `-q`, so the stub never writes to `context.stdout`. */
function createContext(result: Result<void, CLIErrors> = ok(void 0)): { git: GitContext; calls: Invocation[] } {
    const calls: Invocation[] = [];
    const git: GitContext = {
        cli: (context, args) => {
            calls.push({ args, context });
            return Promise.resolve(result);
        },
        path: "",
        version: "UNSET",
    };

    return { calls, git };
}

test("Switches to a new branch at HEAD", async () => {
    const { calls, git } = createContext();

    const res = await newBranch(git, "/fake", "topic");

    assert.ok(isOk(res));
    assert.deepStrictEqual(calls.map(call => call.args), [["checkout", "-q", "-b", "topic"]]);
    assert.deepStrictEqual(calls.map(call => call.context.cwd), ["/fake"]);
});

test("Switches to a new untracked branch at the given start point", async () => {
    const { calls, git } = createContext();

    await newBranch(git, "/fake", "topic", { noTrack: true, startPoint: "origin/feature" });

    assert.deepStrictEqual(calls.map(call => call.args), [[
        "checkout",
        "-q",
        "-b",
        "topic",
        "--no-track",
        "origin/feature",
    ]]);
});

test("Treats an empty start point as none", async () => {
    const { calls, git } = createContext();

    await newBranch(git, "/fake", "topic", { startPoint: "" });

    assert.deepStrictEqual(calls.map(call => call.args), [["checkout", "-q", "-b", "topic"]]);
});

test("Reports why git refused", async () => {
    const error = createNonZeroExitError({
        args: [],
        cwd: "/fake",
        executablePath: "git",
        exitCode: 128,
        signal: null,
        stderr: "fatal: a branch named 'topic' already exists\n",
        stdout: "",
    });
    const { git } = createContext(err(error));

    const res = await newBranch(git, "/fake", "topic");

    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res), error);
    }
});

test("Hands the given environment to git", async () => {
    const { calls, git } = createContext();

    await newBranch(git, "/fake", "topic", { env: { LC_ALL: "en_US.UTF-8" } });

    assert.deepStrictEqual(calls.map(call => call.context.env), [{ LC_ALL: "en_US.UTF-8" }]);
});

test("Is not cut short by the shared invocation timeout", async () => {
    const { calls, git } = createContext();

    await newBranch(git, "/fake", "topic");

    assert.deepStrictEqual(calls.map(call => call.context.timeout), [Number.POSITIVE_INFINITY]);
});
