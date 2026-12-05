import { run } from "node:test";
import { spec } from "node:test/reporters";

const tests = run({ globPatterns: ["dist/**/*.test.js"] });
tests.on("test:fail", () => {
    process.exitCode = 1;
});
tests.compose(spec).pipe(process.stdout);
