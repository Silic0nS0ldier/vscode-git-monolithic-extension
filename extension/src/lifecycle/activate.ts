import type { TelemetryReporter } from "@vscode/extension-telemetry";
import type { PersistentCLIContext } from "monolithic-git-interop/cli";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout } from "node:timers/promises";
import { inspect } from "node:util";
import {
    commands,
    Disposable,
    env,
    type ExtensionContext,
    languages,
    type OutputChannel,
    Uri,
    version as vscodeVersion,
    window,
    workspace,
    type WorkspaceFolder,
} from "vscode";
import { Askpass } from "../askpass.js";
import { commandSpanName } from "../commands/helpers.js";
import * as showOutput from "../commands/implementations/show-output.js";
import { registerCommands } from "../commands/register.js";
import { addDecorations } from "../decorationProvider.js";
import { GitFileSystemProvider } from "../fileSystemProvider.js";
import { Git } from "../git.js";
import { findGit, type IGit } from "../git/find.js";
import { optionalLocksDisabled } from "../git/optional-locks.js";
import * as i18n from "../i18n/mod.js";
import { Model } from "../model.js";
import { setCallsiteFilter } from "../o11y/callsite.js";
import {
    error,
    info,
    setFileOutput,
    setOutputChannel,
    unsetFileOutput,
    unsetOutputChannel,
    warn,
} from "../o11y/log.js";
import { createObservabilitySession } from "../o11y/otel.js";
import { setSpanFileOutput, unsetSpanFileOutput } from "../o11y/span-file.js";
import { span, withSpan } from "../o11y/span.js";
import { GitProtocolHandler } from "../protocolHandler.js";
import { registerTerminalEnvironmentManager } from "../terminal.js";
import { createTimelineProvider } from "../timeline/provider.js";
import { createInlayHintsProvider } from "../ui/inlay-hints-provider.js";
import * as config from "../util/config.js";
import { filterEvent } from "../util/events.js";
import { hasDotGit } from "../util/has-dot-git.js";
import { isExpectedError } from "../util/is-expected-error.js";
import { deactivateTasks } from "./deactivate.js";
import { watchLogFilter } from "./log-filter.js";

export async function activate(context: ExtensionContext): Promise<void> {
    // TODO Many parts of the extension reference this `outputChannel` instance, need to be mindful that noting uses it after disposal.
    const outputChannel = window.createOutputChannel("Git Monolithic", { log: true });
    setOutputChannel(outputChannel);
    const packageJson = context.extension.packageJSON as {
        readonly name?: unknown;
        readonly version?: unknown;
    };
    const sessionOptions = {
        serviceName: typeof packageJson.name === "string" ? packageJson.name : undefined,
        serviceVersion: typeof packageJson.version === "string" ? packageJson.version : undefined,
    };
    const session = createObservabilitySession(sessionOptions);
    const fileObservabilityDirectory = path.join(context.logUri.fsPath, "otel");
    const updateFileObservability = async (enabled: boolean): Promise<void> => {
        if (enabled) {
            const results = await Promise.allSettled([
                setFileOutput(fileObservabilityDirectory, session),
                setSpanFileOutput(fileObservabilityDirectory, session),
            ]);
            if (results[0].status === "rejected") {
                warn(`Log file persistence is unavailable; exception=${inspect(results[0].reason)}`);
            }
            if (results[1].status === "rejected") {
                warn(`Span file persistence is unavailable; exception=${inspect(results[1].reason)}`);
            }
        } else {
            const results = await Promise.allSettled([unsetFileOutput(), unsetSpanFileOutput()]);
            if (results[0].status === "rejected") {
                warn(`Stopping log file persistence failed; exception=${inspect(results[0].reason)}`);
            }
            if (results[1].status === "rejected") {
                warn(`Stopping span file persistence failed; exception=${inspect(results[1].reason)}`);
            }
        }
    };
    await updateFileObservability(config.fileObservability());

    const disposables: Disposable[] = [];
    context.subscriptions.push(
        new Disposable(() => {
            Disposable.from(...disposables).dispose();
            unsetOutputChannel();
            setCallsiteFilter(undefined);
        }),
    );
    disposables.push(config.watchChanges(), watchLogFilter());
    let fileObservabilityQueue = Promise.resolve();
    filterEvent(config.onDidChange, config.fileObservability.affected)(
        () => {
            const previous = fileObservabilityQueue;
            fileObservabilityQueue = (async () => {
                await previous;
                await updateFileObservability(config.fileObservability());
            })();
        },
        null,
        disposables,
    );

    info("Monolithic Git for VSCode is starting...");

    const showOutputCommand = showOutput.createCommand(outputChannel);
    commands.registerCommand(
        showOutputCommand.commandId,
        () =>
            withSpan({
                name: commandSpanName(showOutputCommand.commandId),
                run: () => showOutputCommand.method(),
            }),
    );
    disposables.push(outputChannel);

    // Repoter disabled, for now
    // const { name, version, aiKey } = require('../package.json') as { name: string, version: string, aiKey: string };
    // const telemetryReporter = new TelemetryReporter(name, version, aiKey);
    const telemetryReporter = new Proxy<TelemetryReporter>({} as TelemetryReporter, {
        get() {
            return () => {};
        },
    });

    // TODO Recommend user disables built-in Git extension if repository is massive
    let extensionEnablementState: boolean = config.enabled() && !config.builtinGitEnabled();

    // Serialize config change processing to prevent race conditions
    let configChangeQueue = Promise.resolve();

    const onConfigChange = filterEvent(
        config.onDidChange,
        e => config.affected(e) || config.builtinGitEnabled.affected(e),
    );
    onConfigChange(() => {
        const lastQueue = configChangeQueue;
        async function handleConfigChange() {
            // Wait for previous task to complete
            await lastQueue.catch(() => {/* Ignore errors from previous task */});

            try {
                const newState = config.enabled() && !config.builtinGitEnabled();

                if (newState === extensionEnablementState) {
                    return;
                }

                extensionEnablementState = newState;

                if (extensionEnablementState) {
                    info("Config changed, activating Git Monolithic extension...");
                    await enableExtension(context, outputChannel, telemetryReporter);
                } else {
                    info("Config changed, deactivating Git Monolithic extension...");
                    disableExtension();
                }
            } catch (err) {
                error(`Failed to process config change: ${inspect(err)}`);
            }

            // Running of disposals does not handle async tasks and behaviour around errors is unknown
            // To reduce the risk of incomplete disposals (which can prevent re-activation) we wait a few seconds
            await setTimeout(5000);
        }

        configChangeQueue = handleConfigChange();
    });

    if (extensionEnablementState) {
        info("Activating Git Monolithic extension...");
        await enableExtension(context, outputChannel, telemetryReporter);
    } else if (!config.enabled()) {
        warn("Git Monolithic is inactive because `git_monolithic.enabled` is false.");
    } else {
        warn(
            "Git Monolithic is inactive because VSCode's builtin git extension is enabled. "
                + "Set `git.enabled` to false to use Git Monolithic.",
        );
    }

    deactivateTasks.push(() => telemetryReporter.dispose());
    deactivateTasks.push(async () => {
        await fileObservabilityQueue;
        await updateFileObservability(false);
    });
    deactivateTasks.push(() => {
        disableExtension();
        return Promise.resolve();
    });
}

let extensionDisposable: Disposable | undefined;

async function enableExtension(
    context: ExtensionContext,
    outputChannel: OutputChannel,
    telemetryReporter: TelemetryReporter,
): Promise<void> {
    using enabling = await span({ name: "extension.enable" });
    try {
        const [model, modelDisposable] = await createModel(context, outputChannel, telemetryReporter);
        const inlayHintsProvider = createInlayHintsProvider(model);
        const fileInlayDisposable = languages.registerInlayHintsProvider(
            [{ scheme: "file" }, { scheme: "gitm" }],
            inlayHintsProvider,
        );

        extensionDisposable = Disposable.from(modelDisposable, fileInlayDisposable);
    } catch (err) {
        enabling.fail(err);
        if (!isExpectedError(err, Error, e => /Git installation not found/.test(e.message))) {
            throw err;
        }

        warn(inspect(err));

        commands.executeCommand("setContext", "git_monolithic.context.missing", true);
        warnAboutMissingGit().catch(err => warn(`Failure warning about missing Git; ex=${inspect(err)}`));
    }
}

function disableExtension(): void {
    extensionDisposable?.dispose();
    extensionDisposable = undefined;
}

async function createModel(
    context: ExtensionContext,
    outputChannel: OutputChannel,
    telemetryReporter: TelemetryReporter,
): Promise<[Model, Disposable]> {
    const disposables: Disposable[] = [];
    const pathValue = config.path();
    let pathHints = Array.isArray(pathValue) ? pathValue : pathValue ? [pathValue] : [];

    const { isTrusted } = workspace;

    if (!isTrusted && pathHints.length !== 0) {
        // Filter out any non-absolute paths
        pathHints = pathHints.filter(p => path.isAbsolute(p));
    }

    const persistentContext = (): PersistentCLIContext => ({
        env: process.env,
        timeout: config.commandTimeout(),
    });
    const gitInfo = await findGit(pathHints, persistentContext());
    info(i18n.Translations.usingGit(gitInfo.version, gitInfo.path));
    if (optionalLocksDisabled(process.env)) {
        info(i18n.Translations.optionalLocksDisabled());
    }

    const askpass = await Askpass.create();
    disposables.push(askpass);

    const environment = askpass.getEnv();
    disposables.push(registerTerminalEnvironmentManager(context, environment));

    const git = new Git({
        context: gitInfo.context,
        env: environment,
        gitPath: gitInfo.path,
        userAgent:
            `git/${gitInfo.version} (${os.version()} ${os.release()}; ${os.platform()} ${os.arch()}) vscode/${vscodeVersion} (${env.appName})`,
        version: gitInfo.version,
    });

    // A context is fixed once created, so a changed timeout takes a new one.
    let contextGeneration = 0;
    filterEvent(config.onDidChange, e => config.commandTimeout.affected(e))(
        async () => {
            const generation = ++contextGeneration;
            const newPersistentContext = persistentContext();
            try {
                const newContext = await gitInfo.recreateContext(newPersistentContext);
                // A later change may have been applied while this one was being created.
                if (generation === contextGeneration) {
                    git.replaceContext(newContext);
                    info(`Git commands now stop after ${newPersistentContext.timeout}ms`);
                }
            } catch (ex) {
                warn(`Keeping the previous git command timeout, as applying the new one failed; ex=${inspect(ex)}`);
            }
        },
        null,
        disposables,
    );

    const model = new Model(git, context.globalState);
    disposables.push(model);

    const onRepository = (): void =>
        void Promise.resolve(commands.executeCommand<unknown>(
            "setContext",
            "git_monolithic.context.openRepositoryCount",
            `${model.repositories.length}`,
        )).catch(err => warn(`Failure setting repository context; ex=${inspect(err)}`));
    model.onDidOpenRepository(onRepository, null, disposables);
    model.onDidCloseRepository(onRepository, null, disposables);
    onRepository();

    const disposeCommands = registerCommands(model, git, outputChannel, telemetryReporter);
    disposables.push(
        disposeCommands,
        // TODO This is a really funky pattern that relies on side effects
        // Find a better way
        new GitFileSystemProvider(model),
        addDecorations(model),
        new GitProtocolHandler(),
        createTimelineProvider(model, git, context.extensionUri),
    );

    checkGitVersion(gitInfo).catch(err => warn(`Failed to check Git version; ex=${inspect(err)}`));

    return [model, Disposable.from(...disposables)];
}

async function warnAboutMissingGit(): Promise<void> {
    const shouldIgnore = config.ignoreMissingGitWarning();

    if (shouldIgnore) {
        return;
    }

    if (!workspace.workspaceFolders) {
        return;
    }

    const areGitRepositories = await Promise.all(workspace.workspaceFolders.map(isGitRepository));

    if (areGitRepositories.every(isGitRepository => !isGitRepository)) {
        return;
    }

    const download = i18n.Translations.downloadGit();
    const neverShowAgain = i18n.Translations.neverShowAgain();
    const choice = await window.showWarningMessage(
        i18n.Translations.notFound(),
        download,
        neverShowAgain,
    );

    if (choice === download) {
        // TODO Address hard coded URL
        commands.executeCommand("vscode.open", Uri.parse("https://git-scm.com/"));
    } else if (choice === neverShowAgain) {
        await config.ignoreMissingGitWarning.update(true, true);
    }
}

async function isGitRepository(folder: WorkspaceFolder): Promise<boolean> {
    if (folder.uri.scheme !== "file") {
        return false;
    }

    return await hasDotGit(folder.uri.fsPath);
}

async function checkGitVersion(info: IGit): Promise<void> {
    await checkGitv1(info);

    if (process.platform === "win32") {
        await checkGitWindows(info);
    }
}

async function checkGitv1(info: IGit): Promise<void> {
    const shouldIgnore = config.ignoreLegacyWarning();

    if (shouldIgnore) {
        return;
    }

    if (!/^[01]/.test(info.version)) {
        return;
    }

    const update = i18n.Translations.updateGit();
    const neverShowAgain = i18n.Translations.neverShowAgain();

    const choice = await window.showWarningMessage(
        i18n.Translations.git20(info.version),
        update,
        neverShowAgain,
    );

    if (choice === update) {
        // TODO Repeated
        commands.executeCommand("vscode.open", Uri.parse("https://git-scm.com/"));
    } else if (choice === neverShowAgain) {
        await config.ignoreLegacyWarning.update(true, true);
    }
}

async function checkGitWindows(info: IGit): Promise<void> {
    if (!/^2\.(25|26)\./.test(info.version)) {
        return;
    }

    const shouldIgnore = config.ignoreWindowsGit27Warning();

    if (shouldIgnore) {
        return;
    }

    const update = i18n.Translations.updateGit();
    const neverShowAgain = i18n.Translations.neverShowAgain();
    const choice = await window.showWarningMessage(
        i18n.Translations.git2526(info.version),
        update,
        neverShowAgain,
    );

    if (choice === update) {
        // TODO Repeated
        commands.executeCommand("vscode.open", Uri.parse("https://git-scm.com/"));
    } else if (choice === neverShowAgain) {
        await config.ignoreWindowsGit27Warning.update(true, true);
    }
}
