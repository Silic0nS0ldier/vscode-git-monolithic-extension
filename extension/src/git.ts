import { add as gitAdd } from "monolithic-git-interop/api/add/mod";
import { create as createBranch } from "monolithic-git-interop/api/branch/create";
import { hasAny as hasAnyBranch } from "monolithic-git-interop/api/branch/has-any";
import { size as objectSize } from "monolithic-git-interop/api/cat-file/size";
import { checkout as gitCheckout } from "monolithic-git-interop/api/checkout/mod";
import { newBranch as checkoutNewBranch } from "monolithic-git-interop/api/checkout/new-branch";
import { clean as gitClean } from "monolithic-git-interop/api/clean/mod";
import { readEffective as readConfigEffective } from "monolithic-git-interop/api/config/read";
import { write as writeConfig } from "monolithic-git-interop/api/config/write";
import { staged as stagedDiff, unstaged as unstagedDiff } from "monolithic-git-interop/api/diff/path";
import { fetch as gitFetch } from "monolithic-git-interop/api/fetch/mod";
import { branch as branchDetail } from "monolithic-git-interop/api/for-each-ref/branch";
import { list as listRefs, type RefKind } from "monolithic-git-interop/api/for-each-ref/list";
import { cherry } from "monolithic-git-interop/api/log/cherry";
import { lsFiles, type LsFilesEntry } from "monolithic-git-interop/api/ls-files/list";
import { lsTree, type LsTreeEntry } from "monolithic-git-interop/api/ls-tree/list";
import { mv as gitMv } from "monolithic-git-interop/api/mv/mod";
import { findTrackingBranches } from "monolithic-git-interop/api/repository/find-tracking-branches";
import { init } from "monolithic-git-interop/api/repository/init";
import { get as getRemotes } from "monolithic-git-interop/api/repository/remotes/get";
import { reset as gitReset } from "monolithic-git-interop/api/reset/mod";
import { resetPaths } from "monolithic-git-interop/api/reset/paths";
import { gitDir } from "monolithic-git-interop/api/rev-parse/git-dir";
import { showCdup } from "monolithic-git-interop/api/rev-parse/show-cdup";
import { showToplevel } from "monolithic-git-interop/api/rev-parse/show-toplevel";
import { rmCached } from "monolithic-git-interop/api/rm/cached";
import { rm as gitRm } from "monolithic-git-interop/api/rm/mod";
import { commit as showCommit, show } from "monolithic-git-interop/api/show";
import { list as listStashes } from "monolithic-git-interop/api/stash/list";
import { status, type StatusOptions, supportsStatus } from "monolithic-git-interop/api/status/mod";
import { type IFileStatus, tracked } from "monolithic-git-interop/api/status/tracked";
import {
    type HeadStatus,
    supportsTrackedWithBranch,
    trackedWithBranch,
} from "monolithic-git-interop/api/status/tracked-with-branch";
import { untracked } from "monolithic-git-interop/api/status/untracked";
import { update as updateSubmodules } from "monolithic-git-interop/api/submodule/update";
import { deleteRef as gitDeleteRef } from "monolithic-git-interop/api/update-ref/delete";
import type { CLIErrors, GitContext } from "monolithic-git-interop/cli";
import * as gitErrors from "monolithic-git-interop/errors";
import { unwrapOk } from "monolithic-git-interop/errors";
import type { AllServices } from "monolithic-git-interop/services";
import { createServices } from "monolithic-git-interop/services/nodejs";
import { isErr, isOk, type Result, unwrap } from "monolithic-git-interop/util/result";
import type * as cp from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { inspect } from "node:util";
import type { Progress } from "vscode";
import {
    type Branch,
    type CommitIdentity,
    type CommitOptions,
    ForcePushMode,
    type ForcePushModeOptions,
    GitErrorCodes,
    type Ref,
    RefType,
    type RefTypeOptions,
    type Remote,
} from "./api/git.js";
import type { Commit } from "./git/Commit.js";
import { getGitErrorCode, GitError } from "./git/error.js";
import { exec, type IExecutionResult } from "./git/exec.js";
import { cliEnv } from "./git/git-class/cli-env.js";
import { internalExec } from "./git/git-class/internal-exec.js";
import { internalSpawn } from "./git/git-class/internal-spawn.js";
import { sanitizePath } from "./git/helpers.js";
import { hasInProgressOperation } from "./git/in-progress.js";
import { parseGitmodules } from "./git/parseGitmodules.js";
import { upstreamFetchTargets, type UpstreamScope } from "./git/repository-class/fetch-targets.js";
import { getHEAD } from "./git/repository-class/get-head.js";
import {
    readWorkingTreeStatus,
    STATUS_CONFIG_KEYS,
    type UntrackedOutcome,
    type WorkingTreeStatus,
} from "./git/repository-class/working-tree-status.js";
import type { SpawnOptions } from "./git/SpawnOptions.js";
import type { Stash } from "./git/Stash.js";
import type { Submodule } from "./git/Submodule.js";
import { error, info } from "./o11y/log.js";
import { spanOutput } from "./o11y/span-output.js";
import { span } from "./o11y/span.js";
import { createCachedLookup } from "./util/cached-lookup.js";
import { isExpectedError } from "./util/is-expected-error.js";

interface MutableRemote extends Remote {
    fetchUrl?: string;
    pushUrl?: string;
    isReadOnly: boolean;
}

interface IGitOptions {
    gitPath: string;
    userAgent: string;
    version: string;
    context: GitContext;
    env?: { [key: string]: string };
}

const REF_TYPES: Record<RefKind, RefTypeOptions> = {
    "head": RefType.Head,
    "remote-head": RefType.RemoteHead,
    "tag": RefType.Tag,
};

const REF_NAMESPACES: Record<RefTypeOptions, string> = {
    Head: "refs/heads",
    RemoteHead: "refs/remotes",
    Tag: "refs/tags",
};

/** What to list. Neither given, heads, remotes and tags are all listed. */
type RefScope =
    | { readonly namespace?: RefTypeOptions; readonly glob?: never }
    | { readonly glob?: string; readonly namespace?: never };

export type RefQuery = RefScope & {
    readonly sort?: "alphabetically" | "committerdate";
    readonly contains?: string;
    readonly pointsAt?: string;
    readonly count?: number;
};

interface ICloneOptions {
    readonly parentPath: string;
    readonly progress: Progress<{ increment: number }>;
    readonly recursive?: boolean;
}

/** `git clone --progress` stages, each as `[pattern, offset, weight]` towards an overall percentage. */
const CLONE_PROGRESS_STAGES: readonly (readonly [RegExp, number, number])[] = [
    [/Counting objects:\s*(\d+)%/i, 0, 0.1],
    [/Compressing objects:\s*(\d+)%/i, 10, 0.1],
    [/Receiving objects:\s*(\d+)%/i, 20, 0.4],
    [/Resolving deltas:\s*(\d+)%/i, 60, 0.4],
];

export class Git {
    readonly path: string;
    readonly userAgent: string;
    readonly version: string;
    #context: GitContext;
    readonly #services: AllServices;
    #env: { [key: string]: string };

    // This is deliberately leaked to help migrate to new library
    // TODO Remove once all consumers have migrated off using the `Repository` class directly.
    get _context(): GitContext {
        return this.#context;
    }

    /** Extension-owned environment additions, chiefly the askpass wiring. */
    get env(): { readonly [key: string]: string } {
        return this.#env;
    }

    constructor(options: IGitOptions) {
        this.path = options.gitPath;
        this.version = options.version;
        this.userAgent = options.userAgent;
        this.#context = options.context;
        this.#services = createServices(msg => info(msg));
        this.#env = options.env || {};
    }

    /** Swaps in a context for later invocations, such as one created with a new timeout. */
    replaceContext(context: GitContext): void {
        this.#context = context;
    }

    open(repository: string, dotGit: string): Repository {
        return new Repository(this, repository, dotGit);
    }

    async init(repository: string): Promise<void> {
        return unwrapOk(await init(this.#context, repository));
    }

    async clone(url: string, options: ICloneOptions, abortSignal?: AbortSignal): Promise<string> {
        const baseFolderName = decodeURI(url).replace(/\/+$/, "").replace(/^.*[/\\]/, "").replace(/\.git$/, "")
            || "repository";

        // Ensure the parent exists first
        await fs.mkdir(options.parentPath, { recursive: true });

        // Reserve a non-colliding folder name by atomically creating the candidate directory.
        let folderPath = "";
        for (let attempt = 0; attempt < 20; attempt++) {
            const candidate = attempt === 0
                ? baseFolderName
                : `${baseFolderName}-${attempt}`;
            folderPath = path.join(options.parentPath, candidate);
            try {
                await fs.mkdir(folderPath);
                break;
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code !== "EEXIST" || attempt === 19) {
                    throw err;
                }
            }
        }

        const onSpawn = (child: cp.ChildProcess): void => {
            if (!child.stderr) {
                return;
            }

            let totalProgress = 0;
            let previousProgress = 0;

            const onLine = (line: string): void => {
                // TODO Handle unchecked index access (deferred as currently misses silently degrade to `undefined`)
                for (const [regex, offset, weight] of CLONE_PROGRESS_STAGES) {
                    const match = regex.exec(line) as [unknown, string] | null;
                    if (match) {
                        totalProgress = offset + Math.floor(parseInt(match[1]) * weight);
                        break;
                    }
                }

                if (totalProgress !== previousProgress) {
                    options.progress.report({ increment: totalProgress - previousProgress });
                    previousProgress = totalProgress;
                }
            };

            // `git clone --progress` uses bare `\r` (no `\n`) to redraw the
            // "Receiving objects" and "Resolving deltas" progress lines in
            // place, so we split on any of `\r\n`, `\r`, or `\n`.
            child.stderr.setEncoding("utf8");
            let buffer = "";
            child.stderr.on("data", (chunk: string) => {
                buffer += chunk;
                const parts = buffer.split(/\r\n|[\r\n]/);
                buffer = parts.pop() ?? "";
                for (const line of parts) if (line.length > 0) onLine(line);
            });
            child.stderr.on("end", () => {
                if (buffer.length > 0) onLine(buffer);
            });
        };

        try {
            const command = ["clone", url.includes(" ") ? encodeURI(url) : url, folderPath, "--progress"];
            if (options.recursive) {
                command.push("--recursive");
            }
            await this.exec(options.parentPath, command, {
                abortSignal,
                env: { "GIT_HTTP_USER_AGENT": this.userAgent },
                onSpawn,
            });
        } catch (err) {
            // Best-effort cleanup of the directory we reserved.
            // If clone failed without cleaning up, we leave it for investigation.
            try {
                await fs.rmdir(folderPath);
            } catch {
                // Swallow: surfacing this would mask the real clone failure.
            }

            if (err instanceof GitError && err.stderr) {
                err.stderr = err.stderr.replace(/^Cloning.+$/m, "").trim();
                err.stderr = err.stderr.replace(/^ERROR:\s+/, "").trim();
            }

            throw err;
        }

        return folderPath;
    }

    async getRepositoryRoot(repositoryPath: string): Promise<string> {
        return unwrapOk(await showToplevel(this.#context, repositoryPath, this.#services));
    }

    async getRepositoryDotGit(repositoryPath: string): Promise<string> {
        return unwrapOk(await gitDir(this.#context, repositoryPath));
    }

    /** Empty at the top of a work tree, and wherever there is no work tree at all. */
    async getPathToWorkTreeRoot(repositoryPath: string): Promise<string> {
        return unwrapOk(await showCdup(this.#context, repositoryPath));
    }

    async exec(cwd: string, args: string[], options: SpawnOptions = {}): Promise<IExecutionResult<string>> {
        return await this.#exec(args, { cwd, ...options, log_mode: "buffer" });
    }

    stream(cwd: string, args: string[], options: SpawnOptions = {}): cp.ChildProcess {
        return internalSpawn(this.path, this.#env, args, { cwd, ...options, log_mode: "stream" });
    }

    async #exec(args: string[], options: SpawnOptions): Promise<IExecutionResult<string>> {
        return internalExec(this.path, this.#env, args, options);
    }
}

interface PullOptions {
    unshallow?: boolean;
    tags?: boolean;
    readonly abortSignal?: AbortSignal;
}

let runCounter = 0;

/** Throws what `this.exec` would have for the same failure. */
function throwOnCliError(result: Result<void, CLIErrors>, gitCommand: string): void {
    if (isOk(result)) {
        return;
    }

    const error = unwrap(result);

    if (error.type !== gitErrors.ERROR_NON_ZERO_EXIT) {
        throw error._error;
    }

    const { args, exitCode, stderr, stdout } = error.cause;
    throw new GitError({
        exitCode: exitCode ?? undefined,
        gitArgs: [...args],
        gitCommand,
        gitErrorCode: getGitErrorCode(stderr),
        message: "Failed to execute git",
        stderr,
        stdout,
    });
}

// TODO All logic here needs to be split across the following locations;
// - extension/src/repository/repository-class/mod.ts (business logic)
// - monolithic-git-interop (git interactions)
export class Repository {
    #git: Git;
    #repositoryRoot: string;
    #statusConfig = createCachedLookup(() => this.#readConfig(STATUS_CONFIG_KEYS));
    constructor(
        git: Git,
        repositoryRoot: string,
        readonly dotGit: string,
    ) {
        this.#git = git;
        this.#repositoryRoot = repositoryRoot;
    }

    get git(): Git {
        return this.#git;
    }

    get root(): string {
        return this.#repositoryRoot;
    }

    async exec(args: string[], options: SpawnOptions = {}): Promise<IExecutionResult<string>> {
        return await this.git.exec(this.#repositoryRoot, args, options);
    }

    stream(args: string[], options: SpawnOptions = {}): cp.ChildProcess {
        return this.git.stream(this.#repositoryRoot, args, options);
    }

    async buffer(object: string): Promise<Buffer> {
        const result = await show(this.#git._context, this.#repositoryRoot, object);

        if (isErr(result)) {
            const err = unwrap(result);
            const details = err.type === gitErrors.ERROR_NON_ZERO_EXIT ? err.cause : undefined;
            const gitError = new GitError({
                exitCode: details?.exitCode ?? undefined,
                message: "Could not show object.",
                stderr: details?.stderr,
            });
            error(`Failed to get object ${object}: ${inspect(err)}`);
            throw gitError;
        }

        return unwrap(result);
    }

    async getObjectDetails(treeish: string, path: string): Promise<{ mode: string; object: string; size: number }> {
        if (!treeish) { // index
            const [element] = await this.lsfiles(path);

            if (!element) {
                throw new GitError({ gitErrorCode: GitErrorCodes.UnknownPath, message: "Path not known by git" });
            }

            const { mode, object } = element;
            const size = unwrapOk(await objectSize(this.#git._context, this.#repositoryRoot, object));

            return { mode, object, size };
        }

        const [element] = await this.lstree(treeish, path);

        if (!element) {
            throw new GitError({ gitErrorCode: GitErrorCodes.UnknownPath, message: "Path not known by git" });
        }

        const { mode, object, size } = element;
        return { mode, object, size: parseInt(size) };
    }

    async lstree(treeish: string, path: string): Promise<LsTreeEntry[]> {
        return unwrapOk(await lsTree(this.#git._context, this.#repositoryRoot, treeish, sanitizePath(path)));
    }

    async lsfiles(path: string): Promise<LsFilesEntry[]> {
        return unwrapOk(await lsFiles(this.#git._context, this.#repositoryRoot, sanitizePath(path)));
    }

    async diffWithHEAD(path: string): Promise<string> {
        return unwrapOk(await unstagedDiff(this.#git._context, this.#repositoryRoot, path));
    }

    async diffIndexWithHEAD(path: string): Promise<string> {
        return unwrapOk(await stagedDiff(this.#git._context, this.#repositoryRoot, path));
    }

    async add(paths: string[], opts?: { update?: boolean }): Promise<void> {
        const result = await gitAdd(this.#git._context, this.#repositoryRoot, paths, {
            env: cliEnv(this.git.env, "add"),
            update: opts?.update,
        });

        throwOnCliError(result, "add");
    }

    async rm(paths: string[]): Promise<void> {
        const result = await gitRm(this.#git._context, this.#repositoryRoot, paths, {
            env: cliEnv(this.git.env, "rm"),
        });

        throwOnCliError(result, "rm");
    }

    async #hashObject(path: string, data: string): Promise<string> {
        const invocId = `CMD_3_${runCounter++}`;
        using invocation = await span({
            name: "git.command",
            attributes: {
                "git.command.id": invocId,
            },
            ...spanOutput({
                start: `${invocId} >`,
                complete: completion => {
                    return `${invocId} < ${completion.status === "error" ? "FAILED" : "SUCCESS"}`;
                },
            }),
        });

        const child = this.stream(["hash-object", "--stdin", "-w", "--path", sanitizePath(path)], {
            stdio: [null, null, null],
        });
        invocation.setAttribute("git.command.executable", child.spawnfile);
        invocation.setAttribute("git.command.arguments", child.spawnargs.join(" "));
        if (!child.stdin) {
            throw new Error("stdin not available");
        }
        child.stdin.end(data, "utf8");

        const pid = child.pid;
        if (pid !== undefined) invocation.setAttribute("process.pid", pid);

        const result = await exec(child);

        if (isErr(result)) {
            const error = unwrap(result);
            invocation.fail(error);
            throw error;
        }

        const { exitCode, stdout } = unwrap(result);

        if (exitCode) {
            const error = new GitError({
                exitCode: exitCode,
                message: "Could not hash object.",
            });
            invocation.fail(error);
            throw error;
        }
        invocation.succeed();
        return stdout.toString("utf8");
    }

    async stage(path: string, data: string): Promise<void> {
        const hash = await this.#hashObject(path, data);

        const treeish = await this.getCommit("HEAD").then(() => "HEAD", () => "");
        let mode: string;
        let add: string = "";

        try {
            const details = await this.getObjectDetails(treeish, path);
            mode = details.mode;
        } catch (err) {
            if (!isExpectedError(err, GitError, e => e.gitErrorCode === GitErrorCodes.UnknownPath)) {
                throw err;
            }

            mode = "100644";
            add = "--add";
        }

        await this.exec(["update-index", add, "--cacheinfo", mode, hash, path]);
    }

    async checkout(
        treeish: string,
        paths: string[],
        opts: { track?: boolean; detached?: boolean } = {},
    ): Promise<void> {
        const result = await gitCheckout(this.#git._context, this.#repositoryRoot, treeish, paths, {
            detach: opts.detached,
            env: cliEnv(this.git.env, "checkout"),
            track: opts.track,
        });

        try {
            throwOnCliError(result, "checkout");
        } catch (err) {
            if (err instanceof GitError && /Please,? commit your changes or stash them/.test(err.stderr || "")) {
                err.gitErrorCode = GitErrorCodes.DirtyWorkTree;
                err.gitTreeish = treeish;
            }

            throw err;
        }
    }

    async commit(message: string | undefined, opts: CommitOptions = {}): Promise<void> {
        const args = ["commit", "--quiet", "--allow-empty-message"];

        if (opts.all) {
            args.push("--all");
        }

        if (opts.amend && message) {
            args.push("--amend");
        }

        if (opts.amend && !message) {
            args.push("--amend", "--no-edit");
        } else {
            args.push("--file", "-");
        }

        if (opts.signoff) {
            args.push("--signoff");
        }

        if (opts.signCommit) {
            args.push("-S");
        }

        if (opts.empty) {
            args.push("--allow-empty");
        }

        if (opts.noVerify) {
            args.push("--no-verify");
        }

        if (opts.requireUserConfig ?? true) {
            // Stops git from guessing at user/email
            args.splice(0, 0, "-c", "user.useConfigOnly=true");
        }

        args.splice(0, 0, ...identityConfigArgs(opts.identity));

        try {
            await this.exec(args, !opts.amend || message ? { input: message || "" } : {});
        } catch (commitErr) {
            this.#handleCommitError(commitErr);
        }
    }

    async rebaseAbort(): Promise<void> {
        await this.exec(["rebase", "--abort"]);
    }

    async rebaseContinue(identity?: CommitIdentity): Promise<void> {
        const args = [...identityConfigArgs(identity), "rebase", "--continue"];

        try {
            await this.exec(args);
        } catch (commitErr) {
            this.#handleCommitError(commitErr);
        }
    }

    #handleCommitError(commitErr: unknown): never {
        if (
            commitErr instanceof GitError && /not possible because you have unmerged files/.test(commitErr.stderr || "")
        ) {
            commitErr.gitErrorCode = GitErrorCodes.UnmergedChanges;
        }

        throw commitErr;
    }

    async branch(name: string, checkout: boolean, ref?: string): Promise<void> {
        if (checkout) {
            const result = await checkoutNewBranch(this.#git._context, this.#repositoryRoot, name, {
                env: cliEnv(this.git.env, "checkout"),
                noTrack: true,
                startPoint: ref,
            });
            throwOnCliError(result, "checkout");
            return;
        }

        const result = await createBranch(this.#git._context, this.#repositoryRoot, name, {
            env: cliEnv(this.git.env, "branch"),
            startPoint: ref,
        });
        throwOnCliError(result, "branch");
    }

    async deleteBranch(name: string, force?: boolean): Promise<void> {
        const args = ["branch", force ? "-D" : "-d", name];
        await this.exec(args);
    }

    async renameBranch(name: string): Promise<void> {
        const args = ["branch", "-m", name];
        await this.exec(args);
    }

    async move(from: string, to: string): Promise<void> {
        const result = await gitMv(this.#git._context, this.#repositoryRoot, from, to, {
            env: cliEnv(this.git.env, "mv"),
        });

        throwOnCliError(result, "mv");
    }

    async deleteRef(ref: string): Promise<void> {
        const result = await gitDeleteRef(this.#git._context, this.#repositoryRoot, ref, {
            env: cliEnv(this.git.env, "update-ref"),
        });

        throwOnCliError(result, "update-ref");
    }

    async merge(ref: string): Promise<void> {
        const args = ["merge", ref];

        try {
            await this.exec(args);
        } catch (err) {
            if (err instanceof GitError && /^CONFLICT /m.test(err.stdout || "")) {
                err.gitErrorCode = GitErrorCodes.Conflict;
            }

            throw err;
        }
    }

    async tag(name: string, message?: string): Promise<void> {
        let args = ["tag"];

        if (message) {
            args = [...args, "-a", name, "-m", message];
        } else {
            args = [...args, name];
        }

        await this.exec(args);
    }

    async deleteTag(name: string): Promise<void> {
        const args = ["tag", "-d", name];
        await this.exec(args);
    }

    async clean(paths: string[]): Promise<void> {
        // Without paths `git clean` empties the whole work tree, and discarding only tracked changes passes none.
        if (paths.length === 0) {
            return;
        }

        unwrapOk(await gitClean(this.#git._context, this.#repositoryRoot, paths, { quiet: true }));
    }

    async reset(treeish: string, hard: boolean = false): Promise<void> {
        const result = await gitReset(this.#git._context, this.#repositoryRoot, treeish, {
            env: cliEnv(this.git.env, "reset"),
            mode: hard ? "hard" : "soft",
        });

        throwOnCliError(result, "reset");
    }

    async revert(treeish: string, paths: string[]): Promise<void> {
        // In case there are no branches, we must use rm --cached
        const useReset = unwrapOk(await hasAnyBranch(this.#git._context, this.#repositoryRoot));
        const gitCommand = useReset ? "reset" : "rm";
        const options = { env: cliEnv(this.git.env, gitCommand) };

        const result = useReset
            ? await resetPaths(this.#git._context, this.#repositoryRoot, treeish, paths, options)
            : await rmCached(this.#git._context, this.#repositoryRoot, paths, options);

        if (isErr(result)) {
            const error = unwrap(result);
            // In case there are merge conflicts to be resolved, git reset will output
            // some "needs merge" data. We try to get around that.
            if (
                error.type === gitErrors.ERROR_NON_ZERO_EXIT && /([^:]+: needs merge\n)+/m.test(error.cause.stdout)
            ) {
                return;
            }
        }

        throwOnCliError(result, gitCommand);
    }

    async removeRemote(name: string): Promise<void> {
        const args = ["remote", "remove", name];
        await this.exec(args);
    }

    async fetch(
        options: {
            remote?: string;
            ref?: string;
            refs?: readonly string[];
            skipMissingRefs?: boolean;
            all?: boolean;
            prune?: boolean;
            depth?: number;
            silent?: boolean;
            readonly abortSignal?: AbortSignal;
        } = {},
    ): Promise<void> {
        const target = options.remote
            ? {
                refs: options.refs ?? (options.ref ? [options.ref] : undefined),
                remote: options.remote,
                skipMissingRefs: options.skipMissingRefs,
            }
            : options.all
            ? { all: true as const }
            : {};

        const result = await gitFetch(this.#git._context, this.#repositoryRoot, {
            ...target,
            depth: options.depth,
            // `askpass-main` pairs this with `VSCODE_GIT_COMMAND` to stay quiet during autofetch.
            env: cliEnv(this.git.env, "fetch", options.silent ? { VSCODE_GIT_FETCH_SILENT: "true" } : {}),
            prune: options.prune,
            signal: options.abortSignal,
            userAgent: this.git.userAgent,
        });

        if (isOk(result)) {
            return;
        }

        const error = unwrap(result);

        if (error.type !== gitErrors.ERROR_NON_ZERO_EXIT) {
            throw error.type === gitErrors.ERROR_CANCELLED
                ? new GitError({ message: "Cancelled" })
                : error._error;
        }

        const { args, exitCode, stderr, stdout } = error.cause;
        let gitErrorCode = getGitErrorCode(stderr);

        if (/No remote repository specified\./.test(stderr)) {
            gitErrorCode = GitErrorCodes.NoRemoteRepositorySpecified;
        } else if (/Could not read from remote repository/.test(stderr)) {
            gitErrorCode = GitErrorCodes.RemoteConnectionError;
        }

        throw new GitError({
            exitCode: exitCode ?? undefined,
            gitArgs: [...args],
            gitCommand: "fetch",
            gitErrorCode,
            message: "Failed to execute git",
            stderr,
            stdout,
        });
    }

    /** Fetches only the upstream branches `scope` covers, one remote at a time. */
    async fetchUpstreams(scope: UpstreamScope, options: { silent?: boolean } = {}): Promise<void> {
        const targets = await upstreamFetchTargets(this.#git._context, this.#repositoryRoot, scope);

        for (const [remote, refs] of targets) {
            await this.fetch({ refs: [...refs], remote, silent: options.silent, skipMissingRefs: true });
        }
    }

    async pull(rebase?: boolean, remote?: string, branch?: string, options: PullOptions = {}): Promise<void> {
        const args = ["pull"];

        if (options.tags) {
            args.push("--tags");
        }

        if (options.unshallow) {
            args.push("--unshallow");
        }

        if (rebase) {
            args.push("-r");
        }

        if (remote && branch) {
            args.push(remote);
            args.push(branch);
        }

        try {
            await this.exec(args, {
                abortSignal: options.abortSignal,
                env: { "GIT_HTTP_USER_AGENT": this.git.userAgent },
            });
        } catch (err) {
            if (err instanceof GitError) {
                if (/^CONFLICT \([^)]+\): \b/m.test(err.stdout || "")) {
                    err.gitErrorCode = GitErrorCodes.Conflict;
                } else if (/Could not read from remote repository/.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.RemoteConnectionError;
                } else if (
                    err.stderr
                    && /Pull(?:ing)? is not possible because you have unmerged files|Cannot pull with rebase: You have unstaged changes|Your local changes to the following files would be overwritten|Please, commit your changes before you can merge/i
                        .test(err.stderr)
                ) {
                    err.stderr = err.stderr.replace(
                        /Cannot pull with rebase: You have unstaged changes/i,
                        "Cannot pull with rebase, you have unstaged changes",
                    );
                    err.gitErrorCode = GitErrorCodes.DirtyWorkTree;
                } else if (/cannot lock ref|unable to update local ref/i.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.CantLockRef;
                } else if (/cannot rebase onto multiple branches/i.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.CantRebaseMultipleBranches;
                }
            }

            throw err;
        }
    }

    async rebase(branch: string, options: PullOptions = {}): Promise<void> {
        const args = ["rebase"];

        args.push(branch);

        try {
            await this.exec(args, options);
        } catch (err) {
            if (err instanceof GitError && /^CONFLICT \([^)]+\): \b/m.test(err.stdout || "")) {
                err.gitErrorCode = GitErrorCodes.Conflict;
            } else if (err instanceof GitError && /cannot rebase onto multiple branches/i.test(err.stderr || "")) {
                err.gitErrorCode = GitErrorCodes.CantRebaseMultipleBranches;
            }

            throw err;
        }
    }

    async push(
        remote?: string,
        name?: string,
        setUpstream: boolean = false,
        followTags = false,
        forcePushMode?: ForcePushModeOptions,
        tags = false,
    ): Promise<void> {
        const args = ["push"];

        if (forcePushMode === ForcePushMode.ForceWithLease) {
            args.push("--force-with-lease");
        } else if (forcePushMode === ForcePushMode.Force) {
            args.push("--force");
        }

        if (setUpstream) {
            args.push("-u");
        }

        if (followTags) {
            args.push("--follow-tags");
        }

        if (tags) {
            args.push("--tags");
        }

        if (remote) {
            args.push(remote);
        }

        if (name) {
            args.push(name);
        }

        try {
            await this.exec(args, { env: { "GIT_HTTP_USER_AGENT": this.git.userAgent } });
        } catch (err) {
            if (err instanceof GitError) {
                if (/^error: failed to push some refs to\b/m.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.PushRejected;
                } else if (/Could not read from remote repository/.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.RemoteConnectionError;
                } else if (/^fatal: The current branch .* has no upstream branch/.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.NoUpstreamBranch;
                } else if (/Permission.*denied/.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.PermissionDenied;
                }
            }

            throw err;
        }
    }

    async cherryPick(commitHash: string): Promise<void> {
        const args = ["cherry-pick", commitHash];
        await this.exec(args);
    }

    async createStash(message?: string, includeUntracked?: boolean): Promise<void> {
        try {
            const args = ["stash", "push"];

            if (includeUntracked) {
                args.push("-u");
            }

            if (message) {
                args.push("-m", message);
            }

            await this.exec(args);
        } catch (err) {
            if (err instanceof GitError && /No local changes to save/.test(err.stderr || "")) {
                err.gitErrorCode = GitErrorCodes.NoLocalChanges;
            }

            throw err;
        }
    }

    async popStash(index?: number): Promise<void> {
        const args = ["stash", "pop"];
        await this.#popOrApplyStash(args, index);
    }

    async applyStash(index?: number): Promise<void> {
        const args = ["stash", "apply"];
        await this.#popOrApplyStash(args, index);
    }

    async #popOrApplyStash(args: string[], index?: number): Promise<void> {
        try {
            if (typeof index === "number") {
                args.push(`stash@{${index}}`);
            }

            await this.exec(args);
        } catch (err) {
            if (err instanceof GitError) {
                if (/No stash found/.test(err.stderr || "")) {
                    err.gitErrorCode = GitErrorCodes.NoStashFound;
                } else if (
                    /error: Your local changes to the following files would be overwritten/.test(err.stderr || "")
                ) {
                    err.gitErrorCode = GitErrorCodes.LocalChangesOverwritten;
                } else if (/^CONFLICT/m.test(err.stdout || "")) {
                    err.gitErrorCode = GitErrorCodes.StashConflict;
                }
            }

            throw err;
        }
    }

    async dropStash(index?: number): Promise<void> {
        const args = ["stash", "drop"];

        if (typeof index === "number") {
            args.push(`stash@{${index}}`);
        }

        try {
            await this.exec(args);
        } catch (err) {
            if (err instanceof GitError && /No stash found/.test(err.stderr || "")) {
                err.gitErrorCode = GitErrorCodes.NoStashFound;
            }

            throw err;
        }
    }

    /**
     * Tracked changes and HEAD with its upstream (undefined when HEAD cannot be read), then every untracked file.
     * Where git supports it, one `git status` its untracked cache can serve reads them all; folders it collapses
     * because they hold only untracked files are then listed file by file.
     */
    async getWorkingTreeStatus(
        opts: { ignoreSubmodules: boolean; includeUntracked?: boolean; optionalLocks?: boolean },
    ): Promise<WorkingTreeStatus<Branch | undefined>> {
        const optionalLocks = async () => opts.optionalLocks !== false && !(await hasInProgressOperation(this.dotGit));
        const includeUntracked = opts.includeUntracked !== false;

        if (!supportsStatus(this.#git._context)) {
            // Handled from the start, so it cannot go unhandled when the tracked lookup fails first.
            const untrackedFiles: UntrackedOutcome | undefined = includeUntracked
                ? this.getUntrackedFiles().then(
                    files => ({ files }),
                    (reason: unknown) => ({ reason }),
                )
                : undefined;
            const { head, status: files } = await this.#getStatusTrackedAndHEAD({
                ...opts,
                ...(await optionalLocks() ? {} : { optionalLocks: false }),
            });
            return { head, status: files, untracked: untrackedFiles };
        }

        return readWorkingTreeStatus(
            {
                config: this.#statusConfig.get,
                expand: folders => this.#listUntracked(folders),
                optionalLocks,
                status: statusOpts => this.#readStatus(statusOpts),
            },
            opts.ignoreSubmodules,
            includeUntracked,
        );
    }

    async getUntrackedFiles(): Promise<string[]> {
        return this.#listUntracked();
    }

    invalidateStatusConfig(): void {
        this.#statusConfig.invalidate();
    }

    async #getStatusTrackedAndMerge(
        opts?: { ignoreSubmodules?: boolean; optionalLocks?: boolean },
    ): Promise<IFileStatus[]> {
        const result = await tracked(this.#git._context, this.#repositoryRoot, "relative", opts);
        if (isOk(result)) {
            return unwrap(result);
        }
        throw new Error("Could not find tracked files", { cause: unwrap(result) });
    }

    /** Tracked changes, and HEAD with its upstream, which is undefined when HEAD cannot be read. */
    async #getStatusTrackedAndHEAD(
        opts?: { ignoreSubmodules?: boolean; optionalLocks?: boolean },
    ): Promise<{ status: IFileStatus[]; head: Branch | undefined }> {
        if (!supportsTrackedWithBranch(this.#git._context)) {
            const [status, head] = await Promise.all([this.#getStatusTrackedAndMerge(opts), this.#readHEAD()]);
            return { head, status };
        }

        const result = await trackedWithBranch(this.#git._context, this.#repositoryRoot, opts);
        if (isErr(result)) {
            throw new Error("Could not find tracked files", { cause: unwrap(result) });
        }

        const { files, head } = unwrap(result);
        return { head: headStatusToBranch(head), status: files };
    }

    async #readHEAD(): Promise<Branch | undefined> {
        let head: Branch;
        try {
            head = await this.getHEAD();
        } catch {
            return undefined;
        }

        if (!head.name) {
            return head;
        }

        try {
            return await this.getBranch(head.name);
        } catch {
            return head;
        }
    }

    /** Every untracked file, or with `folders` (which must not overlap) only those under them. */
    async #listUntracked(folders?: readonly string[]): Promise<string[]> {
        const result = await untracked(
            this.#git._context,
            this.#repositoryRoot,
            "relative",
            folders === undefined ? undefined : { paths: folders },
        );
        if (isOk(result)) {
            return unwrap(result);
        }
        throw new Error("Could not find untracked files", { cause: unwrap(result) });
    }

    /** Untracked entries are as `git status` lists them: `normal` collapses a wholly untracked folder to `dir/`. */
    async #readStatus(
        opts: StatusOptions,
    ): Promise<{ status: IFileStatus[]; head: Branch | undefined; untracked: string[] }> {
        const result = await status(this.#git._context, this.#repositoryRoot, opts);
        if (isErr(result)) {
            throw new Error("Could not read status", { cause: unwrap(result) });
        }

        const { files, head, untracked: untrackedEntries } = unwrap(result);
        return { head: headStatusToBranch(head), status: files, untracked: untrackedEntries };
    }

    /** The effective value of each config key, undefined where unset. */
    async #readConfig<K extends string>(keys: readonly K[]): Promise<Record<K, string | undefined>> {
        const values = await Promise.all(
            keys.map(async key => unwrapOk(await readConfigEffective(this.#git._context, this.#repositoryRoot, key))),
        );
        return Object.fromEntries(keys.map((key, i) => [key, values[i]])) as Record<K, string | undefined>;
    }

    async getHEAD(): Promise<Ref> {
        return getHEAD(this.#git._context, this.#repositoryRoot);
    }

    async findTrackingBranches(upstreamBranch: string): Promise<Branch[]> {
        const result = unwrapOk(await findTrackingBranches(this.#git._context, this.#repositoryRoot));

        return result.trim().split("\n")
            .map(line => line.trim().split("\0"))
            .filter(([_, upstream]) => upstream === upstreamBranch)
            .map(([ref]) => ({ name: ref, type: RefType.Head }));
    }

    async getRefs(
        opts?: RefQuery,
    ): Promise<Ref[]> {
        const refs = unwrapOk(
            await listRefs(this.#git._context, this.#repositoryRoot, {
                contains: opts?.contains,
                count: opts?.count,
                pattern: opts?.glob ?? (opts?.namespace && REF_NAMESPACES[opts.namespace]),
                pointsAt: opts?.pointsAt,
                sort: opts?.sort === "committerdate" ? "committerdate" : undefined,
            }),
        );

        return refs.map(ref => ({
            commit: ref.commit,
            name: ref.name,
            remote: ref.remote,
            type: REF_TYPES[ref.kind],
        }));
    }

    async getStashes(): Promise<Stash[]> {
        return unwrapOk(await listStashes(this.#git._context, this.#repositoryRoot));
    }

    /**
     * Whether `branch`'s upstream carries a commit that looks like a rebase of one only on
     * `branch`, the way a force-push after a rebase would leave things.
     */
    async hasEquivalentUpstreamCommits(branch?: string): Promise<boolean> {
        const range = `${branch ?? ""}...${branch ?? ""}@{upstream}`;
        const result = await cherry(this.#git._context, this.#repositoryRoot, range);

        if (isErr(result)) {
            return false;
        }

        return unwrap(result).some(entry => entry.status === "equivalent");
    }

    async getRemotes(): Promise<Remote[]> {
        const data = unwrapOk(await getRemotes(this.#git._context, this.#repositoryRoot));

        const lines = data.trim().split("\n").filter(l => !!l);
        const remotes: MutableRemote[] = [];

        for (const line of lines) {
            const [name, url, type] = line.split(/\s/);

            // Invariant: `line` is a structured like "___ ___ ___"
            if (!name || !url || !type) {
                throw new Error(`Could not parse name, url and type from "${line}"`);
            }

            let remote = remotes.find(r => r.name === name);

            if (!remote) {
                remote = { isReadOnly: false, name };
                remotes.push(remote);
            }

            if (/fetch/i.test(type)) {
                remote.fetchUrl = url;
            } else if (/push/i.test(type)) {
                remote.pushUrl = url;
            } else {
                remote.fetchUrl = url;
                remote.pushUrl = url;
            }

            // https://github.com/microsoft/vscode/issues/45271
            remote.isReadOnly = remote.pushUrl === undefined || remote.pushUrl === "no_push";
        }

        return remotes;
    }

    async getBranch(name: string): Promise<Branch> {
        if (name === "HEAD") {
            return this.getHEAD();
        }

        const detail = unwrapOk(await branchDetail(this.#git._context, this.#repositoryRoot, name));

        if (!detail) {
            return Promise.reject<Branch>(new Error("No such branch"));
        }

        if (detail.kind === "remote-head") {
            return {
                commit: detail.commit,
                name: detail.name,
                remote: detail.remote,
                type: RefType.RemoteHead,
            };
        }

        return {
            ahead: detail.ahead,
            behind: detail.behind,
            commit: detail.commit,
            name: detail.name,
            type: RefType.Head,
            upstream: detail.upstream,
        };
    }

    async getSquashMessage(): Promise<string | undefined> {
        const squashMsgPath = path.join(this.dotGit, "SQUASH_MSG");

        try {
            const raw = await fs.readFile(squashMsgPath, "utf8");
            return stripCommitMessageComments(raw);
        } catch {
            return undefined;
        }
    }

    async getMergeMessage(): Promise<string | undefined> {
        const mergeMsgPath = path.join(this.dotGit, "MERGE_MSG");

        try {
            const raw = await fs.readFile(mergeMsgPath, "utf8");
            return stripCommitMessageComments(raw);
        } catch {
            return undefined;
        }
    }

    async getCommitTemplate(): Promise<string> {
        try {
            const result = await readConfigEffective(this.#git._context, this.#repositoryRoot, "commit.template");
            const templateSetting = unwrapOk(result);

            if (!templateSetting) {
                return "";
            }

            // https://github.com/git/git/blob/3a0f269e7c82aa3a87323cb7ae04ac5f129f036b/path.c#L612
            const homedir = os.homedir();
            let templatePath = templateSetting
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- `user` is typed as `any` by TypeScript, need to refactor (with tests)
                .replace(/^~([^/]*)\//, (_, user) => `${user ? path.join(path.dirname(homedir), user) : homedir}/`);

            if (!path.isAbsolute(templatePath)) {
                templatePath = path.join(this.#repositoryRoot, templatePath);
            }

            const raw = await fs.readFile(templatePath, "utf8");
            return stripCommitMessageComments(raw);
        } catch {
            return "";
        }
    }

    /** The `user.name` and `user.email` git would commit with, whichever are set. */
    async getIdentity(): Promise<Partial<CommitIdentity>> {
        const [name, email] = await Promise.all(
            ["user.name", "user.email"].map(async key => {
                const result = await readConfigEffective(this.#git._context, this.#repositoryRoot, key);
                return isOk(result) ? unwrap(result) : undefined;
            }),
        );

        return { email, name };
    }

    /** Saves `identity` as `user.name` and `user.email`, in this repository's config or the user's. */
    async setIdentity(scope: "local" | "global", identity: CommitIdentity): Promise<void> {
        for (const [key, value] of [["user.name", identity.name], ["user.email", identity.email]] as const) {
            const result = await writeConfig(this.#git._context, this.#repositoryRoot, scope, key, value, {
                env: cliEnv(this.git.env, "config"),
            });
            throwOnCliError(result, "config");
        }
    }

    async getCommit(ref: string): Promise<Commit> {
        const commit = unwrapOk(await showCommit(this.#git._context, this.#repositoryRoot, ref));

        if (!commit) {
            return Promise.reject<Commit>(new Error(`bad commit format for ref "${ref}"`));
        }

        return commit;
    }

    async updateSubmodules(paths: string[]): Promise<void> {
        const result = await updateSubmodules(this.#git._context, this.#repositoryRoot, paths, {
            env: cliEnv(this.git.env, "submodule"),
        });

        throwOnCliError(result, "submodule");
    }

    async getSubmodules(): Promise<Submodule[]> {
        const gitmodulesPath = path.join(this.root, ".gitmodules");

        try {
            const gitmodulesRaw = await fs.readFile(gitmodulesPath, "utf8");
            return parseGitmodules(gitmodulesRaw);
        } catch (err) {
            if (err instanceof Error && /ENOENT/.test(err.message)) {
                return [];
            }

            throw err;
        }
    }
}

// TODO: Support core.commentChar
function stripCommitMessageComments(message: string): string {
    return message.replace(/^\s*#.*$\n?/gm, "").trim();
}

/** Config overrides committing as `identity`; they reach the commits `rebase` makes too. */
function identityConfigArgs(identity: CommitIdentity | undefined): string[] {
    if (!identity) {
        return [];
    }

    return ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`];
}

/** The shapes `getHEAD` and `getBranch` produce, so either source compares equal. */
function headStatusToBranch(head: HeadStatus): Branch {
    if (!head.name || !head.commit) {
        return { commit: head.commit, name: head.name, type: RefType.Head };
    }

    return {
        ahead: head.ahead ?? 0,
        behind: head.behind ?? 0,
        commit: head.commit,
        name: head.name,
        type: RefType.Head,
        upstream: head.upstream,
    };
}
