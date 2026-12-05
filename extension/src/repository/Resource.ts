import onetime from "onetime";
import {
    type Command,
    commands,
    FileDecoration,
    type SourceControlResourceDecorations,
    type SourceControlResourceState,
    ThemeColor,
    Uri,
} from "vscode";
import { Status, type StatusOptions } from "../api/git.js";
import type { Submodule } from "../git/Submodule.js";
import * as i18n from "../i18n/mod.js";
import { getResources, resolveChangeCommand, resolveDefaultCommand } from "../repository/resource-command-resolver.js";
import type { SourceControlUIGroup } from "../ui/source-control.js";
import { getIconUri } from "./getIconUri.js";
import { isModeChange } from "./mode-change.js";
import type { ResourceGroupTypeOptions } from "./ResourceGroupType.js";

export function createResource(
    repoRoot: string,
    submodules: Submodule[],
    sourceControlUI: SourceControlUIGroup,
    resourceGroupType: ResourceGroupTypeOptions,
    resourceUri: Uri,
    type: StatusOptions,
    useIcons: boolean,
    renameResourceUri?: Uri,
    modes?: ResourceModes,
): Resource {
    const normalisedResourceUri = onetime(() => {
        if (
            renameResourceUri
            && (type === Status.MODIFIED || type === Status.DELETED || type === Status.INDEX_RENAMED
                || type === Status.INDEX_COPIED)
        ) {
            return renameResourceUri;
        }

        return resourceUri;
    });

    return new Resource(
        normalisedResourceUri,
        resourceUri,
        repoRoot,
        submodules,
        sourceControlUI,
        resourceGroupType,
        type,
        useIcons,
        renameResourceUri,
        modes,
    );
}

function getStatusText(type: StatusOptions): string {
    switch (type) {
        case Status.INDEX_MODIFIED:
            return i18n.Translations.indexModified();
        case Status.MODIFIED:
            return i18n.Translations.modified();
        case Status.INDEX_ADDED:
            return i18n.Translations.indexAdded();
        case Status.INDEX_DELETED:
            return i18n.Translations.indexDeleted();
        case Status.DELETED:
            return i18n.Translations.deleted();
        case Status.INDEX_RENAMED:
            return i18n.Translations.indexRenamed();
        case Status.INDEX_COPIED:
            return i18n.Translations.indexCopied();
        case Status.UNTRACKED:
            return i18n.Translations.untracked();
        case Status.IGNORED:
            return i18n.Translations.ignored();
        case Status.INTENT_TO_ADD:
            return i18n.Translations.intentToAdd();
        case Status.BOTH_DELETED:
            return i18n.Translations.bothDeleted();
        case Status.ADDED_BY_US:
            return i18n.Translations.addedByUs();
        case Status.DELETED_BY_THEM:
            return i18n.Translations.deletedByThem();
        case Status.ADDED_BY_THEM:
            return i18n.Translations.addedByThem();
        case Status.DELETED_BY_US:
            return i18n.Translations.deletedByUs();
        case Status.BOTH_ADDED:
            return i18n.Translations.bothAdded();
        case Status.BOTH_MODIFIED:
            return i18n.Translations.bothModified();
        default:
            return "";
    }
}

const Icons = {
    dark: {
        Added: getIconUri("status-added", "dark"),
        Conflict: getIconUri("status-conflict", "dark"),
        Copied: getIconUri("status-copied", "dark"),
        Deleted: getIconUri("status-deleted", "dark"),
        Ignored: getIconUri("status-ignored", "dark"),
        Modified: getIconUri("status-modified", "dark"),
        Renamed: getIconUri("status-renamed", "dark"),
        Untracked: getIconUri("status-untracked", "dark"),
    },
    light: {
        Added: getIconUri("status-added", "light"),
        Conflict: getIconUri("status-conflict", "light"),
        Copied: getIconUri("status-copied", "light"),
        Deleted: getIconUri("status-deleted", "light"),
        Ignored: getIconUri("status-ignored", "light"),
        Modified: getIconUri("status-modified", "light"),
        Renamed: getIconUri("status-renamed", "light"),
        Untracked: getIconUri("status-untracked", "light"),
    },
};

function getIconPath(type: StatusOptions, theme: string): Uri {
    if (theme !== "light" && theme !== "dark") {
        throw new Error(`Unknown theme ${theme}`);
    }
    switch (type) {
        case Status.INDEX_MODIFIED:
            return Icons[theme].Modified;
        case Status.MODIFIED:
            return Icons[theme].Modified;
        case Status.INDEX_ADDED:
            return Icons[theme].Added;
        case Status.INDEX_DELETED:
            return Icons[theme].Deleted;
        case Status.DELETED:
            return Icons[theme].Deleted;
        case Status.INDEX_RENAMED:
            return Icons[theme].Renamed;
        case Status.INDEX_COPIED:
            return Icons[theme].Copied;
        case Status.UNTRACKED:
            return Icons[theme].Untracked;
        case Status.IGNORED:
            return Icons[theme].Ignored;
        case Status.INTENT_TO_ADD:
            return Icons[theme].Added;
        case Status.BOTH_DELETED:
            return Icons[theme].Conflict;
        case Status.ADDED_BY_US:
            return Icons[theme].Conflict;
        case Status.DELETED_BY_THEM:
            return Icons[theme].Conflict;
        case Status.ADDED_BY_THEM:
            return Icons[theme].Conflict;
        case Status.DELETED_BY_US:
            return Icons[theme].Conflict;
        case Status.BOTH_ADDED:
            return Icons[theme].Conflict;
        case Status.BOTH_MODIFIED:
            return Icons[theme].Conflict;
        default:
            // TODO This can be guarded at compile time
            throw new Error("Unknown git status: " + type);
    }
}

function getStateLetter(type: StatusOptions): string {
    switch (type) {
        case Status.INDEX_MODIFIED:
        case Status.MODIFIED:
            return "M";
        case Status.INDEX_ADDED:
        case Status.INTENT_TO_ADD:
            return "A";
        case Status.INDEX_DELETED:
        case Status.DELETED:
            return "D";
        case Status.INDEX_RENAMED:
            return "R";
        case Status.UNTRACKED:
            return "U";
        case Status.IGNORED:
            return "I";
        case Status.DELETED_BY_THEM:
            return "D";
        case Status.DELETED_BY_US:
            return "D";
        case Status.INDEX_COPIED:
            return "C";
        case Status.BOTH_DELETED:
        case Status.ADDED_BY_US:
        case Status.ADDED_BY_THEM:
        case Status.BOTH_ADDED:
        case Status.BOTH_MODIFIED:
            return "!"; // Using ! instead of ⚠, because the latter looks really bad on windows
        default:
            throw new Error("Unknown git status: " + type);
    }
}

function getStateColor(type: StatusOptions): ThemeColor {
    switch (type) {
        case Status.INDEX_MODIFIED:
            return new ThemeColor("gitDecoration.stageModifiedResourceForeground");
        case Status.MODIFIED:
            return new ThemeColor("gitDecoration.modifiedResourceForeground");
        case Status.INDEX_DELETED:
            return new ThemeColor("gitDecoration.stageDeletedResourceForeground");
        case Status.DELETED:
            return new ThemeColor("gitDecoration.deletedResourceForeground");
        case Status.INDEX_ADDED:
        case Status.INTENT_TO_ADD:
            return new ThemeColor("gitDecoration.addedResourceForeground");
        case Status.INDEX_COPIED:
        case Status.INDEX_RENAMED:
            return new ThemeColor("gitDecoration.renamedResourceForeground");
        case Status.UNTRACKED:
            return new ThemeColor("gitDecoration.untrackedResourceForeground");
        case Status.IGNORED:
            return new ThemeColor("gitDecoration.ignoredResourceForeground");
        case Status.BOTH_DELETED:
        case Status.ADDED_BY_US:
        case Status.DELETED_BY_THEM:
        case Status.ADDED_BY_THEM:
        case Status.DELETED_BY_US:
        case Status.BOTH_ADDED:
        case Status.BOTH_MODIFIED:
            return new ThemeColor("gitDecoration.conflictingResourceForeground");
        default:
            throw new Error("Unknown git status: " + type);
    }
}

function getStateStrikethrough(type: StatusOptions): boolean {
    switch (type) {
        case Status.DELETED:
        case Status.BOTH_DELETED:
        case Status.DELETED_BY_THEM:
        case Status.DELETED_BY_US:
        case Status.INDEX_DELETED:
            return true;
        default:
            return false;
    }
}

/**
 * The octal git modes either side of the change a resource shows, e.g. `100644` and `100755` for a file made
 * executable. A side the file is absent from is `000000`.
 */
export type ResourceModes = {
    readonly original: string;
    readonly modified: string;
};

export type ResourceState = {
    readonly leftUri: Uri | undefined;
    readonly rightUri: Uri | undefined;
    readonly resourceUri: Uri;
    readonly resourceGroupType: ResourceGroupTypeOptions;
    readonly type: StatusOptions;
    readonly original: Uri;
    readonly renameResourceUri: Uri | undefined;
    /** Undefined for conflicts, untracked files, and when git did not report modes. */
    readonly modes: ResourceModes | undefined;
    readonly resourceDecoration: FileDecoration;
    open(): Promise<void>;
    openChange(): Promise<void>;
};

export class Resource implements SourceControlResourceState {
    /**
     * State which can be referenced by this plugin. All other properties are considered "owned" by VSCode.
     * This will eventually be split off completely from UI state.
     * @todo Separate state management from UI.
     */
    readonly state: ResourceState;

    get resourceUri(): Uri {
        return this.#normalisedResourceUri();
    }

    get command():
        & Command
        & ({
            arguments: [
                Uri | undefined,
                Uri | {
                    override?: boolean;
                } | undefined,
                string,
            ];
        } | { arguments: [Uri] })
    {
        return resolveDefaultCommand(this, this.#repoRoot);
    }

    get decorations(): SourceControlResourceDecorations {
        const type = this.state.type;
        const light = this.#useIcons ? { iconPath: getIconPath(type, "light") } : undefined;
        const dark = this.#useIcons ? { iconPath: getIconPath(type, "dark") } : undefined;
        const modes = this.state.modes;
        const tooltip = isModeChange(modes)
            ? `${getStatusText(type)} • ${i18n.Translations.modeChange(modes)}`
            : getStatusText(type);
        const strikeThrough = getStateStrikethrough(type);
        const faded = false;
        return { dark, faded, light, strikeThrough, tooltip };
    }

    #normalisedResourceUri: () => Uri;
    #repoRoot: string;
    #useIcons: boolean;

    constructor(
        normalisedResourceUri: () => Uri,
        originalResourceUri: Uri,
        repoRoot: string,
        submodules: Submodule[],
        sourceControlUI: SourceControlUIGroup,
        resourceGroupType: ResourceGroupTypeOptions,
        type: StatusOptions,
        useIcons: boolean,
        renameResourceUri_?: Uri,
        modes?: ResourceModes,
    ) {
        this.#normalisedResourceUri = normalisedResourceUri;
        this.#repoRoot = repoRoot;
        this.#useIcons = useIcons;
        const resources = onetime((): [Uri | undefined, Uri | undefined] =>
            getResources(this.state, repoRoot, submodules, sourceControlUI.stagedGroup)
        );
        this.state = {
            get leftUri(): Uri | undefined {
                return resources()[0];
            },
            open: async (): Promise<void> => {
                const command = this.command;
                await commands.executeCommand<void>(command.command, ...command.arguments);
            },
            openChange: async (): Promise<void> => {
                const command = resolveChangeCommand(this);
                await commands.executeCommand<void>(command.command, ...command.arguments);
            },
            get modes(): ResourceModes | undefined {
                return modes;
            },
            get original(): Uri {
                return originalResourceUri;
            },
            get renameResourceUri(): Uri | undefined {
                return renameResourceUri_;
            },
            get resourceDecoration(): FileDecoration {
                const res = new FileDecoration(
                    getStateLetter(type),
                    getStatusText(type),
                    getStateColor(type),
                );
                res.propagate = type !== Status.DELETED && type !== Status.INDEX_DELETED;
                return res;
            },
            get resourceGroupType(): ResourceGroupTypeOptions {
                return resourceGroupType;
            },
            get resourceUri(): Uri {
                return normalisedResourceUri();
            },
            get rightUri(): Uri | undefined {
                return resources()[1];
            },
            get type(): StatusOptions {
                return type;
            },
        };
    }
}
