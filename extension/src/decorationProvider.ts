import * as path from "node:path";
import {
    Disposable,
    type Event,
    EventEmitter,
    FileDecoration,
    type FileDecorationProvider,
    type TextDocument,
    ThemeColor,
    Uri,
    window,
    workspace,
} from "vscode";
import { GitErrorCodes, Status } from "./api/git.js";
import { GitError } from "./git/error.js";
import * as i18n from "./i18n/mod.js";
import type { Model } from "./model.js";
import { withSpan } from "./o11y/span.js";
import { debounce } from "./package-patches/just-debounce.js";
import { modeChangeBadge } from "./repository/mode-change.js";
import type { AbstractRepository } from "./repository/repository-class/AbstractRepository.js";
import type { ResourceModes } from "./repository/Resource.js";
import type { SourceControlResourceGroupUI } from "./ui/source-control.js";
import * as config from "./util/config.js";
import { dispose as disposeHelper } from "./util/disposals.js";
import { anyEvent, filterEvent, fireEvent } from "./util/events.js";
import { isExpectedError } from "./util/is-expected-error.js";

type DecorationResolvers = PromiseWithResolvers<FileDecoration | undefined>;

class GitIgnoreDecorationProvider implements FileDecorationProvider {
    static #Decoration: FileDecoration = { color: new ThemeColor("gitDecoration.ignoredResourceForeground") };

    readonly onDidChangeFileDecorations: Event<undefined>;
    #queue = new Map<
        string,
        { repository: AbstractRepository; queue: Map<string, DecorationResolvers> }
    >();
    #disposables: Disposable[] = [];
    #model: Model;

    constructor(model: Model) {
        this.#model = model;
        const sources = anyEvent<TextDocument | AbstractRepository>(
            filterEvent(workspace.onDidSaveTextDocument, e => /\.gitignore$|\.git\/info\/exclude$/.test(e.uri.path)),
            this.#model.onDidOpenRepository,
            this.#model.onDidCloseRepository,
        );
        this.onDidChangeFileDecorations = fireEvent(listener => sources(() => void listener(undefined)));

        this.#disposables.push(window.registerFileDecorationProvider(this));
    }

    async provideFileDecoration(uri: Uri): Promise<FileDecoration | undefined> {
        const repository = this.#model.getRepository(uri);

        if (!repository) {
            return;
        }

        let queueItem = this.#queue.get(repository.root);

        if (!queueItem) {
            queueItem = { queue: new Map<string, DecorationResolvers>(), repository };
            this.#queue.set(repository.root, queueItem);
        }

        let resolvers = queueItem.queue.get(uri.fsPath);

        if (!resolvers) {
            resolvers = Promise.withResolvers<FileDecoration | undefined>();
            queueItem.queue.set(uri.fsPath, resolvers);
            this.#checkIgnoreSoon();
        }

        return await resolvers.promise;
    }

    #checkIgnoreSoon = debounce(() => {
        const queue = new Map(this.#queue.entries());
        this.#queue.clear();

        for (const [, item] of queue) {
            const paths = [...item.queue.keys()];

            // VSCode asks for each file separately, so it is the batch that starts a trace.
            withSpan({
                name: "decorations.check_ignore",
                attributes: { "decorations.file_count": paths.length },
                origins: [],
                run: () => item.repository.checkIgnore(paths),
            }).then(ignoreSet => {
                for (const [path, resolvers] of item.queue.entries()) {
                    resolvers.resolve(ignoreSet.has(path) ? GitIgnoreDecorationProvider.#Decoration : undefined);
                }
            }, err => {
                if (!isExpectedError(err, GitError, e => e.gitErrorCode === GitErrorCodes.IsInSubmodule)) {
                    // TODO This is logged into oblivion
                    console.error(err);
                }

                for (const [, resolvers] of item.queue.entries()) {
                    resolvers.reject(err);
                }
            });
        }
    }, 500);

    dispose(): void {
        this.#disposables.forEach(d => void d.dispose());
        this.#queue.clear();
    }
}

function collectDecorationData(group: SourceControlResourceGroupUI, bucket: Map<string, FileDecoration>): void {
    for (const r of group.latestResourceStates()) {
        const decoration = r.state.resourceDecoration;

        if (decoration) {
            // not deleted and has a decoration
            bucket.set(r.state.original.toString(), decoration);

            if (r.state.type === Status.INDEX_RENAMED) {
                bucket.set(r.state.resourceUri.toString(), decoration);
            }
        }
    }
}

function decorationsEqual(a: FileDecoration, b: FileDecoration): boolean {
    return a.badge === b.badge
        && a.tooltip === b.tooltip
        && a.propagate === b.propagate
        && a.color?.id === b.color?.id;
}

/** The URIs whose decoration differs between `previous` and `next`, keyed by URI string. */
function changedUris(previous: Map<string, FileDecoration>, next: Map<string, FileDecoration>): Uri[] {
    const changed: Uri[] = [];
    for (const [uri, decoration] of next) {
        const before = previous.get(uri);
        if (before === undefined || !decorationsEqual(before, decoration)) {
            changed.push(Uri.parse(uri, true));
        }
    }
    for (const uri of previous.keys()) {
        if (!next.has(uri)) {
            changed.push(Uri.parse(uri, true));
        }
    }
    return changed;
}

class GitDecorationProvider implements FileDecorationProvider {
    static #SubmoduleDecorationData: FileDecoration = {
        badge: "S",
        color: new ThemeColor("gitDecoration.submoduleResourceForeground"),
        tooltip: "Submodule",
    };

    readonly #onDidChangeDecorationsEmitter = new EventEmitter<Uri[]>();
    readonly onDidChangeFileDecorations: Event<Uri[]> = this.#onDidChangeDecorationsEmitter.event;

    #disposables: Disposable[] = [];
    #decorations = new Map<string, FileDecoration>();
    #repository: AbstractRepository;

    constructor(repository: AbstractRepository) {
        this.#repository = repository;
        this.#disposables.push(
            window.registerFileDecorationProvider(this),
            this.#repository.onDidChangeStatus(this.#onDidGitStatusChange, this),
        );
    }

    #onDidGitStatusChange(): void {
        const newDecorations = new Map<string, FileDecoration>();

        this.#collectSubmoduleDecorationData(newDecorations);
        collectDecorationData(this.#repository.sourceControlUI.stagedGroup, newDecorations);
        collectDecorationData(this.#repository.sourceControlUI.untrackedGroup, newDecorations);
        collectDecorationData(this.#repository.sourceControlUI.trackedGroup, newDecorations);
        collectDecorationData(this.#repository.sourceControlUI.mergeGroup, newDecorations);

        const changed = changedUris(this.#decorations, newDecorations);
        this.#decorations = newDecorations;
        if (changed.length > 0) {
            this.#onDidChangeDecorationsEmitter.fire(changed);
        }
    }

    #collectSubmoduleDecorationData(bucket: Map<string, FileDecoration>): void {
        for (const submodule of this.#repository.submodules) {
            bucket.set(
                Uri.file(path.join(this.#repository.root, submodule.path)).toString(),
                GitDecorationProvider.#SubmoduleDecorationData,
            );
        }
    }

    provideFileDecoration(uri: Uri): FileDecoration | undefined {
        return this.#decorations.get(uri.toString());
    }

    dispose(): void {
        this.#disposables.forEach(d => void d.dispose());
    }
}

/**
 * Badges a file whose mode changed between HEAD and the working tree, e.g. `+x`. It is a provider of its own because
 * a provider gives each file one badge, and VSCode joins the badges of every provider (`M, +x`).
 */
class GitModeDecorationProvider implements FileDecorationProvider {
    readonly #onDidChangeDecorationsEmitter = new EventEmitter<Uri[]>();
    readonly onDidChangeFileDecorations: Event<Uri[]> = this.#onDidChangeDecorationsEmitter.event;

    #disposables: Disposable[] = [];
    #decorations = new Map<string, FileDecoration>();
    #repository: AbstractRepository;

    constructor(repository: AbstractRepository) {
        this.#repository = repository;
        this.#disposables.push(
            window.registerFileDecorationProvider(this),
            this.#repository.onDidChangeStatus(this.#onDidGitStatusChange, this),
        );
    }

    #onDidGitStatusChange(): void {
        const { stagedGroup, trackedGroup } = this.#repository.sourceControlUI;

        // The staged change runs from HEAD to the index, and the unstaged one from the index to the working tree.
        const modes = new Map<string, ResourceModes>();
        for (const resource of stagedGroup.latestResourceStates()) {
            if (resource.state.modes) {
                modes.set(resource.state.resourceUri.toString(), resource.state.modes);
            }
        }
        for (const resource of trackedGroup.latestResourceStates()) {
            if (resource.state.modes) {
                const uri = resource.state.resourceUri.toString();
                const original = modes.get(uri)?.original ?? resource.state.modes.original;
                modes.set(uri, { modified: resource.state.modes.modified, original });
            }
        }

        const newDecorations = new Map<string, FileDecoration>();
        for (const [uri, change] of modes) {
            const badge = modeChangeBadge(change);
            if (badge !== undefined) {
                newDecorations.set(
                    uri,
                    new FileDecoration(badge, i18n.Translations.modeChange(change)),
                );
            }
        }

        const changed = changedUris(this.#decorations, newDecorations);
        this.#decorations = newDecorations;
        if (changed.length > 0) {
            this.#onDidChangeDecorationsEmitter.fire(changed);
        }
    }

    provideFileDecoration(uri: Uri): FileDecoration | undefined {
        return this.#decorations.get(uri.toString());
    }

    dispose(): void {
        this.#disposables.forEach(d => void d.dispose());
    }
}

export function addDecorations(model: Model): Disposable {
    const disposables: Disposable[] = [
        new GitIgnoreDecorationProvider(model),
    ];
    const modelDisposables: Disposable[] = [];
    const providers = new Map<AbstractRepository, Disposable>();

    const onEnablementChange = filterEvent(
        config.onDidChange,
        e => config.decorationsEnabled.affected(e),
    );

    function onDidCloseRepository(repository: AbstractRepository): void {
        const provider = providers.get(repository);

        if (provider) {
            provider.dispose();
            providers.delete(repository);
        }
    }

    function onDidOpenRepository(repository: AbstractRepository): void {
        // VSCode lists the badge of the provider registered last first, so the status badge has to be registered last.
        const modeProvider = new GitModeDecorationProvider(repository);
        providers.set(repository, Disposable.from(modeProvider, new GitDecorationProvider(repository)));
    }

    function enable(): void {
        modelDisposables.push(model.onDidOpenRepository(onDidOpenRepository));
        modelDisposables.push(model.onDidCloseRepository(onDidCloseRepository));
        model.repositories.forEach(onDidOpenRepository);
    }

    function disable(): void {
        disposeHelper(modelDisposables);
        modelDisposables.length = 0;
        providers.forEach(value => void value.dispose());
        providers.clear();
    }

    function update(): void {
        const enabled = config.decorationsEnabled();

        if (enabled) {
            enable();
        } else {
            disable();
        }
    }

    disposables.push(onEnablementChange(update));

    update();

    return {
        dispose(): void {
            disable();
            disposeHelper(disposables);
            disposables.length = 0;
        },
    };
}
