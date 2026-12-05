import intoStream from "into-stream";
import * as assert from "node:assert/strict";
import { test } from "node:test";
import type { GitContext } from "../cli/context.js";
import { isOk, ok, unwrap } from "../func-result.js";
import { commit, show } from "./show.js";

test("Basic case", async () => {
    const res = await show(
        {
            cli: (context) => {
                if (context.stdout) {
                    intoStream("content").pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            path: "PATH",
            version: "VERSION",
        },
        "/cwd",
        "relative",
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res).toString("utf-8"), "content");
    }
});

test("Reads a single commit", async () => {
    const calls: string[][] = [];
    const git: GitContext = {
        cli: (context, args) => {
            calls.push(args);
            if (context.stdout) {
                intoStream(
                    "4b825dc642cb6eb9a060e54bf8d69288fbee4904\nAlice\nalice@example.com\n1\n2\n\nSubject\n\0",
                ).pipe(context.stdout);
            }
            return Promise.resolve(ok(void 0));
        },
        path: "PATH",
        version: "VERSION",
    };

    const res = await commit(git, "/cwd", "HEAD");
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res)?.message, "Subject");
    }

    assert.deepStrictEqual(calls, [[
        "-c",
        "i18n.logOutputEncoding=UTF-8",
        "show",
        "-s",
        "--format=%H%n%aN%n%aE%n%at%n%ct%n%P%n%B",
        "-z",
        "HEAD",
    ]]);
});

test("Resolves to nothing when the output does not parse", async () => {
    const res = await commit(
        {
            cli: (context) => {
                if (context.stdout) {
                    intoStream("").pipe(context.stdout);
                }
                return Promise.resolve(ok(void 0));
            },
            path: "PATH",
            version: "VERSION",
        },
        "/cwd",
        "HEAD",
    );
    assert.ok(isOk(res));
    if (isOk(res)) {
        assert.strictEqual(unwrap(res), undefined);
    }
});
