// Checks that every log call in the shipped bundle still passes its call site (see `callsite-plugin.ts`). Rollup drops
// arguments for parameters it can tell are never read, so this fails if the log functions stop reading `callsite`.
import { type AnyNode, type CallExpression, type Identifier, parse } from "acorn";
import { cli } from "cleye";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

const LEVEL_COUNT = 5;
const CALLSITE_PREFIX = "__git_monolithic_callsite";

const argv = cli({
    name: "bundle-callsites",
    parameters: ["[bundle-path]"],
    strictFlags: true,
    help: {
        description: "Check that every log call in a shipped extension bundle includes its call site.",
    },
});
const bundlePath = argv._.bundlePath ?? process.env.BUNDLE_PATH;
if (!bundlePath) {
    console.error("A bundle path must be provided as an argument or in BUNDLE_PATH.");
    argv.showHelp();
    process.exit(1);
}

const bundleRoot = path.dirname(bundlePath);
const paths = [
    bundlePath,
    ...fs.readdirSync(path.join(bundleRoot, "chunks"))
        .filter(file => file.endsWith(".js"))
        .map(file => path.join(bundleRoot, "chunks", file)),
];
const sources = paths.map(modulePath => ({
    modulePath,
    code: fs.readFileSync(modulePath, "utf8"),
}));

// The level functions of `o11y/log.ts`, found by their `(msg, callsite)` signature. Rollup may put them in a shared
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
assert.ok(loggerSource);
const loggerProgram = parse(loggerSource.code, { ecmaVersion: "latest", sourceType: "module" });
const loggerNames = new Set<string>();
for (const node of loggerProgram.body) {
    if (
        node.type === "FunctionDeclaration"
        && node.params.length === 2
        && node.params[1]?.type === "Identifier"
        && node.params[1].name === "callsite"
    ) {
        loggerNames.add(node.id.name);
    }
}
assert.equal(
    loggerNames.size,
    LEVEL_COUNT,
    `Expected ${LEVEL_COUNT} top-level '(msg, callsite)' log functions, found: ${[...loggerNames].join(", ")}`,
);

const loggerExports = new Map<string, string>();
for (const node of loggerProgram.body) {
    if (node.type !== "ExportNamedDeclaration") continue;
    for (const specifier of node.specifiers) {
        if (specifier.local.type !== "Identifier") continue;
        if (!loggerNames.has(specifier.local.name)) continue;
        const exported = specifier.exported.type === "Identifier"
            ? specifier.exported.name
            : specifier.exported.value;
        if (typeof exported !== "string") assert.fail("A logger export has a non-string name");
        loggerExports.set(exported, specifier.local.name);
    }
}
assert.equal(loggerExports.size, LEVEL_COUNT, "The log functions are not all exported");

const modules = sources
    .filter(source =>
        source.modulePath === loggerSource.modulePath
        || [...source.code.matchAll(/\bfrom\s+(['"])([^'"]+)\1/g)]
            .some(match =>
                match[2] !== undefined
                && path.resolve(path.dirname(source.modulePath), match[2]) === path.resolve(loggerSource.modulePath)
            )
    )
    .map(source => ({
        ...source,
        program: source.modulePath === loggerSource.modulePath
            ? loggerProgram
            : parse(source.code, { ecmaVersion: "latest", sourceType: "module" }),
    }));

function isNode(value: unknown): value is AnyNode {
    return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

type LoggerCall = CallExpression & { callee: Identifier };

function isLoggerCall(node: AnyNode, loggers: ReadonlySet<string>): node is LoggerCall {
    return node.type === "CallExpression"
        && node.callee.type === "Identifier"
        && loggers.has(node.callee.name);
}

function* calls(node: AnyNode, loggers: ReadonlySet<string>): Generator<LoggerCall> {
    if (isLoggerCall(node, loggers)) {
        yield node;
    }
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (isNode(child)) {
                yield* calls(child, loggers);
            }
        }
    }
}

function* allCalls(node: AnyNode): Generator<CallExpression> {
    if (node.type === "CallExpression") yield node;
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (isNode(child)) yield* allCalls(child);
        }
    }
}

let count = 0;
for (const { modulePath, program } of modules) {
    const loggers: Set<string> = new Set(modulePath === loggerSource.modulePath ? loggerNames : []);
    for (const node of program.body) {
        if (node.type !== "ImportDeclaration" || typeof node.source.value !== "string") continue;
        const importedPath = path.resolve(path.dirname(modulePath), node.source.value);
        if (importedPath !== path.resolve(loggerSource.modulePath)) continue;
        for (const specifier of node.specifiers) {
            if (specifier.type !== "ImportSpecifier") continue;
            const imported = specifier.imported.type === "Identifier"
                ? specifier.imported.name
                : specifier.imported.value;
            if (typeof imported === "string" && loggerExports.has(imported)) loggers.add(specifier.local.name);
        }
    }

    const callsites = new Map<string, AnyNode | null | undefined>();
    for (const node of program.body) {
        if (node.type !== "VariableDeclaration" || node.kind !== "const") continue;
        for (const { id, init } of node.declarations) {
            if (id.type === "Identifier" && id.name.startsWith(CALLSITE_PREFIX)) {
                callsites.set(id.name, init);
            }
        }
    }

    const usedCallsites = new Set<string>();
    for (const call of calls(program, loggers)) {
        count++;
        const where: string = `${
            path.relative(bundleRoot, modulePath)
        }: ${call.callee.name}(...) at offset ${call.start}`;
        assert.equal(call.arguments.length, 2, `${where} has no call site`);
        const argument = call.arguments[1];
        assert.ok(argument?.type === "Identifier" && callsites.has(argument.name), `${where} has no call site`);
        const callsite = callsites.get(argument.name);
        assert.ok(callsite?.type === "ObjectExpression", `${where} has a malformed call site`);
        const properties = callsite.properties.map(property =>
            property.type === "Property" && property.key.type === "Identifier" ? property.key.name : undefined
        );
        assert.deepEqual(properties, ["file", "line", "column"], `${where} has a malformed call site`);
        usedCallsites.add(argument.name);
    }
    for (const call of allCalls(program)) {
        for (const argument of call.arguments) {
            if (argument.type === "Identifier" && callsites.has(argument.name)) {
                usedCallsites.add(argument.name);
            }
        }
    }
    assert.equal(
        usedCallsites.size,
        callsites.size,
        `${path.relative(bundleRoot, modulePath)} declares unused call sites`,
    );
}
assert.ok(count > 0, "Found no log calls in the bundle.");
