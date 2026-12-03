import { coalesce } from "../../util/coalesce.js";

export type RefreshMode = "automatic" | "manual" | "operation";

type RequestedRefreshMode = Exclude<RefreshMode, "operation">;

/**
 * Coalesces automatic and manual refresh requests without allowing a more deliberate manual request to be reduced
 * to an automatic refresh. The mutable pending mode is necessary because `coalesce` discards the arguments of joined
 * calls, so a manual request made while another refresh is running must survive as a separate queued pass.
 */
export function createRefreshRequester(
    refresh: (mode: RequestedRefreshMode) => Promise<void>,
): (mode: RequestedRefreshMode) => Promise<void> {
    let pendingMode: RequestedRefreshMode = "automatic";
    const run = coalesce(async () => {
        const mode = pendingMode;
        pendingMode = "automatic";
        await refresh(mode);
    });

    return mode => {
        if (mode === "manual") {
            pendingMode = "manual";
        }
        return run();
    };
}
