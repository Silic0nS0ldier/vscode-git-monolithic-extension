import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { suite, test } from "node:test";
import { isOk, ok, unwrap } from "../../func-result.js";
import { trySemverCheck, version } from "./mod.js";

test("Basic case", async () => {
    const res = await version({
        cli: (context) => {
            if (context.stdout) {
                intoStream("git version foobar").pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "",
        version: "PENDING",
    });
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), "foobar");
    }
});

suite("checks semantic versions", () => {
    const cases: [version: string, range: string, expect: boolean][] = [
        ["2.11.0", "2.11.0", true],
        ["2.10.5", "2.11.0", false],
        ["2.25.1", ">=2.25", true],
        ["2.34.1.vfs.0.0", "2.11.0", true],
        ["2.45.1.windows.1", "2.11.0", true],
        ["2.39.3 (Apple Git-146)", "2.11.0", true],
        ["2.55.0.0.vendor-git.commithash", "2.11.0", true],
        ["2.55.0.0.vendor-git.commithash", "2.56.0", false],
    ];

    for (const [gitVersion, range, expected] of cases) {
        test(`Version check of "${gitVersion}" against "${range}" is ${expected}`, () => {
            assert.strictEqual(trySemverCheck(gitVersion, range), expected);
        });
    }
});
