import * as assert from "node:assert/strict";
import { test } from "node:test";
import { zip } from "./iterator-zip.js";

function tracked<T>(values: T[]): { iterable: Iterable<T>; closed: () => boolean } {
    let closed = false;
    const iterator = values[Symbol.iterator]();
    return {
        iterable: {
            [Symbol.iterator]: () => ({
                next: () => iterator.next(),
                return: () => {
                    closed = true;
                    return { done: true, value: undefined };
                },
            }),
        },
        closed: () => closed,
    };
}

test("zips to the shortest iterable by default", () => {
    assert.deepStrictEqual([...zip([[1, 2, 3], ["a", "b"]])], [[1, "a"], [2, "b"]]);
});

test("zips nothing when given no iterables", () => {
    assert.deepStrictEqual([...zip([])], []);
});

test("closes the iterables that did not finish when the shortest ends", () => {
    const long = tracked([1, 2, 3]);
    const short = tracked([1]);
    assert.deepStrictEqual([...zip([long.iterable, short.iterable])], [[1, 1]]);
    assert.ok(long.closed());
    assert.strictEqual(short.closed(), false);
});

test("closes every iterable when the consumer stops early", () => {
    const a = tracked([1, 2]);
    const b = tracked([1, 2]);
    const zipped = zip([a.iterable, b.iterable]);
    zipped.next();
    zipped.return();
    assert.ok(a.closed());
    assert.ok(b.closed());
});

test("strict mode accepts iterables of equal length", () => {
    assert.deepStrictEqual([...zip([[1, 2], [3, 4]], { mode: "strict" })], [[1, 3], [2, 4]]);
});

test("strict mode throws when the first iterable is shorter, closing the rest", () => {
    const long = tracked([1, 2]);
    assert.throws(() => [...zip([[1], long.iterable], { mode: "strict" })], TypeError);
    assert.ok(long.closed());
});

test("strict mode throws when a later iterable is shorter, closing the first", () => {
    const long = tracked([1, 2]);
    assert.throws(() => [...zip([long.iterable, [1]], { mode: "strict" })], TypeError);
    assert.ok(long.closed());
});

test("does not close an iterator that threw, but closes the others", () => {
    const other = tracked([1, 2]);
    const throwing = {
        [Symbol.iterator]: () => ({
            next: (): IteratorResult<number> => {
                throw new Error("boom");
            },
            return: (): IteratorResult<number> => {
                throw new Error("must not be closed");
            },
        }),
    };
    assert.throws(() => [...zip([other.iterable, throwing])], { message: "boom" });
    assert.ok(other.closed());
});
