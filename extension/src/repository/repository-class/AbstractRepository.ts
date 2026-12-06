import type { Disposable, Event, Uri } from "vscode";
import type {
    Branch,
    CommitIdentity,
    CommitOptions,
    FetchOptions,
    ForcePushModeOptions,
    Ref,
    Remote,
} from "../../api/git.js";
import type { RefQuery } from "../../git.js";
import type { Commit } from "../../git/Commit.js";
import type { UpstreamScope } from "../../git/repository-class/fetch-targets.js";
import type { Stash } from "../../git/Stash.js";
import type { Submodule } from "../../git/Submodule.js";
import type { SourceControlUIGroup } from "../../ui/source-control.js";
import type { OperationResult } from "../OperationResult.js";
import type { OperationOptions } from "../Operations.js";
import type { Operations } from "../Operations.js";
import type { RepositoryStateOptions } from "../RepositoryState.js";
import type { AbstractRepositorySymbol } from "./isAbstractRepository.js";

export type AbstractRepository = {
    readonly __type: typeof AbstractRepositorySymbol;
    readonly ignore: (files: Uri[]) => Promise<void>;
    readonly getInputTemplate: () => Promise<string>;
    readonly headShortName: string | undefined;
    readonly add: (resources: Uri[], opts?: { update?: boolean }) => Promise<void>;
    readonly applyStash: (index?: number) => Promise<void>;
    /** A refresh the extension starts itself, which serves some lookups from cache; see `refresh`. */
    readonly autoRefresh: () => Promise<void>;
    readonly branch: (name: string, _checkout: boolean, _ref?: string) => Promise<void>;
    readonly buffer: (ref: string, filePath: string) => Promise<Buffer>;
    readonly checkIgnore: (filePaths: string[]) => Promise<Set<string>>;
    readonly checkout: (treeish: string, opts?: { detached?: boolean }) => Promise<void>;
    readonly checkoutTracking: (treeish: string, opts?: { detached?: boolean }) => Promise<void>;
    readonly cherryPick: (commitHash: string) => Promise<void>;
    readonly clean: (resources: Uri[]) => Promise<void>;
    readonly commit: (message: string | undefined, opts?: CommitOptions) => Promise<void>;
    readonly createStash: (message?: string, includeUntracked?: boolean) => Promise<void>;
    readonly deleteBranch: (name: string, force?: boolean) => Promise<void>;
    readonly deleteRef: (ref: string) => Promise<void>;
    readonly deleteTag: (name: string) => Promise<void>;
    readonly diffIndexWithHEAD: (path: string) => Promise<string>;
    readonly diffWithHEAD: (path: string) => Promise<string>;
    readonly dropStash: (index?: number) => Promise<void>;
    readonly fetch: (options: FetchOptions) => Promise<void>;
    readonly fetchAll: () => Promise<void>;
    readonly fetchDefault: (options?: { silent?: boolean }) => Promise<void>;
    readonly fetchPrune: () => Promise<void>;
    readonly fetchUpstreams: (scope: UpstreamScope, options?: { silent?: boolean }) => Promise<void>;
    readonly findTrackingBranches: (upstreamRef: string) => Promise<Branch[]>;
    readonly getCommit: (ref: string) => Promise<Commit>;
    readonly getObjectDetails: (
        ref: string,
        filePath: string,
    ) => Promise<{ mode: string; object: string; size: number }>;
    readonly getRefs: (opts?: RefQuery) => Promise<Ref[]>;
    readonly getStashes: () => Promise<Stash[]>;
    readonly getCommitTemplate: () => Promise<string>;
    /** The `user.name` and `user.email` git would commit with, whichever are set. */
    readonly getIdentity: () => Promise<Partial<CommitIdentity>>;
    readonly HEAD: Branch | undefined;
    readonly headLabel: string;
    readonly merge: (ref: string) => Promise<void>;
    readonly move: (from: string, to: string) => Promise<void>;
    readonly onDidChangeOperations: Event<OperationOptions | OperationResult>;
    readonly onDidChangeOriginalResource: Event<Uri>;
    readonly onDidChangeRepository: Event<Uri>;
    readonly onDidChangeState: Event<RepositoryStateOptions>;
    readonly onDidChangeStatus: Event<void>;
    readonly onDidRunOperation: Event<OperationResult>;
    readonly operations: Operations;
    readonly popStash: (index?: number) => Promise<void>;
    readonly pull: (head?: Branch, unshallow?: boolean) => Promise<void>;
    readonly pullFrom: (rebase?: boolean, remote?: string, branch?: string, unshallow?: boolean) => Promise<void>;
    readonly pullWithRebase: (head: Branch | undefined) => Promise<void>;
    readonly push: (head: Branch, forcePushMode?: ForcePushModeOptions) => Promise<void>;
    readonly pushFollowTags: (remote?: string, forcePushMode?: ForcePushModeOptions) => Promise<void>;
    readonly pushTags: (remote?: string, forcePushMode?: ForcePushModeOptions) => Promise<void>;
    readonly pushTo: (
        remote?: string,
        name?: string,
        setUpstream?: boolean,
        forcePushMode?: ForcePushModeOptions,
    ) => Promise<void>;
    readonly rebase: (branch: string) => Promise<void>;
    readonly rebaseAbort: () => Promise<void>;
    readonly rebaseCommit: Commit | undefined;
    /** A refresh the user asked for, which also re-reads what `autoRefresh` serves from cache. */
    readonly refresh: () => Promise<void>;
    readonly refreshUntracked: () => Promise<void>;
    readonly remotes: readonly Remote[];
    readonly removeRemote: (name: string) => Promise<void>;
    readonly renameBranch: (name: string) => Promise<void>;
    readonly reset: (treeish: string, hard?: boolean) => Promise<void>;
    readonly revert: (resources: Uri[]) => Promise<void>;
    readonly rm: (resources: Uri[]) => Promise<void>;
    readonly root: string;
    /** Saves `identity` as `user.name` and `user.email`, in this repository's config or the user's. */
    readonly setIdentity: (scope: "local" | "global", identity: CommitIdentity) => Promise<void>;
    readonly setUntrackedRefreshLinked: (linked: boolean) => Promise<void>;
    readonly sourceControlUI: SourceControlUIGroup;
    readonly stage: (resource: Uri, contents: string) => Promise<void>;
    readonly submodules: readonly Submodule[];
    readonly sync: (head: Branch) => Promise<void>;
    readonly syncLabel: string;
    readonly syncRebase: (head: Branch) => Promise<void>;
    readonly syncTooltip: string;
    readonly tag: (name: string, message?: string) => Promise<void>;
    readonly untrackedRefreshLinked: boolean;
    readonly whenIdleAndFocused: () => Promise<void>;
} & Disposable;
