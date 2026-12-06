import * as path from "node:path";
import { commands, EventEmitter, Uri } from "vscode";
import { type Branch, RefType, type Remote, Status, type StatusOptions } from "../../api/git.js";
import type { Repository } from "../../git.js";
import type { Commit } from "../../git/Commit.js";
import type { Submodule } from "../../git/Submodule.js";
import type { SourceControlUIGroup } from "../../ui/source-control.js";
import type { Box } from "../../util/box.js";
import * as config from "../../util/config.js";
import { zip } from "../../util/iterator-zip.js";
import { createResource as createBaseResource, Resource, type ResourceModes } from "../Resource.js";
import { ResourceGroupType, type ResourceGroupTypeOptions } from "../ResourceGroupType.js";
import { getRebaseCommit } from "./get-rebase-commit.js";
import type { RefreshFailureReporter } from "./refresh-failure.js";
import type { RefreshMode, RefreshTarget } from "./refresh-mode.js";
import { pigeonholeFileStatus } from "./update-model-state/pigeonhole-file-status.js";

function arraysEqualBy<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean): boolean {
    if (a === b) {
        return true;
    }
    if (a.length !== b.length) {
        return false;
    }

    for (const [x, y] of zip([a, b], { mode: "strict" })) {
        if (!eq(x, y)) {
            return false;
        }
    }
    return true;
}

function branchEqual(a: Branch | undefined, b: Branch | undefined): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    return a.type === b.type
        && a.name === b.name
        && a.commit === b.commit
        && a.remote === b.remote
        && a.ahead === b.ahead
        && a.behind === b.behind
        && (a.upstream === b.upstream
            || (!!a.upstream && !!b.upstream
                && a.upstream.name === b.upstream.name
                && a.upstream.remote === b.upstream.remote));
}

function remoteEqual(a: Remote, b: Remote): boolean {
    return a.name === b.name
        && a.fetchUrl === b.fetchUrl
        && a.pushUrl === b.pushUrl
        && a.isReadOnly === b.isReadOnly;
}

function submoduleEqual(a: Submodule, b: Submodule): boolean {
    return a.name === b.name && a.path === b.path && a.url === b.url;
}

function rebaseCommitEqual(a: Commit | undefined, b: Commit | undefined): boolean {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    // The hash identifies the commit; other fields are derived from it.
    return a.hash === b.hash;
}

function resourceEqual(a: Resource, b: Resource): boolean {
    return a.state.type === b.state.type
        && a.state.resourceUri.fsPath === b.state.resourceUri.fsPath
        && a.state.renameResourceUri?.fsPath === b.state.renameResourceUri?.fsPath
        && a.state.modes?.original === b.state.modes?.original
        && a.state.modes?.modified === b.state.modes?.modified;
}

function updateChangedResources(sourceControlUI: SourceControlUIGroup): void {
    commands.executeCommand(
        "setContext",
        "git_monolithic.context.changedResources",
        [
            ...sourceControlUI.mergeGroup.latestResourceStates(),
            ...sourceControlUI.stagedGroup.latestResourceStates(),
            ...sourceControlUI.trackedGroup.latestResourceStates(),
            ...sourceControlUI.untrackedGroup.latestResourceStates(),
        ].map(r => r.state.resourceUri.fsPath.toString()),
    );
}

async function updateUntrackedModelState(
    repository: Repository,
    submodules: Box<Submodule[]>,
    repoRoot: string,
    setCountBadge: () => void,
    onDidChangeStatusEmitter: EventEmitter<void>,
    sourceControlUI: SourceControlUIGroup,
    untrackedFailure: RefreshFailureReporter,
): Promise<void> {
    const previous = sourceControlUI.untrackedGroup.latestResourceStates();
    const outcome = await repository.getUntrackedFiles().then(
        files => ({ files }),
        (reason: unknown) => ({ reason }),
    );
    if ("reason" in outcome) {
        untrackedFailure.failed(outcome.reason);
        return;
    }

    untrackedFailure.succeeded();
    const useIcons = !config.decorationsEnabled();
    const untracked = outcome.files.map(file =>
        createBaseResource(
            repoRoot,
            submodules.get(),
            sourceControlUI,
            ResourceGroupType.Untracked,
            Uri.file(path.join(repoRoot, file)),
            Status.UNTRACKED,
            useIcons,
        )
    );
    sourceControlUI.untrackedGroup.resourceStates.set(untracked);
    setCountBadge();
    updateChangedResources(sourceControlUI);

    if (!arraysEqualBy(previous, untracked, resourceEqual)) {
        onDidChangeStatusEmitter.fire();
    }
}

export async function updateModelState(
    repository: Repository,
    HEAD: Box<Branch | undefined>,
    headTagName: Box<string | undefined>,
    remotes: Box<Remote[]>,
    submodules: Box<Submodule[]>,
    rebaseCommit: Box<Commit | undefined>,
    repoRoot: string,
    setCountBadge: () => void,
    onDidChangeStatusEmitter: EventEmitter<void>,
    sourceControlUI: SourceControlUIGroup,
    getInputTemplate: () => Promise<string>,
    getRemotes: () => Promise<Remote[]>,
    statusFailure: RefreshFailureReporter,
    untrackedFailure: RefreshFailureReporter,
    refreshMode: RefreshMode,
    refreshTarget: RefreshTarget,
): Promise<void> {
    if (refreshTarget === "untracked") {
        await updateUntrackedModelState(
            repository,
            submodules,
            repoRoot,
            setCountBadge,
            onDidChangeStatusEmitter,
            sourceControlUI,
            untrackedFailure,
        );
        return;
    }

    const ignoreSubmodules = config.ignoreSubmodules(Uri.file(repository.root));

    // Snapshot previous state so we can detect whether this refresh actually
    // produced any change worth notifying listeners about. Reading now (before
    // any `.set()` below) captures the pre-update values.
    const prevHEAD = HEAD.get();
    const prevHeadTagName = headTagName.get();
    const prevRemotes = remotes.get();
    const prevSubmodules = submodules.get();
    const prevRebaseCommit = rebaseCommit.get();
    const prevMerge = sourceControlUI.mergeGroup.latestResourceStates();
    const prevIndex = sourceControlUI.stagedGroup.latestResourceStates();
    const prevTracked = sourceControlUI.trackedGroup.latestResourceStates();
    const prevUntracked = sourceControlUI.untrackedGroup.latestResourceStates();

    // TODO Account for potential missing items when limit is hit
    // Could use placeholder like "(empty)"
    // UI currently handles this using a heuristic
    // A failure is reported rather than thrown: every operation refreshes afterwards, and would otherwise fail too.
    const pendingStatus = repository.getWorkingTreeStatus({
        ignoreSubmodules,
        includeUntracked: refreshTarget === "all",
        optionalLocks: refreshMode !== "automatic",
    }).then(
        value => ({ value }),
        (reason: unknown) => ({ reason }),
    );
    const useIcons = !config.decorationsEnabled();

    // Only a detached HEAD is labelled with a tag, and only the first one matters, so the
    // whole ref list is never worth listing here.
    const pendingHeadTag = pendingStatus.then(outcome =>
        "value" in outcome && outcome.value.head && !outcome.value.head.name
            ? repository.getRefs({ count: 1, namespace: RefType.Tag, pointsAt: "HEAD" })
            : []
    );

    const [statusOutcome, headTags, newRemotes, newSubmodules, newRebaseCommit] = await Promise.all([
        pendingStatus,
        pendingHeadTag,
        getRemotes(),
        repository.getSubmodules(),
        getRebaseCommit(repository),
    ]);

    if ("reason" in statusOutcome) {
        // Everything stays as last refreshed, flagged as failed.
        statusFailure.failed(statusOutcome.reason);
        return;
    }
    statusFailure.succeeded();

    const { status, head: newHEAD, untracked: pendingUntrackedStatus } = statusOutcome.value;
    const newHeadTagName = headTags[0]?.name;

    HEAD.set(newHEAD);
    headTagName.set(newHeadTagName);
    remotes.set(newRemotes);
    submodules.set(newSubmodules);
    rebaseCommit.set(newRebaseCommit);

    const index: Resource[] = [];
    const tracked: Resource[] = [];
    const merge: Resource[] = [];
    const untracked: Resource[] = pendingUntrackedStatus === undefined ? [...prevUntracked] : [];

    function createResource(
        resourceGroupType: ResourceGroupTypeOptions,
        resourceUri: Uri,
        type: StatusOptions,
        renameResourceUri?: Uri,
        modes?: ResourceModes,
    ): Resource {
        return createBaseResource(
            repoRoot,
            submodules.get(),
            sourceControlUI,
            resourceGroupType,
            resourceUri,
            type,
            useIcons,
            renameResourceUri,
            modes,
        );
    }

    for (const fileStatus of status) {
        pigeonholeFileStatus(repoRoot, fileStatus, createResource, index, tracked, merge);
    }

    // set resource groups
    sourceControlUI.mergeGroup.resourceStates.set(merge);
    sourceControlUI.stagedGroup.resourceStates.set(index);
    sourceControlUI.trackedGroup.resourceStates.set(tracked);

    // handle untracked
    const untrackedStatus = pendingUntrackedStatus === undefined ? undefined : await pendingUntrackedStatus;
    if (untrackedStatus === undefined) {
        // A tracked-only refresh leaves the last untracked snapshot untouched.
    } else if ("reason" in untrackedStatus) {
        untrackedFailure.failed(untrackedStatus.reason);
        untracked.push(...prevUntracked);
    } else {
        untrackedFailure.succeeded();
        for (const untrackedFile of untrackedStatus.files) {
            untracked.push(
                createResource(
                    ResourceGroupType.Untracked,
                    Uri.file(path.join(repoRoot, untrackedFile)),
                    Status.UNTRACKED,
                ),
            );
        }
    }

    sourceControlUI.untrackedGroup.resourceStates.set(untracked);

    // set count badge
    setCountBadge();

    // Update context key with changed resources
    updateChangedResources(sourceControlUI);

    const hasMeaningfulChange = !branchEqual(prevHEAD, newHEAD)
        || prevHeadTagName !== newHeadTagName
        || !arraysEqualBy(prevRemotes, newRemotes, remoteEqual)
        || !arraysEqualBy(prevSubmodules, newSubmodules, submoduleEqual)
        || !rebaseCommitEqual(prevRebaseCommit, newRebaseCommit)
        || !arraysEqualBy(prevMerge, merge, resourceEqual)
        || !arraysEqualBy(prevIndex, index, resourceEqual)
        || !arraysEqualBy(prevTracked, tracked, resourceEqual)
        || !arraysEqualBy(prevUntracked, untracked, resourceEqual);

    if (hasMeaningfulChange) {
        onDidChangeStatusEmitter.fire();
    }

    sourceControlUI.sourceControl.commitTemplate = await getInputTemplate();
}
