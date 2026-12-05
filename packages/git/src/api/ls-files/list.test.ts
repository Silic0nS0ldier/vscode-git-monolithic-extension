import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { isOk, ok, unwrap } from "../../func-result.js";
import { lsFiles } from "./list.js";

test("Single staged file", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100644 db4eff851028003f9df7747b2ad58622b307bb6a 0\tREADME.md").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };

    const res = await lsFiles(gitContext, "/fake", "README.md");
    assert.ok(isOk(res));
    if (isOk(res)) {
        const [lsFilesEntry, ...extras] = unwrap(res);
        assert.strictEqual(extras.length, 0);
        assert.ok(lsFilesEntry);
        assert.partialDeepStrictEqual(lsFilesEntry, {
            mode: "100644",
            object: "db4eff851028003f9df7747b2ad58622b307bb6a",
            stage: "0",
            file: "README.md",
        });
    }
});

test("Empty output when file not in index", async () => {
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

    const res = await lsFiles(gitContext, "/fake", "nonexistent.txt");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.deepStrictEqual(unwrap(res), []);
    }
});

test("Executable file in index", async () => {
    const gitContext: GitContext = {
        cli: (context) => {
            if (context.stdout) {
                intoStream("100755 abc123def456abc123def456abc123def456abc1234 0\tscript.sh").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "UNSET",
    };

    const res = await lsFiles(gitContext, "/fake", "script.sh");
    assert.ok(isOk(res));
    if (isOk(res)) {
        const [lsFilesEntry, ...extras] = unwrap(res);
        assert.strictEqual(extras.length, 0);
        assert.ok(lsFilesEntry);
        assert.partialDeepStrictEqual(lsFilesEntry, {
            mode: "100755",
            stage: "0",
            file: "script.sh",
        });
    }
});
