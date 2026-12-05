import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { CLIContext, CLIErrors, GitContext } from "../../cli/context.js";
import { createNonZeroExitError } from "../../errors.js";
import { err, isErr, isOk, ok, type Result, unwrap } from "../../func-result.js";
import { deleteRef } from "./delete.js";

type Invocation = { context: CLIContext; args: string[] };

/** `git update-ref -d` prints nothing, so the stub never writes to `context.stdout`. */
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

test("Deletes the given ref", async () => {
    const { calls, git } = createContext();

    const res = await deleteRef(git, "/fake", "HEAD");

    assert.ok(isOk(res));
    assert.deepStrictEqual(calls.map(call => call.args), [["update-ref", "-d", "HEAD"]]);
    assert.deepStrictEqual(calls.map(call => call.context.cwd), ["/fake"]);
});

test("Reports why git refused", async () => {
    const rejection = createNonZeroExitError({
        args: [],
        cwd: "/fake",
        executablePath: "git",
        exitCode: 128,
        signal: null,
        stderr:
            "error: cannot lock ref 'refs/heads/main': Unable to create '.git/refs/heads/main.lock': File exists.\n",
        stdout: "",
    });
    const { git } = createContext(err(rejection));

    const res = await deleteRef(git, "/fake", "refs/heads/main");

    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res), rejection);
    }
});

test("Hands the given environment to git", async () => {
    const { calls, git } = createContext();

    await deleteRef(git, "/fake", "HEAD", { env: { LC_ALL: "en_US.UTF-8" } });

    assert.deepStrictEqual(calls.map(call => call.context.env), [{ LC_ALL: "en_US.UTF-8" }]);
});

test("Is not cut short by the shared invocation timeout", async () => {
    const { calls, git } = createContext();

    await deleteRef(git, "/fake", "HEAD");

    assert.deepStrictEqual(calls.map(call => call.context.timeout), [Number.POSITIVE_INFINITY]);
});
