import test from "ava";
import { currentSpan, span } from "./span.js";

test("span restores its parent when disposed", t => {
    using _outer = span({ name: "outer" });
    t.is(currentSpan()?.name, "outer");
    {
        using _inner = span({ name: "inner" });
        t.is(currentSpan()?.name, "inner");
    }

    t.is(currentSpan()?.name, "outer");

    using _sibling = span({ name: "sibling" });
    t.is(currentSpan()?.name, "sibling");
});

test("span scope ends at the using block", t => {
    {
        using _scoped = span({ name: "scoped" });
        t.is(currentSpan()?.name, "scoped");
    }
    t.is(currentSpan(), undefined);

    using _unscoped = span({ name: "unscoped" });
    t.is(currentSpan()?.name, "unscoped");
});

test("asynchronous work created within a span retains that span", async t => {
    const child = (() => {
        using _scoped = span({ name: "scoped sync" });
        t.is(currentSpan()?.name, "scoped sync");
        return Promise.resolve().then(() => {
            t.is(currentSpan()?.name, "scoped sync");
            using _inherited = span({ name: "inherited async" });
            t.is(currentSpan()?.name, "inherited async");
        });
    })();

    t.is(currentSpan()?.name, undefined);
    await child;
    t.is(currentSpan()?.name, undefined);
    using _unscoped = span({ name: "unscoped" });
    t.is(currentSpan()?.name, "unscoped");
});
