import { setTimeout } from "node:timers/promises";
import { inspect } from "util";
import {
    type ConfigurationChangeEvent,
    ConfigurationTarget,
    Disposable,
    EventEmitter,
    type Memento,
    type MessageItem,
    Uri,
    window,
} from "vscode";
import { GitErrorCodes } from "./api/git.js";
import { GitError } from "./git/error.js";
import { hasInProgressOperation } from "./git/in-progress.js";
import type { UpstreamScope } from "./git/repository-class/fetch-targets.js";
import * as i18n from "./i18n/mod.js";
import { error } from "./o11y/log.js";
import { withSpan } from "./o11y/span.js";
import { Operation, type OperationOptions } from "./repository/Operations.js";
import type { AbstractRepository } from "./repository/repository-class/AbstractRepository.js";
import * as config from "./util/config.js";
import { eventToPromise, filterEvent, onceEvent } from "./util/events.js";

function isRemoteOperation(operation: OperationOptions): boolean {
    return operation === Operation.Pull || operation === Operation.Push || operation === Operation.Sync
        || operation === Operation.Fetch;
}

export class AutoFetcher {
    static #DidInformUser = "autofetch.didInformUser";

    #onDidChangeEmitter = new EventEmitter<boolean>();
    #onDidChange = this.#onDidChangeEmitter.event;

    #enabled: boolean = false;
    #scope: "default" | "all" | UpstreamScope = "default";
    get enabled(): boolean {
        return this.#enabled;
    }
    set enabled(enabled: boolean) {
        this.#enabled = enabled;
        this.#onDidChangeEmitter.fire(enabled);
    }

    #disposables: Disposable[] = [];

    #repository: AbstractRepository;
    #globalState: Memento;
    #dotGit: string;

    constructor(repository: AbstractRepository, globalState: Memento, dotGit: string) {
        this.#repository = repository;
        this.#globalState = globalState;
        this.#dotGit = dotGit;
        config.onDidChange(this.#onConfiguration, this, this.#disposables);
        this.#onConfiguration();

        const onGoodRemoteOperation = filterEvent(
            this.#repository.onDidRunOperation,
            ({ operation, error }) => !error && isRemoteOperation(operation),
        );
        const onFirstGoodRemoteOperation = onceEvent(onGoodRemoteOperation);
        onFirstGoodRemoteOperation(this.#onFirstGoodRemoteOperation, this, this.#disposables);
    }

    async #onFirstGoodRemoteOperation(): Promise<void> {
        const didInformUser = !this.#globalState.get<boolean>(AutoFetcher.#DidInformUser);

        if (this.enabled && !didInformUser) {
            this.#globalState.update(AutoFetcher.#DidInformUser, true);
        }

        const shouldInformUser = !this.enabled && didInformUser;

        if (!shouldInformUser) {
            return;
        }

        const yesMsg: MessageItem = { title: i18n.Translations.yes() };
        const noMsg: MessageItem = { isCloseAffordance: true, title: i18n.Translations.no() };
        const askLaterMsg: MessageItem = { title: i18n.Translations.askLater() };
        const result = await window.showInformationMessage(
            i18n.Translations.suggestAutoFetch(),
            yesMsg,
            noMsg,
            askLaterMsg,
        );

        if (result === askLaterMsg) {
            return;
        }

        if (result === yesMsg) {
            await config.autoFetch.update(true, ConfigurationTarget.Global, Uri.file(this.#repository.root));
        }

        this.#globalState.update(AutoFetcher.#DidInformUser, true);
    }

    #onConfiguration(e?: ConfigurationChangeEvent): void {
        if (e !== undefined && !config.autoFetch.affected(e)) {
            return;
        }

        switch (config.autoFetch(Uri.file(this.#repository.root))) {
            case true:
                this.#scope = "default";
                this.enable();
                break;
            case "all":
                this.#scope = "all";
                this.enable();
                break;
            case "tracked":
                this.#scope = "tracked";
                this.enable();
                break;
            case "mainAndCurrent":
                this.#scope = "mainAndCurrent";
                this.enable();
                break;
            case false:
            default:
                this.#scope = "default";
                this.disable();
                break;
        }
    }

    enable(): void {
        if (this.enabled) {
            return;
        }

        this.enabled = true;
        this.#run().catch(err => error(`Failure running auto-fetch on enablement: ${inspect(err)}`));
    }

    disable(): void {
        this.enabled = false;
    }

    async #run(): Promise<void> {
        while (this.enabled) {
            await this.#repository.whenIdleAndFocused();

            if (!this.enabled) {
                return;
            }

            if (!(await hasInProgressOperation(this.#dotGit))) {
                // This loop would otherwise stay in the span that enabled it.
                await withSpan({
                    name: "autofetch.run",
                    origins: [],
                    run: async span => {
                        try {
                            if (this.#scope === "all") {
                                await this.#repository.fetchAll();
                            } else if (this.#scope === "default") {
                                await this.#repository.fetchDefault({ silent: true });
                            } else {
                                await this.#repository.fetchUpstreams(this.#scope, { silent: true });
                            }
                        } catch (err) {
                            span.fail(err);
                            if (err instanceof GitError && err.gitErrorCode === GitErrorCodes.AuthenticationFailed) {
                                this.disable();
                            }
                        }
                    },
                });
            }

            if (!this.enabled) {
                return;
            }

            const period = config.autoFetchPeriod(Uri.file(this.#repository.root))
                * 1000;
            const timeout = setTimeout(period);
            const whenDisabled = eventToPromise(filterEvent(this.#onDidChange, enabled => !enabled));

            await Promise.race([timeout, whenDisabled]);
        }
    }

    dispose(): void {
        this.disable();
        this.#disposables.forEach(d => void d.dispose());
    }
}
