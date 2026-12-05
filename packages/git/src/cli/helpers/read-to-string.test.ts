import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createError, ERROR_BUFFER_OVERFLOW, ERROR_GENERIC } from "../../errors.js";
import { err, isErr, isOk, ok, unwrap } from "../../func-result.js";
import { readToString } from "./read-to-string.js";

test("Basic case", async () => {
    const res = await readToString({
        cli: (context) => {
            if (context.stdout) {
                intoStream("foobar").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        cwd: "/",
    }, []);
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "foobar");
    }
});

test("Reads output up to the limit", async () => {
    const output = "a".repeat(1024 * 1024 - 1);
    const res = await readToString({
        cli: (context) => {
            if (context.stdout) {
                intoStream(output).pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        cwd: "/",
    }, []);
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res).length, output.length);
    }
});

test("Buffer overflow", async () => {
    const res = await readToString({
        cli: (context) => {
            if (context.stdout) {
                intoStream("a".repeat(1024 * 1024 + 1)).pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        cwd: "/",
    }, []);
    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_BUFFER_OVERFLOW);
    }
});

test("Generic error", async () => {
    const res = await readToString({
        cli: (context) => {
            if (context.stdout) {
                intoStream("foobar").pipe(context.stdout);
            }
            return Promise.resolve(err(createError(ERROR_GENERIC)));
        },
        cwd: "/",
    }, []);
    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_GENERIC);
    }
});
