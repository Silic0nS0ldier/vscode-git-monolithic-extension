import * as assert from "node:assert/strict";
import { test } from "node:test";
import { type Callsite, unknownCallsite } from "./callsite.js";
import { currentSpan, span } from "./span.js";

test("span restores its parent when disposed", () => {
    using _outer = span({ name: "outer" });
    assert.strictEqual(currentSpan()?.name, "outer");
    {
        using _inner = span({ name: "inner" });
        assert.strictEqual(currentSpan()?.name, "inner");
    }

    assert.strictEqual(currentSpan()?.name, "outer");

    using _sibling = span({ name: "sibling" });
    assert.strictEqual(currentSpan()?.name, "sibling");
});

test("span scope ends at the using block", () => {
    {
        using _scoped = span({ name: "scoped" });
        assert.strictEqual(currentSpan()?.name, "scoped");
    }
    assert.strictEqual(currentSpan(), undefined);

    using _unscoped = span({ name: "unscoped" });
    assert.strictEqual(currentSpan()?.name, "unscoped");
});

test("asynchronous work created within a span retains that span", async () => {
    const child = (() => {
        using _scoped = span({ name: "scoped sync" });
        assert.strictEqual(currentSpan()?.name, "scoped sync");
        return Promise.resolve().then(() => {
            assert.strictEqual(currentSpan()?.name, "scoped sync");
            using _inherited = span({ name: "inherited async" });
            assert.strictEqual(currentSpan()?.name, "inherited async");
        });
    })();

    assert.strictEqual(currentSpan()?.name, undefined);
    await child;
    assert.strictEqual(currentSpan()?.name, undefined);
    using _unscoped = span({ name: "unscoped" });
    assert.strictEqual(currentSpan()?.name, "unscoped");
});

test("span stores its callsite", () => {
    const callsite: Callsite = {
        file: "extension/src/example.ts",
        line: 12,
        column: 5,
    };
    using _scoped = span({ name: "scoped" }, callsite);
    assert.strictEqual(currentSpan()?.callsite, callsite);
});

test("span uses a fallback callsite without an injected location", () => {
    using _scoped = span({ name: "scoped" });
    assert.strictEqual(currentSpan()?.callsite, unknownCallsite);
});
