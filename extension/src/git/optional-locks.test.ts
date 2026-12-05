import * as assert from "node:assert/strict";
import { test } from "node:test";
import { optionalLocksDisabled } from "./optional-locks.js";

test("Reads GIT_OPTIONAL_LOCKS as git reads a boolean", () => {
    for (const value of ["0", "00", "false", "FALSE", "no", "off", ""]) {
        assert.ok(optionalLocksDisabled({ GIT_OPTIONAL_LOCKS: value }), JSON.stringify(value));
    }
    for (const value of ["1", "true", "yes", "on"]) {
        assert.strictEqual(optionalLocksDisabled({ GIT_OPTIONAL_LOCKS: value }), false, value);
    }
});

test("Optional locks are on when GIT_OPTIONAL_LOCKS is unset", () => {
    assert.strictEqual(optionalLocksDisabled({}), false);
});
