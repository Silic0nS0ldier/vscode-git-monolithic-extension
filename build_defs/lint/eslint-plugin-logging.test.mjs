// @ts-check

import { RuleTester } from "eslint";
import * as assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";
import plugin, { LOGGER_MODULE } from "./eslint-plugin-logging.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester();

it("recognises the module that exists", () => {
    assert.ok(existsSync(`${LOGGER_MODULE}.ts`), `${LOGGER_MODULE}.ts has moved, so its callers are not checked`);
});

const logImport = `import { trace, debug, info, warn, error } from "../o11y/log.js";\n`;

ruleTester.run("no-output-channel-append", plugin.rules["no-output-channel-append"], {
    valid: [
        `outputChannel.info("Repository opened");`,
        `params.append("key", "value");`,
        `formData.append("file", blob);`,
    ],
    invalid: [
        {
            code: `outputChannel.appendLine("Repository opened");`,
            errors: [{ messageId: "noAppend", data: { method: "appendLine" } }],
        },
        {
            code: `class A { #outputChannel; f() { this.#outputChannel.appendLine("x"); } }`,
            errors: [{ messageId: "noAppend" }],
        },
        {
            code: `options.outputChannel.append("partial");`,
            errors: [{ messageId: "noAppend", data: { method: "append" } }],
        },
        {
            code: `const services = createServices(msg => channel.appendLine(msg));`,
            errors: [{ messageId: "noAppend" }],
        },
    ],
});

/** @param {string} code */
const inExtension = code => ({ code, filename: "extension/src/git/example.js" });

ruleTester.run("message-content", plugin.rules["message-content"], {
    valid: [
        inExtension(logImport + `info("Monolithic Git for VSCode is starting...");`),
        inExtension(logImport + `warn("Git Monolithic is inactive because \`git.enabled\` is true.");`),
        inExtension(logImport + `error(\`Failed to process config change: \${inspect(err)}\`);`),
        inExtension(logImport + `warn(i18n.Translations.notSupported());`),
        inExtension(logImport + `info("an error occurred while tracing");`),
        inExtension(logImport + `info("Failed" + suffix);`),
        inExtension(logImport + `info(\`Line one\\n  at frame (file.js:1:1)\`);`),
        inExtension(logImport + `info(\`Total \${count} I/O operations\`);`),
        // Not a logger; only `o11y/log.js` imports and output channels are checked.
        inExtension(`import { error } from "./log.js";\nerror("[ERROR] boom");`),
        `import { error } from "./other.js";\nerror("[ERROR] boom");`,
        `console.error("ERROR: boom");`,
        `function f(info) { info("WARN: shadowed"); }`,
        inExtension(logImport + `function f(info) { info("WARN: shadowed"); }`),
    ],
    invalid: [
        {
            code: `import { warn } from "./log.js";\nwarn("WARN: from its own directory");`,
            filename: "extension/src/o11y/example.js",
            errors: [{ messageId: "redundantLevel", data: { keyword: "WARN" } }],
        },
        {
            ...inExtension(logImport + `warn("[WARN] " + inspect(err));`),
            errors: [{ messageId: "redundantLevel", data: { keyword: "[WARN]" } }],
        },
        {
            ...inExtension(logImport + `trace(\`TRACE: \${path} changed\`);`),
            errors: [{ messageId: "redundantLevel", data: { keyword: "TRACE:" } }],
        },
        {
            ...inExtension(logImport + `error("error: something broke");`),
            errors: [{ messageId: "redundantLevel", data: { keyword: "error:" } }],
        },
        {
            ...inExtension(logImport + `debug("[debug] [wt] Change");`),
            errors: [{ messageId: "redundantLevel", data: { keyword: "[debug]" } }],
        },
        {
            ...inExtension(logImport + `error(\`Error checking file permissions for \${filePath}\`);`),
            errors: [{ messageId: "levelKeyword", data: { keyword: "Error" } }],
        },
        {
            ...inExtension(logImport + `warn(\`\${id} watcher refresh() called after dispose, WARN\`);`),
            errors: [{ messageId: "levelKeyword", data: { keyword: "WARN" } }],
        },
        {
            ...inExtension(logImport + `info("Request failed, error: timeout");`),
            errors: [{ messageId: "levelKeyword", data: { keyword: "error:" } }],
        },
        {
            ...inExtension(logImport + `info(\`\${prefix}[ERROR] boom\`);`),
            errors: [{ messageId: "levelKeyword", data: { keyword: "[ERROR]" } }],
        },
        {
            ...inExtension(logImport + `info("Summary\\nI found 3 repositories");`),
            errors: [{ messageId: "levelLetter", data: { keyword: "I" } }],
        },
        {
            ...inExtension(logImport + `info("Summary\\n" + "- E is unset");`),
            errors: [{ messageId: "levelLetter", data: { keyword: "E" } }],
        },
        {
            ...inExtension(`import * as log from "../o11y/log.js";\nlog.info("INFO: hello");`),
            errors: [{ messageId: "redundantLevel", data: { keyword: "INFO:" } }],
        },
        {
            code: `outputChannel.warn("[warning] careful");`,
            errors: [{ messageId: "redundantLevel", data: { keyword: "[warning]" } }],
        },
        {
            code: `class A { #outputChannel; f() { this.#outputChannel.error("FATAL crash"); } }`,
            errors: [{ messageId: "levelKeyword", data: { keyword: "FATAL" } }],
        },
    ],
});
