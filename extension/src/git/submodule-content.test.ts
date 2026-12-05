import * as assert from "node:assert/strict";
import { test } from "node:test";
import { GitErrorCodes } from "../api/git.js";
import { GitError } from "./error.js";
import { readSubmoduleCommit } from "./submodule-content.js";

test("Submodule content displays the recorded commit", async () => {
    const bytes = await readSubmoduleCommit(() => Promise.resolve({ object: "a".repeat(40) }));
    assert.strictEqual(new TextDecoder().decode(bytes), `Subproject commit ${"a".repeat(40)}\n`);
});

test("A missing submodule path has empty content", async () => {
    const missing = new GitError({ gitErrorCode: GitErrorCodes.UnknownPath });
    assert.deepStrictEqual(
        await readSubmoduleCommit(() => {
            throw missing;
        }),
        new Uint8Array(),
    );
});

test("Submodule content propagates unexpected Git and non-Git failures", async () => {
    for (const failure of [new GitError({ gitErrorCode: GitErrorCodes.NotAGitRepository }), new Error("failed")]) {
        await assert.rejects(
            readSubmoduleCommit(() => {
                throw failure;
            }),
            error => error === failure,
        );
    }
});
