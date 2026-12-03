// Checks that every log call in the shipped bundle still passes its call site (see `callsite-plugin.ts`). Rollup drops
// arguments for parameters it can tell are never read, so this fails if `tracing.ts` stops reading `callsite`.
import { parse } from "acorn";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const LEVEL_COUNT = 5;
const CALLSITE_PREFIX = "__git_monolithic_callsite";

const bundlePath = process.argv[2];
assert.ok(bundlePath, "Expected the shipped main bundle path as an argument.");

const bundleRoot = path.dirname(bundlePath);
const paths = [
    bundlePath,
    ...readdirSync(path.join(bundleRoot, "chunks"))
        .filter(file => file.endsWith(".js"))
        .map(file => path.join(bundleRoot, "chunks", file)),
];
const sources = paths.map(modulePath => ({
    modulePath,
    code: readFileSync(modulePath, "utf8"),
}));

// The level functions of `tracing.ts`, found by their `(msg, callsite)` signature. Rollup may put them in a shared
// chunk and rename their exports.
const loggerSources = sources.filter(source =>
    (source.code.match(/\bfunction \w+\(msg, callsite\)/g) ?? []).length > 0
);
assert.equal(
    loggerSources.length,
    1,
    `Expected one module containing the log functions, found: ${
        loggerSources.map(source => source.modulePath).join(", ")
    }`,
);
const loggerSource = loggerSources[0];
const loggerModule = {
    ...loggerSource,
    program: parse(loggerSource.code, { ecmaVersion: "latest", sourceType: "module" }),
};
loggerModule.loggers = new Set(
    loggerModule.program.body
        .filter(node =>
            node.type === "FunctionDeclaration" && node.params.length === 2
            && node.params[1].type === "Identifier" && node.params[1].name === "callsite"
        )
        .map(node => node.id.name),
);
assert.equal(
    loggerModule.loggers.size,
    LEVEL_COUNT,
    `Expected ${LEVEL_COUNT} top-level '(msg, callsite)' log functions, found: ${[...loggerModule.loggers].join(", ")}`,
);

const loggerExports = new Map();
for (const node of loggerModule.program.body) {
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const specifier of node.specifiers) {
        if (specifier.type !== "ExportSpecifier" || specifier.local.type !== "Identifier") continue;
        if (loggerModule.loggers.has(specifier.local.name)) {
            const exported = specifier.exported.type === "Identifier"
                ? specifier.exported.name
                : specifier.exported.value;
            loggerExports.set(exported, specifier.local.name);
        }
    }
}
assert.equal(loggerExports.size, LEVEL_COUNT, "The log functions are not all exported");

const modules = sources
    .filter(source =>
        source.modulePath === loggerModule.modulePath
        || [...source.code.matchAll(/\bfrom\s+(['"])([^'"]+)\1/g)]
            .some(match =>
                path.resolve(path.dirname(source.modulePath), match[2]) === path.resolve(loggerModule.modulePath)
            )
    )
    .map(source => ({
        ...source,
        program: source.modulePath === loggerModule.modulePath
            ? loggerModule.program
            : parse(source.code, { ecmaVersion: "latest", sourceType: "module" }),
    }));

/** @param {import("acorn").Node} node */
function* calls(node, loggers) {
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && loggers.has(node.callee.name)) {
        yield node;
    }
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (child !== null && typeof child === "object" && typeof child.type === "string") {
                yield* calls(child, loggers);
            }
        }
    }
}

let count = 0;
for (const { modulePath, program } of modules) {
    const loggers = new Set(modulePath === loggerModule.modulePath ? loggerModule.loggers : []);
    for (const node of program.body) {
        if (node.type !== "ImportDeclaration" || typeof node.source.value !== "string") continue;
        const importedPath = path.resolve(path.dirname(modulePath), node.source.value);
        if (importedPath !== path.resolve(loggerModule.modulePath)) continue;
        for (const specifier of node.specifiers) {
            if (specifier.type !== "ImportSpecifier") continue;
            const imported = specifier.imported.type === "Identifier"
                ? specifier.imported.name
                : specifier.imported.value;
            if (loggerExports.has(imported)) loggers.add(specifier.local.name);
        }
    }

    const callsites = new Map();
    for (const node of program.body) {
        if (node.type !== "VariableDeclaration" || node.kind !== "const") continue;
        for (const { id, init } of node.declarations) {
            if (id.type === "Identifier" && id.name.startsWith(CALLSITE_PREFIX)) callsites.set(id.name, init);
        }
    }

    let moduleCount = 0;
    for (const call of calls(program, loggers)) {
        count++;
        moduleCount++;
        const where = `${path.relative(bundleRoot, modulePath)}: ${call.callee.name}(...) at offset ${call.start}`;
        assert.equal(call.arguments.length, 2, `${where} has no call site`);
        const argument = call.arguments[1];
        assert.ok(argument.type === "Identifier" && callsites.has(argument.name), `${where} has no call site`);
        const properties = callsites.get(argument.name).properties.map(property => property.key.name);
        assert.deepEqual(properties, ["file", "line", "column"], `${where} has a malformed call site`);
    }
    assert.equal(callsites.size, moduleCount, `${path.relative(bundleRoot, modulePath)} declares unused call sites`);
}
assert.ok(count > 0, "Found no log calls in the bundle.");
