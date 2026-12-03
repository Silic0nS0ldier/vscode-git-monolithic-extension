import type { TelemetryReporter } from "@vscode/extension-telemetry";
import { inspect } from "node:util";
import {
    commands,
    type MessageOptions,
    type OutputChannel,
    type SourceControl,
    type SourceControlResourceGroup,
    Uri,
    window,
    workspace,
} from "vscode";
import { GitErrorCodes } from "../api/git.js";
import { GitError } from "../git/error.js";
import * as i18n from "../i18n/mod.js";
import type { Model } from "../model.js";
import { error } from "../o11y/log.js";
import type { AbstractRepository } from "../repository/repository-class/AbstractRepository.js";
import type { CommandErrorOutputTextDocumentContentProvider, ScmCommandOptions } from "./helpers.js";

// TODO Remove argument injection logic, it complicates code and hides potential errors
export function createCommand(
    model: Model,
    telemetryReporter: TelemetryReporter,
    outputChannel: OutputChannel,
    commandErrors: CommandErrorOutputTextDocumentContentProvider,
    id: string,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- See the TODO on `ScmCommand.method`.
    method: Function,
    options: ScmCommandOptions,
): (...args: unknown[]) => Promise<unknown> {
    const result = (...args: unknown[]): Promise<unknown> => {
        let result: Promise<unknown>;

        if (!options.repository) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-call
            result = Promise.resolve(method(...args));
        } else {
            // try to guess the repository based on the first argument
            const repository = isRepositoryHint(args[0]) ? model.getRepository(args[0]) : undefined;
            let repositoryPromise: Promise<AbstractRepository | undefined>;

            if (repository) {
                repositoryPromise = Promise.resolve(repository);
            } else if (model.repositories.length === 1) {
                repositoryPromise = Promise.resolve(model.repositories[0]);
            } else {
                repositoryPromise = model.pickRepository();
            }

            result = repositoryPromise.then(repository => {
                if (!repository) {
                    return Promise.resolve();
                }

                // eslint-disable-next-line @typescript-eslint/no-unsafe-call
                return Promise.resolve(method(repository, ...args.slice(1)));
            });
        }

        /* __GDPR__
			"git.command" : {
				"command" : { "classification": "SystemMetaData", "purpose": "FeatureInsight" }
			}
		*/
        telemetryReporter.sendTelemetryEvent("git.command", { command: id });

        return result.catch(err => handleError(err, outputChannel, commandErrors));
    };

    return result;
}

function isRepositoryHint(arg: unknown): arg is SourceControl | SourceControlResourceGroup | string | Uri {
    if (typeof arg === "string" || arg instanceof Uri) {
        return true;
    }
    // Interfaces can't be checked with `instanceof`, so match a distinguishing member. A false positive is harmless as
    // `getRepository` matches these by identity.
    return typeof arg === "object" && arg !== null && ("inputBox" in arg || "resourceStates" in arg);
}

async function handleError(
    rawErr: unknown,
    outputChannel: OutputChannel,
    commandErrors: CommandErrorOutputTextDocumentContentProvider,
): Promise<void> {
    const err = rawErr instanceof Error
        ? rawErr
        : new Error("Error running command", { cause: rawErr as Error });

    error(inspect(err));

    const options: MessageOptions = {
        modal: true,
    };
    let message = i18n.Translations.fallthroughError();
    let type: "error" | "warning" = "error";
    const choices = new Map<string, () => void>();

    if (err instanceof GitError) {
        const openOutputChannelChoice = i18n.Translations.openGitLog();
        choices.set(openOutputChannelChoice, () => outputChannel.show());

        if (err.stderr) {
            const showCommandOutputChoice = i18n.Translations.showCommandOutput();
            choices.set(showCommandOutputChoice, () => {
                const timestamp = new Date().getTime();
                // TODO Hard coded URL may break in the future
                const uri = Uri.parse(`gitm-output:/git-error-${timestamp}`);

                let command = "git";

                if (err.gitArgs) {
                    command = `${command} ${err.gitArgs.join(" ")}`;
                } else if (err.gitCommand) {
                    command = `${command} ${err.gitCommand}`;
                }

                commandErrors.set(uri, `> ${command}\n${err.stderr}`);

                (async () => {
                    try {
                        const doc = await workspace.openTextDocument(uri);
                        await window.showTextDocument(doc);
                    } finally {
                        commandErrors.delete(uri);
                    }
                })().catch(err => error(`Failure showing command output: ${inspect(err)}`));
            });
        }

        switch (err.gitErrorCode) {
            case GitErrorCodes.DirtyWorkTree:
                message = i18n.Translations.cleanRepo();
                break;
            case GitErrorCodes.PushRejected:
                message = i18n.Translations.cantPush();
                break;
            case GitErrorCodes.Conflict:
                message = i18n.Translations.mergeConflicts();
                type = "warning";
                options.modal = false;
                break;
            case GitErrorCodes.StashConflict:
                message = i18n.Translations.stashMergeConflicts();
                type = "warning";
                options.modal = false;
                break;
            case GitErrorCodes.AuthenticationFailed: {
                const regex = /Authentication failed for '(.*)'/i;
                const match = regex.exec(err.stderr || String(err));
                message = i18n.Translations.authFailed(match?.[1]);
                break;
            }
            case GitErrorCodes.IdentityUnknown:
                message = i18n.Translations.missingUserInfo();
                choices.set(
                    i18n.Translations.learnMore(),
                    () =>
                        void commands.executeCommand(
                            "vscode.open",
                            Uri.parse("https://git-scm.com/book/en/v2/Getting-Started-First-Time-Git-Setup"),
                        ),
                );
                break;
            default: {
                const hint: string | undefined = (err.stderr || err.message || String(err))
                    .replace(/^error: /mi, "")
                    // TODO Ideally we don't target specific tools like Husky
                    .replace(/^> husky.*$/mi, "")
                    .split(/[\r\n]/)
                    .filter((line: string) => !!line)[0];

                message = i18n.Translations.gitError(hint);
                break;
            }
        }
    }

    const allChoices = Array.from(choices.keys());
    const result = type === "error"
        ? await window.showErrorMessage(message, options, ...allChoices)
        : await window.showWarningMessage(message, options, ...allChoices);

    if (result) {
        const resultFn = choices.get(result);

        if (resultFn) {
            resultFn();
        }
    }
}
