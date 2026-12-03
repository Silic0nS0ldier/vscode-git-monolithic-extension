import * as assert from "node:assert";
import { inspect } from "node:util";
import { EndOfLine, Uri, window } from "vscode";
import { computeLineChanges, type LineChange } from "../../../line-changes.js";
import type { Model } from "../../../model.js";
import { trace } from "../../../o11y/log.js";
import { intersectDiffWithRange, toLineRanges } from "../../../staging.js";
import { UnreachableError } from "../../../util/unreachable-error.js";
import { makeCommandId, type ScmCommand } from "../../helpers.js";
import { stageChanges } from "./helpers.js";

function getEOLChar(eol: EndOfLine): string {
    switch (eol) {
        case EndOfLine.LF:
            return "\n";
        case EndOfLine.CRLF:
            return "\r\n";
        default:
            throw new UnreachableError(eol);
    }
}

// "current" diff state shows as file://... and is backed by FS
// "past" diff state shows as git:/... and is readonly
// This command relies on some hackery, as the original implementation relies on an experimental
// API surface that will be removed in favour of something different.
export function createCommand(model: Model): ScmCommand<"stageSelectedRanges"> {
    async function stageSelectedRanges(fileUri: unknown, ..._rest: unknown[]): Promise<void> {
        assert.ok(fileUri instanceof Uri, "API has changed");

        const activeEditor = window.activeTextEditor;
        const visibleEditors = window.visibleTextEditors;

        const failGoalMessage = `Could not stage selections for ${fileUri.fsPath}`;

        // Confirm correct active editor
        // 1. Editor with current state must be active
        if (!activeEditor) {
            return void window.showErrorMessage(`No editor is active. ${failGoalMessage}`);
        }
        if (activeEditor.document.uri.toString() !== fileUri.toString()) {
            return void window.showErrorMessage(`Active editor is for a different file. ${failGoalMessage}`);
        }
        // 2. And underlying file must only appear in 1 visible editor
        if (visibleEditors.filter(ve => ve.document.uri.toString() === fileUri.toString()).length > 1) {
            return void window.showErrorMessage(`File open in multiple visible editors. ${failGoalMessage}`);
        }
        const current = activeEditor.document;

        // Grab selections now (in case state changes)
        const selections = activeEditor.selections;

        // Find editor with older state
        const [olderStateEditor, ...additionalOlderStateEditors] = visibleEditors.filter(e => {
            return (e.document.uri.scheme === "gitm")
                && (e.document.uri.fsPath === fileUri.fsPath);
        });

        if (additionalOlderStateEditors.length > 0) {
            return void window.showErrorMessage(`Multiple instances of diff base editor found. ${failGoalMessage}`);
        } else if (!olderStateEditor) {
            return void window.showErrorMessage(`Diff base editor not found. ${failGoalMessage}`);
        }
        const base = olderStateEditor.document;

        // Use VSCode diff algorithm to obtain line changes
        const currentLines = current.getText().split(getEOLChar(current.eol));
        const baseLines = base.getText().split(getEOLChar(base.eol));
        const diffResult = computeLineChanges(baseLines, currentLines);
        if (diffResult.hitTimeout) {
            return void window.showErrorMessage(
                `Diff computation was aborted, potentially due to a large file. ${failGoalMessage}`,
            );
        }
        const changes = diffResult.changes;
        trace(inspect(changes));

        // Convert selections into line changes
        const selectedLines = toLineRanges(selections, current);
        const selectedChanges = changes
            .map(diff =>
                selectedLines.reduce<LineChange | null>(
                    (result, range) => result || intersectDiffWithRange(current, diff, range),
                    null,
                )
            )
            .filter(d => !!d);

        // Stage
        await stageChanges(model, base, current, selectedChanges);
    }

    return {
        commandId: makeCommandId("stageSelectedRanges"),
        method: stageSelectedRanges,
        options: {
            diff: true,
        },
    };
}
