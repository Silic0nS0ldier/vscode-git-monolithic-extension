import { type TextDocument, type TextDocumentContentProvider, Uri, window, workspace } from "vscode";
import { Status } from "../api/git.js";
import type { Model } from "../model.js";
import { debug } from "../o11y/log.js";
import type { AbstractRepository } from "../repository/repository-class/AbstractRepository.js";
import type { Resource } from "../repository/Resource.js";
import { fromGitUri, isGitUri } from "../uri.js";
import { isDescendant, pathEquals } from "../util/paths.js";
import type { CommandName } from "./command-names.gen.js";

export async function runByRepository(
    model: Model,
    resources: Uri[],
    fn: (repository: AbstractRepository, resources: Uri[]) => Promise<void>,
): Promise<void> {
    const groups = Map.groupBy(resources, resource => {
        let repository = model.getRepository(resource);

        if (!repository) {
            // TODO This won't go anywhere useful
            console.warn("Could not find git repository for ", resource);
            return null;
        }

        // Could it be a submodule?
        if (pathEquals(resource.fsPath, repository.root)) {
            repository = model.getRepositoryForSubmodule(resource) || repository;
        }

        return repository;
    });

    const promises: Promise<void>[] = [];
    for (const [repository, groupedResources] of groups) {
        if (repository === null) continue;
        promises.push(fn(repository, groupedResources));
    }

    const results = await Promise.allSettled(promises);

    const errors: unknown[] = [];
    for (const result of results) {
        if (result.status === "rejected") {
            errors.push(result.reason);
        }
    }

    if (errors.length > 0) {
        throw new AggregateError(errors);
    }
}

/**
 * Filters out falsy entries and, if the remaining list is empty or does not
 * start with a resource that has a proper `Uri` (e.g. when the command was
 * invoked from a keybinding rather than the SCM tree), falls back to the
 * SCM resource associated with the active text editor.
 */
export function normaliseResourceStates(
    model: Model,
    resourceStates: readonly Resource[],
): Resource[] {
    const normalised = resourceStates.filter((s): s is Resource => !!s);

    if (
        normalised.length === 0
        || (normalised[0] && !(normalised[0].state.resourceUri instanceof Uri))
    ) {
        const resource = getSCMResource(model);

        if (!resource) {
            return [];
        }

        return [resource];
    }

    return normalised;
}

export function getSCMResource(
    model: Model,
    uri?: Uri,
): Resource | undefined {
    let normalisedUri = uri ? uri : (window.activeTextEditor?.document.uri);

    let debugMsg = `git.getSCMResource.uri ${normalisedUri?.toString()}`;
    for (const r of model.repositories.map(r => r.root)) {
        debugMsg += `\nrepo root ${r}`;
    }
    debug(debugMsg);

    if (!normalisedUri) {
        return undefined;
    }

    if (isGitUri(normalisedUri)) {
        const { path } = fromGitUri(normalisedUri);
        normalisedUri = Uri.file(path);
    }

    if (normalisedUri.scheme === "file") {
        const uriString = normalisedUri.toString();
        const repository = model.getRepository(normalisedUri);

        if (!repository) {
            return undefined;
        }

        return repository.sourceControlUI.trackedGroup.resourceStates.get().filter(r =>
            r.state.resourceUri.toString() === uriString
        )[0]
            || repository.sourceControlUI.stagedGroup.resourceStates.get().filter(r =>
                r.state.resourceUri.toString() === uriString
            )[0];
    }
    return undefined;
}

export function getUntrackedResources(repository: AbstractRepository): Resource[] {
    return [
        ...repository.sourceControlUI.trackedGroup.resourceStates.get(),
        ...repository.sourceControlUI.untrackedGroup.resourceStates.get(),
    ]
        .filter(r => r.state.type === Status.UNTRACKED || r.state.type === Status.IGNORED);
}

export interface ScmCommandOptions {
    repository?: boolean;
    diff?: boolean;
}

export interface ScmCommand<N extends CommandName> {
    commandId: CommandId<N>;
    // TODO Commands receive untyped arguments from VS Code, yet most declare typed parameters. Validate them (as
    // `stage-selected-ranges.ts` does) so this can become a real function type.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    method: Function;
    options: ScmCommandOptions;
}

export class CommandErrorOutputTextDocumentContentProvider implements TextDocumentContentProvider {
    #items = new Map<string, string>();

    set(uri: Uri, contents: string): void {
        this.#items.set(uri.path, contents);
    }

    delete(uri: Uri): void {
        this.#items.delete(uri.path);
    }

    provideTextDocumentContent(uri: Uri): string | undefined {
        return this.#items.get(uri.path);
    }
}

export type CommandId<N extends CommandName = CommandName> = `git_monolithic.${N}`;

/**
 * The full id of a command declared in the manifest. Use for both registering and referencing commands.
 */
export function makeCommandId<N extends CommandName>(command: N): CommandId<N> {
    return `git_monolithic.${command}`;
}

export function commandSpanName(commandId: string): string {
    return commandId.replace(/^git_monolithic\./, "command.");
}

/**
 * Collects the dirty text documents that belong to the given repository and
 * that the user would want to be prompted about before committing or
 * stashing.
 *
 * When the caller only cares about staged changes (either explicitly, or
 * because there already are staged changes in the repository), the returned
 * list is limited to documents matching a staged resource.
 */
export function getDocumentsToSaveBeforeChange(
    repository: AbstractRepository,
    promptSetting: "always" | "staged" | "never",
): TextDocument[] {
    let documents = workspace.textDocuments
        .filter(d => !d.isUntitled && d.isDirty && isDescendant(repository.root, d.uri.fsPath));

    if (
        promptSetting === "staged"
        || repository.sourceControlUI.stagedGroup.resourceStates.get().length > 0
    ) {
        documents = documents
            .filter(d =>
                repository.sourceControlUI.stagedGroup.resourceStates.get().some(s =>
                    pathEquals(s.state.resourceUri.fsPath, d.uri.fsPath)
                )
            );
    }

    return documents;
}
