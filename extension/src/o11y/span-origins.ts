import { currentSpan, maxSpanLinks } from "./span.js";
import type { SpanContext } from "./trace.js";

export interface OriginRecorder {
    /** Adds the current span, if any, to those behind the next run. */
    readonly record: () => void;
    /** What to pass to `withSpan` for a run serving every request recorded since the last. */
    readonly take: () => { readonly origins: ReadonlySet<SpanContext>; readonly droppedOriginsCount: number };
}

/**
 * Remembers which spans requested work that is put off to be done once for all of them. Bounded, as there is no limit
 * to the requests that can be made in the meantime.
 */
export function createOriginRecorder(): OriginRecorder {
    let origins = new Set<SpanContext>();
    let droppedOriginsCount = 0;

    return {
        record() {
            const origin = currentSpan();
            if (origin === undefined || origins.has(origin)) {
                return;
            }
            if (origins.size < maxSpanLinks) {
                origins.add(origin);
            } else {
                droppedOriginsCount++;
            }
        },
        take() {
            const taken = { origins, droppedOriginsCount };
            origins = new Set();
            droppedOriginsCount = 0;
            return taken;
        },
    };
}
