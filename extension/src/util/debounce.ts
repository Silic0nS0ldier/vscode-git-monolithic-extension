import { createOriginRecorder } from "../o11y/span-origins.js";
import { type SpanRecorder, withSpan } from "../o11y/span.js";
import { debounce as untracedDebounce } from "../package-patches/just-debounce.js";

/**
 * Wraps `fn` so it runs once calls have stopped for `delayMs`. Each run is in a span called `name`, attributed to every
 * call it covers rather than only the last, which is the one whose context the timer would keep.
 */
export function debounce(
    name: string,
    fn: (span: SpanRecorder) => void | Promise<void>,
    delayMs: number,
): () => void {
    const origins = createOriginRecorder();
    const run = untracedDebounce(() => void withSpan({ name, ...origins.take(), run: fn }), delayMs);
    return () => {
        origins.record();
        run();
    };
}
