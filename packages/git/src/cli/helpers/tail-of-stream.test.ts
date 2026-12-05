import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import { tailOf } from "./tail-of-stream.js";

test("Basic case", async () => {
    const source = intoStream(["foobar", "barfoo"]);
    const tail = tailOf(source, 6);
    await tail.ended;
    assert.strictEqual(tail.text(), "barfoo");
});
