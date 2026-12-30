import { coalesce } from "../../util/coalesce.js";

export type RefreshMode = "automatic" | "manual" | "operation";

type RequestedRefreshMode = Exclude<RefreshMode, "operation">;
export type RefreshTarget = "all" | "tracked" | "untracked";

function mergeTargets(a: RefreshTarget, b: RefreshTarget): RefreshTarget {
    return a === "all" || b === "all" || a !== b ? "all" : a;
}

/**
 * Coalesces automatic and manual refresh requests without allowing a more deliberate manual request to be reduced
 * to an automatic refresh. The mutable pending mode is necessary because `coalesce` discards the arguments of joined
 * calls, so a manual request made while another refresh is running must survive as a separate queued pass.
 */
export function createRefreshRequester(
    refresh: (mode: RequestedRefreshMode, target: RefreshTarget) => Promise<void>,
): (mode: RequestedRefreshMode, target: RefreshTarget) => Promise<void> {
    let pendingMode: RequestedRefreshMode = "automatic";
    let pendingTarget: RefreshTarget | undefined;
    const run = coalesce("repository.refresh", async () => {
        const mode = pendingMode;
        const target = pendingTarget ?? "tracked";
        pendingMode = "automatic";
        pendingTarget = undefined;
        await refresh(mode, target);
    });

    return (mode, target) => {
        if (mode === "manual") {
            pendingMode = "manual";
        }
        pendingTarget = pendingTarget === undefined ? target : mergeTargets(pendingTarget, target);
        return run();
    };
}
