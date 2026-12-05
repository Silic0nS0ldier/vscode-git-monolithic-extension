import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { isOk, ok, unwrap } from "../../func-result.js";
import { lsTree } from "./list.js";

test("Single file entry", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100644 blob db4eff851028003f9df7747b2ad58622b307bb6a      42    README.md").pipe(
                    context.stdout,
                );
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };

    const res = await lsTree(gitContext, "/fake", "HEAD", "README.md");
    assert.ok(isOk(res));
    if (isOk(res)) {
        const [lsTreeEntry, ...extras] = unwrap(res);
        assert.strictEqual(extras.length, 0);
        assert.ok(lsTreeEntry);
        assert.partialDeepStrictEqual(lsTreeEntry, {
            mode: "100644",
            type: "blob",
            object: "db4eff851028003f9df7747b2ad58622b307bb6a",
            size: "42",
            file: "README.md",
        });
    }
});

test("Empty output when path not in tree", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };

    const res = await lsTree(gitContext, "/fake", "HEAD", "nonexistent.txt");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res), []);
    }
});

test("Executable file entry", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100755 blob abc123def456abc123def456abc123def456abc1234       0    script.sh").pipe(
                    context.stdout,
                );
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };

    const res = await lsTree(gitContext, "/fake", "HEAD", "script.sh");
    assert.ok(isOk(res));
    if (isOk(res)) {
        const entries = unwrap(res);
        assert.deepStrictEqual(entries.map(entry => entry.mode), ["100755"]);
        assert.deepStrictEqual(entries.map(entry => entry.file), ["script.sh"]);
    }
});
