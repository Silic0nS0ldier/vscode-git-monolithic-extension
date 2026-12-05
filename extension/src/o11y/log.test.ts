import * as assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { LogOutputChannel } from "vscode";
import { type Callsite, setCallsiteFilter } from "./callsite.js";
import { info, setOutputChannel, unsetOutputChannel, warn } from "./log.js";

const logged: string[] = [];
const channel = {
    info: (msg: string) => logged.push(`info ${msg}`),
    warn: (msg: string) => logged.push(`warn ${msg}`),
} as unknown as LogOutputChannel;

const watch: Callsite = { file: "extension/src/watch/watch.ts", line: 12, column: 5 };
const git: Callsite = { file: "extension/src/git.ts", line: 120, column: 9 };

beforeEach(() => {
    logged.length = 0;
    setOutputChannel(channel);
});

afterEach(() => {
    unsetOutputChannel();
    setCallsiteFilter(undefined);
});

test("logs every call when no filter is set", () => {
    info("a", watch);
    warn("b", git);
    info("c");
    assert.deepStrictEqual(logged, ["info a", "warn b", "info c"]);
});

test("treats a list containing `.*` as no filter, without matching against it", () => {
    // The bundle never produces this file name; it is what `.*` would fail to match.
    const multiline: Callsite = { file: "extension/src/new\nline.ts", line: 1, column: 1 };
    setCallsiteFilter(["nothing", ".*"]);
    info("a", multiline);
    setCallsiteFilter(["(?:.*)"]);
    info("b", multiline);
    assert.deepStrictEqual(logged, ["info a"]);
});

test("logs only calls whose location matches the filter", () => {
    setCallsiteFilter(["extension/src/watch/.*"]);
    info("a", watch);
    warn("b", git);
    assert.deepStrictEqual(logged, ["info a"]);
});

test("logs calls whose location matches any pattern", () => {
    setCallsiteFilter(["extension/src/watch/.*", "extension/src/git\\.ts:120:9"]);
    info("a", watch);
    warn("b", git);
    setCallsiteFilter(["extension/src/watch/.*", "extension/src/git\\.ts:121:.*"]);
    info("c", watch);
    warn("d", git);
    assert.deepStrictEqual(logged, ["info a", "warn b", "info c"]);
});

test("logs no calls with a call site for an empty list", () => {
    setCallsiteFilter([]);
    info("a", watch);
    info("b");
    assert.deepStrictEqual(logged, ["info b"]);
});

test("matches the filter against the whole location", () => {
    setCallsiteFilter(["extension/src/git\\.ts"]);
    info("a", git);
    setCallsiteFilter(["extension/src/git\\.ts:120:9"]);
    info("b", git);
    assert.deepStrictEqual(logged, ["info b"]);
});

test("always logs calls without a call site", () => {
    setCallsiteFilter(["nothing"]);
    info("a");
    assert.deepStrictEqual(logged, ["info a"]);
});

test("applies a changed filter to call sites matched before", () => {
    setCallsiteFilter([".*"]);
    info("a", watch);
    setCallsiteFilter(["extension/src/git\\.ts:.*"]);
    info("b", watch);
    assert.deepStrictEqual(logged, ["info a"]);
});

test("rejects a list with an invalid pattern, keeping the current filter", () => {
    setCallsiteFilter(["extension/src/git\\.ts:.*"]);
    assert.throws(() => setCallsiteFilter(["extension/src/watch/.*", "["]), SyntaxError);
    info("a", watch);
    info("b", git);
    assert.deepStrictEqual(logged, ["info b"]);
});
