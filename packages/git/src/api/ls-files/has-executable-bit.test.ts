import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { isOk, ok, unwrap } from "../../func-result.js";
import { hasExecutableBitInIndex } from "./has-executable-bit.js";

test("Non-executable file", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100644 db4eff851028003f9df7747b2ad58622b307bb6a 0    MODULE.bazel").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };
    const res = await hasExecutableBitInIndex(
        gitContext,
        "/fake",
        "foo",
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), false);
    }
});

test("Executable file", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100755 db4eff851028003f9df7747b2ad58622b307bb6a 0    MODULE.bazel").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };
    const res = await hasExecutableBitInIndex(
        gitContext,
        "/fake",
        "foo",
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), true);
    }
});
