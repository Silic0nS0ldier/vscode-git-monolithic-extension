import * as assert from "node:assert/strict";
import { test } from "node:test";
import { parseIgnoreCheck } from "./parser.js";

test("Basic case", () => {
    assert.deepStrictEqual(
        parseIgnoreCheck(".gitignore\0\0node_modules\0./node_modules\0"),
        ["./node_modules"],
    );
});
