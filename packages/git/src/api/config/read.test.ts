import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { createError, createNonZeroExitError, ERROR_GENERIC } from "../../errors.js";
import { err, isErr, isOk, ok, unwrap } from "../../func-result.js";
import { readEffective } from "./read.js";

function contextReturning(value: string): { git: GitContext; calls: string[][] } {
    const calls: string[][] = [];
    return {
        calls,
        git: {
            cli: (context, args) => {
                calls.push(args);
                if (context.stdout) {
                    intoStream(value).pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            path: "",
            version: "UNSET",
        },
    };
}

function nonZeroExit(exitCode: number, stderr = ""): GitContext {
    return {
        // The stream backing `context.stdout` must still be ended, or `readToBuffer`'s
        // reader hangs waiting for it regardless of the CLI result.
        cli: (context) => {
            context.stdout?.end();
            return Promise.resolve(err(createNonZeroExitError({
                args: [],
                cwd: "/fake",
                executablePath: "git",
                exitCode,
                signal: null,
                stderr,
                stdout: "",
            })));
        },
        path: "",
        version: "UNSET",
    };
}

test("Reads the effective value", async () => {
    const { calls, git } = contextReturning("template.txt\n");

    const res = await readEffective(git, "/fake", "commit.template");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "template.txt");
    }

    // No `--local`/`--global` scope flag: git resolves the key using its own precedence.
    assert.deepStrictEqual(calls, [["config", "--get", "commit.template"]]);
});

test("Resolves to undefined when the key is not set", async () => {
    const res = await readEffective(nonZeroExit(1), "/fake", "commit.template");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), undefined);
    }
});

test("Propagates a real failure", async () => {
    const res = await readEffective(nonZeroExit(129), "/fake", "commit.template");
    assert.ok(isErr(res));
});

test("Rejects a key with no section, despite the exit code matching 'unset'", async () => {
    const git = nonZeroExit(1, "error: key does not contain a section: notasectionkey\n");

    const res = await readEffective(git, "/fake", "notasectionkey");
    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_GENERIC);
    }
});

test("Propagates errors unrelated to exit code", async () => {
    const git: GitContext = {
        cli: (context) => {
            context.stdout?.end();
            return Promise.resolve(err(createError(ERROR_GENERIC, "boom")));
        },
        path: "",
        version: "UNSET",
    };

    const res = await readEffective(git, "/fake", "commit.template");
    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_GENERIC);
    }
});
