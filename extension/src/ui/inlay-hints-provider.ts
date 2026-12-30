import * as fs from "node:fs/promises";
import { inspect } from "node:util";
import {
    EventEmitter,
    type InlayHint,
    type InlayHintsProvider,
    Position,
    Range,
    TabInputTextDiff,
    type Uri,
    window,
} from "vscode";
import * as i18n from "../i18n/mod.js";
import type { Model } from "../model.js";
import { error, trace } from "../o11y/log.js";
import { withSpan } from "../o11y/span.js";
import { isModeChange } from "../repository/mode-change.js";
import { fromGitUri } from "../uri.js";
import * as config from "../util/config.js";

const START_POSITION = new Position(0, 0);
const SHEBANG_RANGE = new Range(0, 0, 0, 2);

export function createInlayHintsProvider(model: Model): InlayHintsProvider {
    let inlayFilePermissions = config.inlayHintsForFilePermissions();
    const onChangedEmitter = new EventEmitter<void>();
    config.onDidChange(event => {
        if (config.inlayHintsForFilePermissions.affected(event)) {
            inlayFilePermissions = config.inlayHintsForFilePermissions();
            onChangedEmitter.fire();
        }
    });
    // TODO `onDidChangeOriginalResource` appears to be bugged (cyclic reference?)
    //      and will need to be fixed.
    model.onDidChangeOriginalResource(() => {
        onChangedEmitter.fire();
    });
    // Whether a document shows its mode depends on the diff it is open in.
    window.tabGroups.onDidChangeTabs(() => {
        onChangedEmitter.fire();
    });

    return {
        onDidChangeInlayHints: onChangedEmitter.event,
        async provideInlayHints(document, range, _token) {
            if (!inlayFilePermissions) {
                trace("Inlay hints for file permissions are disabled in the configuration.");
                return [];
            }

            if (!range.start.isEqual(START_POSITION)) {
                // Only support execbit inlay hint for now, which is always at the start of the document
                return [];
            }

            const modeHint = await modeChangeHint(model, document.uri);
            if (modeHint) {
                return [modeHint];
            }

            if (document.uri.scheme !== "file") {
                return [];
            }

            const hasShebang = document.getText(SHEBANG_RANGE) === "#!";
            const filePath = document.uri.fsPath;

            const isExecutable = await (async () => {
                try {
                    const stats = await fs.stat(filePath);
                    return !!(stats.mode & 0o111);
                } catch (err) {
                    if (err instanceof Error && /ENOENT/.test(err.message)) {
                        error(`File ${filePath} does not exist on disk.`);
                    } else {
                        error(`Failed checking file permissions for ${filePath}: ${inspect(err)}`);
                    }
                    return false;
                }
            })();

            if (hasShebang && !isExecutable) {
                // If the file has a shebang but is not executable.
                // This is usually a mistake, so we provide a hint.
                return [{
                    label: "-x",
                    position: START_POSITION,
                    paddingRight: true,
                    tooltip: "This file has a shebang but is not marked as executable.",
                }];
            }

            if (hasShebang || isExecutable) {
                // If the file has a shebang or is executable.
                // This is usually a mistake for non-shebang files.
                // For shebang files, it's good to see a visual confirmation.
                return [{
                    label: "+x",
                    position: START_POSITION,
                    paddingRight: true,
                    tooltip: "This file is marked as executable.",
                }];
            }

            return [];
        },
    };
}

/** The mode of a side of an open diff whose sides differ in mode, so a change of mode alone is visible. */
async function modeChangeHint(model: Model, uri: Uri): Promise<InlayHint | undefined> {
    const key = uri.toString();
    const diff = window.tabGroups.all
        .flatMap(group => group.tabs)
        .map(tab => tab.input)
        .find((input): input is TabInputTextDiff =>
            input instanceof TabInputTextDiff
            && (input.original.toString() === key || input.modified.toString() === key)
        );
    if (!diff) {
        return undefined;
    }

    const [original, modified] = await withSpan({
        name: "inlay_hints.read_modes",
        origins: [],
        run: () => Promise.all([modeOf(model, diff.original), modeOf(model, diff.modified)]),
    });
    const modes = original !== undefined && modified !== undefined ? { modified, original } : undefined;
    if (!isModeChange(modes)) {
        return undefined;
    }

    return {
        label: i18n.Translations.fileMode(diff.original.toString() === key ? modes.original : modes.modified),
        paddingRight: true,
        position: START_POSITION,
        tooltip: i18n.Translations.modeChange(modes),
    };
}

/** The mode git records for a diff side, or undefined when git has none (e.g. an untracked file). */
async function modeOf(model: Model, uri: Uri): Promise<string | undefined> {
    const repository = model.getRepository(uri);
    if (!repository) {
        return undefined;
    }

    let ref: string;
    let filePath: string;
    if (uri.scheme === "gitm") {
        const params = fromGitUri(uri);
        // A submodule side is derived text, and a merge stage (`~1`..`~3`) is not a tree.
        if (params.submoduleOf || /^~\d$/.test(params.ref)) {
            return undefined;
        }
        // `~` is the index, which matches HEAD when nothing is staged.
        ref = params.ref === "~" ? "" : params.ref;
        filePath = params.path;
    } else if (uri.scheme === "file") {
        // git's view of the working tree, which respects `core.fileMode`: an unstaged change's mode, else the index's.
        const unstaged = repository.sourceControlUI.trackedGroup.resourceStates.get()
            .find(resource => resource.state.resourceUri.toString() === uri.toString());
        if (unstaged?.state.modes) {
            return unstaged.state.modes.modified;
        }
        ref = "";
        filePath = uri.fsPath;
    } else {
        return undefined;
    }

    try {
        return (await repository.getObjectDetails(ref, filePath)).mode;
    } catch (err) {
        trace(`No mode for ${uri.toString()}: ${inspect(err)}`);
        return undefined;
    }
}
