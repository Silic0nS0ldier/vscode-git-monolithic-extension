import type { ResourceModes } from "./Resource.js";

const ABSENT_MODE = "000000";

/** What a git mode records: a file's type, and for a regular file whether it is executable. */
export type FileModeType = "file" | "executable" | "symlink" | "submodule";

export function fileModeType(mode: string): FileModeType | undefined {
    if (mode === "100755") {
        return "executable";
    }
    // Besides 100644, very old repositories may hold 100664.
    if (mode.startsWith("100")) {
        return "file";
    }
    if (mode === "120000") {
        return "symlink";
    }
    if (mode === "160000") {
        return "submodule";
    }
    return undefined;
}

export type ModeChange =
    | { kind: "madeExecutable" }
    | { kind: "noLongerExecutable" }
    | { kind: "type"; original: FileModeType; modified: FileModeType }
    | { kind: "other" };

export function classifyModeChange(modes: ResourceModes): ModeChange {
    const original = fileModeType(modes.original);
    const modified = fileModeType(modes.modified);
    if (original === undefined || modified === undefined) {
        return { kind: "other" };
    }
    const isRegular = (type: FileModeType) => type === "file" || type === "executable";
    if (isRegular(original) && isRegular(modified)) {
        if (modified === "executable") {
            return { kind: "madeExecutable" };
        }
        return original === "executable" ? { kind: "noLongerExecutable" } : { kind: "other" };
    }
    return { kind: "type", modified, original };
}

/**
 * A short badge for a change of mode alone: `+x` or `-x` when a file gains or loses its executable bit, otherwise `T`
 * for a change of type (e.g. a file replaced by a symbolic link). Undefined when the mode is unchanged, or when the
 * file is absent from either side, which its status already shows.
 */
export function modeChangeBadge(modes: ResourceModes | undefined): string | undefined {
    if (!isModeChange(modes)) {
        return undefined;
    }

    switch (classifyModeChange(modes).kind) {
        case "madeExecutable":
            return "+x";
        case "noLongerExecutable":
            return "-x";
        case "type":
            return "T";
        case "other":
            return undefined;
    }
}

export function isModeChange(modes: ResourceModes | undefined): modes is ResourceModes {
    return modes !== undefined
        && modes.original !== modes.modified
        && modes.original !== ABSENT_MODE
        && modes.modified !== ABSENT_MODE;
}
