import * as assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { grep } from "./grep.js";

async function withTempFile(
    contents: string,
    body: (path: string) => Promise<void>,
): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), "grep-test-"));
    const file = join(dir, "input.txt");
    await writeFile(file, contents);
    try {
        await body(file);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test("returns true when the pattern matches a line", async () => {
    await withTempFile("alpha\nbeta\ngamma\n", async file => {
        assert.ok(await grep(file, /beta/));
    });
});

test("returns false when the pattern matches nothing", async () => {
    await withTempFile("alpha\nbeta\ngamma\n", async file => {
        assert.strictEqual(await grep(file, /delta/), false);
    });
});

test("returns false for an empty file", async () => {
    await withTempFile("", async file => {
        assert.strictEqual(await grep(file, /./), false);
    });
});

test("matches the first line", async () => {
    await withTempFile("first\nsecond\nthird\n", async file => {
        assert.ok(await grep(file, /^first$/));
    });
});

test("matches the last line", async () => {
    await withTempFile("first\nsecond\nthird\n", async file => {
        assert.ok(await grep(file, /^third$/));
    });
});

test("matches a line with no trailing newline", async () => {
    await withTempFile("only-line", async file => {
        assert.ok(await grep(file, /only-line/));
    });
});

test("strips CRLF line endings so anchors match", async () => {
    // If the reader kept the trailing \r, /^middle$/ would fail. crlfDelay:
    // Infinity in createInterface is what makes this work.
    await withTempFile("first\r\nmiddle\r\nlast\r\n", async file => {
        assert.ok(await grep(file, /^middle$/));
    });
});

test("tests the pattern per-line, not against the whole file", async () => {
    // "alpha" and "gamma" live on different lines; a pattern requiring them on
    // the same line must not match.
    await withTempFile("alpha\ngamma\n", async file => {
        assert.strictEqual(await grep(file, /alpha.*gamma/), false);
    });
});

test("rejects when the file does not exist", async () => {
    const missing = join(tmpdir(), "grep-test-does-not-exist-xyz", "nope.txt");
    await assert.rejects(grep(missing, /./), { code: "ENOENT" });
});
