import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import type { GitContext } from "../../cli/context.js";
import { unwrapOk } from "../../errors.js";
import { ok } from "../../func-result.js";
import { emptyTree } from "./empty-tree.js";

test("Computes the repository-format empty tree", async () => {
    const hash = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const git: GitContext = {
        path: "",
        version: "",
        cli: async (context, args) => {
            assert.strictEqual(context.stdin && await text(context.stdin), "");
            assert.deepStrictEqual(args, ["hash-object", "-t", "tree", "--stdin"]);
            intoStream(hash + "\n").pipe(context.stdout!);
            return ok(undefined);
        },
    };
    assert.strictEqual(unwrapOk(await emptyTree(git, "/repo")), hash);
});
