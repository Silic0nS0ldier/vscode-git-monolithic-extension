import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { isOk, ok, unwrap } from "../../func-result.js";
import { hasExecutableBit } from "./has-executable-bit.js";

test("Non-executable file", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100644 blob db4eff851028003f9df7747b2ad58622b307bb6a    MODULE.bazel").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };
    const res = await hasExecutableBit(
        gitContext,
        "/fake",
        "foo",
        "HEAD",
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
                intoStream("100755 blob db4eff851028003f9df7747b2ad58622b307bb6a    MODULE.bazel").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };
    const res = await hasExecutableBit(
        gitContext,
        "/fake",
        "foo",
        "HEAD",
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), true);
    }
});
