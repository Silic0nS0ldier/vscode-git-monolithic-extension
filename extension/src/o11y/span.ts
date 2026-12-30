import { type Callsite, unknownCallsite } from "./callsite.js";
import { describeFailure } from "./failure.js";
import { persistSpan } from "./span-file.js";
import type { TraceId } from "./trace.js";
import {
    currentSpan,
    generateSpanId,
    generateTraceId,
    runWithSpan,
    setCurrentSpan,
    type SpanContext,
    SpanStatus,
    type SpanStatus as SpanStatusValue,
} from "./trace.js";

type SpanArgs = {
    readonly traceId?: TraceId;
    readonly name: string;
    readonly attributes?: Readonly<Record<string, string | number>>;
    readonly onEnter?: (span: SpanContext) => void;
    readonly onExit?: (span: SpanContext, completion: SpanCompletion) => void;
};

type WithSpanArgs<T> = SpanArgs & {
    /**
     * The spans that requested this work, for work that is queued or shared between requests and so doesn't run in the
     * context of what asked for it. Replaces the current span: a single origin becomes the parent, while several start
     * a new trace linked to each of them. Capture them with `currentSpan` when the request is made.
     *
     * Leave empty for work triggered from outside the extension, such as by VSCode, a timer, a file watcher or a socket,
     * to start a new trace. Their callbacks otherwise run in the span they were registered in, however long ago.
     */
    readonly origins?: Iterable<SpanContext | undefined>;
    /** How many more origins there were than were kept, see {@link maxSpanLinks}. */
    readonly droppedOriginsCount?: number;
    readonly run: (span: SpanRecorder) => T | Promise<T>;
};

/** The most links kept per span, the default limit of OpenTelemetry SDKs. */
export const maxSpanLinks = 128;

export interface SpanCompletion {
    readonly durationMs: number;
    readonly status: "unset" | "ok" | "error";
    readonly error: unknown;
}

export interface SpanRecorder {
    readonly setAttribute: (key: string, value: string | number) => void;
    readonly recordEvent: (name: string, attributes?: Readonly<Record<string, string | number>>) => void;
    readonly succeed: () => void;
    readonly fail: (error?: unknown) => void;
}

export interface SpanHandle extends SpanRecorder, Disposable {}

function completionStatus(status: SpanStatusValue): SpanCompletion["status"] {
    switch (status) {
        case SpanStatus.ok:
            return "ok";
        case SpanStatus.error:
            return "error";
        default:
            return "unset";
    }
}

/**
 * Opens a span that is current for the rest of the enclosing scope, which must be in an `async` function:
 *
 * ```ts
 * using invocation = await span({ name: "git.command" });
 * ```
 *
 * An `async` function runs in its caller's context up to its first `await`, so entering the span any earlier would leave
 * the caller, and all it does next, inside it. This only returns a promise, which `using` rejects unless awaited, and
 * enters the span once `using` reads the dispose method, by when the caller has moved on.
 *
 * Don't hold a span across a `yield`. A generator resumes in the context of whatever called `next()`, so it would lose
 * the span, and restore the wrong context there when disposed.
 */
export function span(args: SpanArgs, callsite = unknownCallsite): Promise<SpanHandle> {
    const { context, recorder, end } = startSpan(args, currentSpan(), [], 0, callsite);
    let dispose: (() => void) | undefined;

    function enter(): () => void {
        const previousSpan = currentSpan();
        setCurrentSpan(context);
        args.onEnter?.(context);
        let disposed = false;
        return () => {
            if (disposed) {
                return;
            }
            disposed = true;
            end();
            setCurrentSpan(previousSpan);
        };
    }

    return Promise.resolve({
        ...recorder,
        get [Symbol.dispose]() {
            return dispose ??= enter();
        },
    });
}

/**
 * Runs work in a span, which ends when the work settles. As with {@link span}, a rejection doesn't mark the span as
 * failed; whether it is a failure is for `run` to decide. Prefer {@link span}, unless the work must start synchronously or
 * be attributed to `origins`. `run` is a property as the bundle needs calls to have exactly one
 * argument, see `build_defs/rollup_bundle/src/callsite-plugin.ts`.
 */
export function withSpan<T>(
    { origins, droppedOriginsCount = 0, run, ...args }: WithSpanArgs<T>,
    callsite = unknownCallsite,
): Promise<T> {
    let parentSpan: SpanContext | undefined;
    let linkedSpans: SpanContext[] = [];
    if (origins === undefined) {
        parentSpan = currentSpan();
    } else {
        const distinct = [...new Set(origins)].filter(origin => origin !== undefined);
        // A span has at most one parent. Picking one of several would credit the work, and its duration, to it alone.
        if (distinct.length === 1 && droppedOriginsCount === 0) {
            parentSpan = distinct[0];
        } else {
            linkedSpans = distinct;
        }
    }

    const { context, recorder, end } = startSpan(args, parentSpan, linkedSpans, droppedOriginsCount, callsite);
    return runWithSpan(context, async () => {
        args.onEnter?.(context);
        try {
            return await run(recorder);
        } finally {
            end();
        }
    });
}

function startSpan(
    { traceId, name, attributes = {}, onExit }: SpanArgs,
    parentSpan: SpanContext | undefined,
    linkedSpans: readonly SpanContext[],
    droppedLinksCount: number,
    callsite: Callsite,
): { readonly context: SpanContext; readonly recorder: SpanRecorder; readonly end: () => void } {
    const parent = traceId === undefined ? parentSpan : undefined;
    const context: SpanContext = {
        traceId: traceId ?? parent?.traceId ?? generateTraceId(),
        spanId: generateSpanId(),
        parentId: parent?.spanId,
        startTimeUnixNano: (BigInt(Date.now()) * 1_000_000n).toString(),
        name,
        callsite,
        attributes: Object.entries(attributes).map(([key, value]) => ({
            key,
            value: typeof value === "string" ? { stringValue: value } : { intValue: value.toString() },
        })),
        events: [],
        links: linkedSpans.slice(0, maxSpanLinks).map(({ traceId, spanId }) => ({ traceId, spanId })),
        droppedLinksCount: droppedLinksCount + Math.max(0, linkedSpans.length - maxSpanLinks),
        status: SpanStatus.unset,
    };

    let spanError: unknown;
    return {
        context,
        recorder: {
            setAttribute(key, value) {
                const index = context.attributes.findIndex(attribute => attribute.key === key);
                const attribute: (typeof context.attributes)[number] = {
                    key,
                    value: typeof value === "string" ? { stringValue: value } : { intValue: value.toString() },
                };
                if (index === -1) context.attributes.push(attribute);
                else context.attributes[index] = attribute;
            },
            recordEvent(eventName, attributes = {}) {
                context.events.push({
                    name: eventName,
                    timeUnixNano: (BigInt(Date.now()) * 1_000_000n).toString(),
                    attributes: Object.entries(attributes).map(([key, value]) => ({
                        key,
                        value: typeof value === "string" ? { stringValue: value } : { intValue: value.toString() },
                    })),
                    droppedAttributesCount: 0,
                });
            },
            succeed() {
                context.status = SpanStatus.ok;
                context.failure = undefined;
            },
            fail(error) {
                context.status = SpanStatus.error;
                context.failure = describeFailure(error);
                spanError = error;
            },
        },
        end() {
            const completion: SpanCompletion = {
                durationMs: Number(BigInt(Date.now()) * 1_000_000n - BigInt(context.startTimeUnixNano)) / 1_000_000,
                status: completionStatus(context.status),
                error: spanError,
            };
            onExit?.(context, completion);
            persistSpan(context);
        },
    };
}

export { currentSpan } from "./trace.js";
