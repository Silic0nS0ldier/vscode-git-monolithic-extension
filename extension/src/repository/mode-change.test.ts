import * as assert from "node:assert/strict";
import { test } from "node:test";
import { classifyModeChange, modeChangeBadge } from "./mode-change.js";

test("A file gaining or losing its executable bit is badged +x or -x", () => {
    assert.equal(modeChangeBadge({ modified: "100755", original: "100644" }), "+x");
    assert.equal(modeChangeBadge({ modified: "100644", original: "100755" }), "-x");
});

test("A change of type is badged T", () => {
    assert.equal(modeChangeBadge({ modified: "120000", original: "100644" }), "T");
    assert.equal(modeChangeBadge({ modified: "100755", original: "120000" }), "T");
    assert.equal(modeChangeBadge({ modified: "100644", original: "160000" }), "T");
});

test("An unchanged mode, an added or deleted file, or unknown modes have no badge", () => {
    assert.equal(modeChangeBadge({ modified: "100755", original: "100755" }), undefined);
    assert.equal(modeChangeBadge({ modified: "100755", original: "000000" }), undefined);
    assert.equal(modeChangeBadge({ modified: "000000", original: "100644" }), undefined);
    assert.equal(modeChangeBadge(undefined), undefined);
});

test("A change between non-executable modes is not a change of type", () => {
    assert.deepEqual(classifyModeChange({ modified: "100644", original: "100664" }), { kind: "other" });
    assert.equal(modeChangeBadge({ modified: "100644", original: "100664" }), undefined);
    assert.equal(modeChangeBadge({ modified: "100755", original: "100664" }), "+x");
});

test("A change of type names both types", () => {
    assert.deepEqual(classifyModeChange({ modified: "120000", original: "100755" }), {
        kind: "type",
        modified: "symlink",
        original: "executable",
    });
});
