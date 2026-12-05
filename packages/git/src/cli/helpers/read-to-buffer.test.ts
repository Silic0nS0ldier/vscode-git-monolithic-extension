import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createNonZeroExitError, ERROR_BUFFER_OVERFLOW, ERROR_NON_ZERO_EXIT } from "../../errors.js";
import { err, isErr, isOk, ok, unwrap } from "../../func-result.js";
import { readToBuffer } from "./read-to-buffer.js";

test("Reads output into a buffer", async () => {
    const res = await readToBuffer(
        {
            cli: (context) => {
                if (context.stdout) {
                    intoStream("content").pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            cwd: "/",
        },
        [],
        1024,
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res).toString("utf-8"), "content");
    }
});

test("Reports a buffer overflow", async () => {
    const res = await readToBuffer(
        {
            cli: (context) => {
                if (context.stdout) {
                    intoStream("a".repeat(1025)).pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            cwd: "/",
        },
        [],
        1024,
    );
    assert.ok(isErr(res));
    if (isErr(res)) {
        assert.strictEqual(unwrap(res).type, ERROR_BUFFER_OVERFLOW);
    }
});

test("Preserves the CLI's own error type rather than wrapping it as generic", async () => {
    const details = {
        args: [],
        cwd: "/",
        executablePath: "git",
        exitCode: 1,
        signal: null,
        stderr: "",
        stdout: "",
    };

    const res = await readToBuffer(
        {
            cli: (context) => {
                context.stdout?.end();
                return Promise.resolve(err(createNonZeroExitError(details)));
            },
            cwd: "/",
        },
        [],
        1024,
    );

    assert.ok(isErr(res));
    if (isErr(res)) {
        const error = unwrap(res);
        assert.strictEqual(error.type, ERROR_NON_ZERO_EXIT);
        assert.deepStrictEqual(error.cause, details);
    }
});

test("Only filtered output counts toward the buffer limit", async () => {
    const res = await readToBuffer(
        {
            cli: (context) => {
                if (context.stdout) {
                    intoStream(["a".repeat(1024), "a".repeat(1024), "kept"]).pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            cwd: "/",
            filter: chunk => chunk.toString() === "kept" ? chunk : undefined,
        },
        [],
        1024,
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res).toString("utf-8"), "kept");
    }
});
