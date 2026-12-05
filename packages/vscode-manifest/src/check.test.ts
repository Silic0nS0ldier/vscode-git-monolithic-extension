import * as assert from "node:assert/strict";
import { test } from "node:test";
import { checkProject, type DiagnosticCode, formatDiagnostic } from "./check.js";

const options = { commandPrefix: "ext.", idFactories: ["makeCommandId"] };

function run(manifest: object, nls: object, ...sources: string[]): [DiagnosticCode, string][] {
    return checkProject({
        manifest: { file: "package.json", text: JSON.stringify(manifest, null, 4) },
        nls: { file: "package.nls.json", text: JSON.stringify(nls, null, 4) },
        sources: sources.map((text, i) => ({ file: `src/${i}.ts`, text })),
        options,
    }).map(d => [d.code, d.subject]);
}

const command = (id: string) => ({ command: id, title: `%${id}%` });
const nlsFor = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, id]));

test("Reports nothing when declarations, registrations and strings agree", () => {
    const manifest = {
        contributes: {
            commands: [command("ext.a"), command("ext.b")],
            menus: { commandPalette: [{ command: "ext.b", when: "false" }], "scm/title": [{ command: "ext.b" }] },
        },
    };
    assert.deepStrictEqual(run(manifest, nlsFor("ext.a", "ext.b"), `makeCommandId("a"); makeCommandId("b");`), []);
});

test("Reports a declared command that is never registered", () => {
    const manifest = { contributes: { commands: [command("ext.a")] } };
    assert.deepStrictEqual(run(manifest, nlsFor("ext.a")), [["unimplemented-command", "ext.a"]]);
});

test("Reports a registered command that nothing can run", () => {
    assert.deepStrictEqual(run({}, {}, `makeCommandId("internal");`), [["unreachable-command", "ext.internal"]]);
});

test("Reports a declared command that is hidden from the palette and in no menu", () => {
    const manifest = {
        contributes: {
            commands: [command("ext.a")],
            menus: { commandPalette: [{ command: "ext.a", when: "false" }] },
        },
    };
    assert.deepStrictEqual(run(manifest, nlsFor("ext.a"), `makeCommandId("a");`), [
        ["unreachable-command", "ext.a"],
    ]);
});

test("Treats keybindings, alt menu commands and code references as reachable", () => {
    const manifest = {
        contributes: {
            keybindings: [{ command: "ext.key", key: "ctrl+k" }],
            menus: { "scm/title": [{ command: "ext.missing", alt: "ext.alt" }] },
        },
    };
    const source = `
        makeCommandId("key"); makeCommandId("alt"); makeCommandId("exec"); makeCommandId("prop");
        makeCommandId("assigned"); makeCommandId("ternaryA"); makeCommandId("ternaryB");
        commands.executeCommand("ext.exec");
        const item = { command: "ext.prop" };
        item.command = "ext.assigned";
        let command = flag ? "ext.ternaryA" : ("ext.ternaryB");
    `;
    assert.deepStrictEqual(run(manifest, {}, source), [["unknown-command", "ext.missing"]]);
});

test("Recognises registerCommand with a full id", () => {
    const manifest = { contributes: { commands: [command("ext.a")] } };
    assert.deepStrictEqual(run(manifest, nlsFor("ext.a"), `commands.registerCommand("ext.a", () => {});`), []);
});

test("Counts id-factory calls used as command values as references, not registrations", () => {
    const source = `
        commands.registerCommand(makeCommandId("internal"), () => {});
        commands.executeCommand(makeCommandId("internal"));
        const item = { command: flag ? makeCommandId("internal") : makeCommandId("missing") };
    `;
    assert.deepStrictEqual(run({}, {}, source), [["unknown-command", "ext.missing"]]);
});

test("Ignores ids outside the command prefix", () => {
    const source = `commands.executeCommand("vscode.open"); commands.executeCommand("setContext", "ext.ctx", 1);`;
    assert.deepStrictEqual(run({}, {}, source), []);
});

test("Reports references to commands that do not exist", () => {
    const manifest = {
        contributes: {
            menus: { commandPalette: [{ command: "ext.palette" }] },
            keybindings: [{ command: "ext.key" }],
        },
    };
    assert.deepStrictEqual(run(manifest, {}, `executeCommand("ext.code");`), [
        ["unknown-command", "ext.palette"],
        ["unknown-command", "ext.key"],
        ["unknown-command", "ext.code"],
    ]);
});

test("Reports duplicate declarations and registrations", () => {
    const manifest = { contributes: { commands: [command("ext.a"), command("ext.a")] } };
    assert.deepStrictEqual(run(manifest, nlsFor("ext.a"), `makeCommandId("a");`, `makeCommandId("a");`), [
        ["duplicate-command", "ext.a"],
        ["duplicate-command", "ext.a"],
    ]);
});

test("Reports unknown and unused submenus", () => {
    const manifest = {
        contributes: {
            submenus: [{ id: "ext.used", label: "Used" }, { id: "ext.unused", label: "Unused" }],
            menus: { "scm/title": [{ submenu: "ext.used" }, { submenu: "ext.unknown" }] },
        },
    };
    assert.deepStrictEqual(run(manifest, {}), [
        ["unused-submenu", "ext.unused"],
        ["unknown-submenu", "ext.unknown"],
    ]);
});

test("Reports missing and unused nls keys anywhere in the manifest", () => {
    const manifest = { displayName: "%name%", contributes: { configuration: { title: "%config%" } } };
    assert.deepStrictEqual(run(manifest, { name: "Name", stale: "Stale" }), [
        ["missing-nls-key", "config"],
        ["unused-nls-key", "stale"],
    ]);
});

test("Reports unparsable files instead of throwing", () => {
    const diagnostics = checkProject({
        manifest: { file: "package.json", text: "{" },
        nls: { file: "package.nls.json", text: "{}" },
        sources: [],
        options,
    });
    assert.deepStrictEqual(diagnostics.map(d => [d.code, d.subject]), [["parse-error", "package.json"]]);
});

test("Locates diagnostics by line and column", () => {
    const [diagnostic] = checkProject({
        manifest: {
            file: "package.json",
            text: `{\n    "contributes": {\n        "commands": [{ "command": "ext.a" }]\n    }\n}`,
        },
        nls: { file: "package.nls.json", text: "{}" },
        sources: [],
        options,
    });
    assert.strictEqual(
        formatDiagnostic(diagnostic!),
        `package.json:3:35 unimplemented-command: Command "ext.a" is declared but never registered.`,
    );
});
