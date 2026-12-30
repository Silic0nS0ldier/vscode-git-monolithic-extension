import { createError, createNonZeroExitError, ERROR_GENERIC, ERROR_TIMEOUT } from "monolithic-git-interop/errors";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import { GitErrorCodes } from "../api/git.js";
import { GitError } from "../git/error.js";
import { describeFailure } from "./failure.js";

const enoent = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });

test("describes errors by their most specific type", () => {
    const message = "boom";
    assert.deepEqual(describeFailure(new Error(message)), { type: "Error", message });
    assert.deepEqual(describeFailure(new TypeError(message)), { type: "TypeError", message });
    assert.deepEqual(describeFailure(new DOMException(message, "AbortError")), { type: "AbortError", message });
    assert.deepEqual(describeFailure(enoent), { type: "ENOENT", message: "spawn git ENOENT" });
    assert.deepEqual(describeFailure(new GitError({ message })), { type: "GitError", message });
    assert.deepEqual(
        describeFailure(new GitError({ message, gitErrorCode: GitErrorCodes.AuthenticationFailed })),
        { type: GitErrorCodes.AuthenticationFailed, message },
    );
});

test("describes errors returned by monolithic-git-interop", () => {
    assert.deepEqual(describeFailure(createError(ERROR_TIMEOUT, { stderr: "" })), { type: "ERROR_TIMEOUT" });
    assert.deepEqual(
        describeFailure(createError(ERROR_GENERIC, { error: enoent })),
        { type: "ENOENT", message: "spawn git ENOENT" },
    );
    assert.deepEqual(
        describeFailure(createNonZeroExitError({
            args: ["status"],
            cwd: "/",
            executablePath: "git",
            exitCode: 128,
            signal: null,
            stderr: "fatal: not a git repository",
            stdout: "",
        })),
        { type: "ERROR_NON_ZERO_EXIT", message: "Exit code 128" },
    );
});

test("describes anything else as an unknown error", () => {
    assert.deepEqual(describeFailure("boom"), { type: "_OTHER", message: "boom" });
    assert.deepEqual(describeFailure(undefined), { type: "_OTHER" });
});
