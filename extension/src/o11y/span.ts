import { type Callsite, unknownCallsite } from "./callsite.js";
import { persistSpan } from "./span-file.js";
import type { TraceId } from "./trace.js";
import {
    currentSpan,
    generateSpanId,
    generateTraceId,
    setCurrentSpan,
    type SpanContext,
    type SpanId,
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

export interface SpanCompletion {
    readonly durationMs: number;
    readonly status: "unset" | "ok" | "error";
    readonly error: unknown;
}

export interface SpanHandle extends Disposable {
    readonly setAttribute: (key: string, value: string | number) => void;
    readonly recordEvent: (name: string, attributes?: Readonly<Record<string, string | number>>) => void;
    readonly succeed: () => void;
    readonly fail: (error?: unknown) => void;
}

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

export function span(args: SpanArgs, callsite = unknownCallsite): SpanHandle {
    return createSpan(args, callsite);
}

export function createSpan(
    { traceId, name, attributes = {}, onEnter, onExit }: SpanArgs,
    callsite: Callsite,
): SpanHandle {
    const startTimeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
    const spanId = generateSpanId();
    const parentSpan = currentSpan();
    let parentId: SpanId | undefined;
    if (traceId == null) {
        if (parentSpan == null) {
            traceId = generateTraceId();
        } else {
            traceId = parentSpan.traceId;
            parentId = parentSpan.spanId;
        }
    }

    const activeSpan: SpanContext = {
        traceId,
        spanId,
        parentId,
        startTimeUnixNano,
        name,
        callsite,
        attributes: Object.entries(attributes).map(([key, value]) => ({
            key,
            value: typeof value === "string" ? { stringValue: value } : { intValue: value.toString() },
        })),
        events: [],
        status: SpanStatus.unset,
    };
    setCurrentSpan(activeSpan);
    onEnter?.(activeSpan);

    let disposed = false;
    let spanError: unknown;
    return {
        setAttribute(key, value) {
            const index = activeSpan.attributes.findIndex(attribute => attribute.key === key);
            const attribute: (typeof activeSpan.attributes)[number] = {
                key,
                value: typeof value === "string" ? { stringValue: value } : { intValue: value.toString() },
            };
            if (index === -1) activeSpan.attributes.push(attribute);
            else activeSpan.attributes[index] = attribute;
        },
        recordEvent(eventName, attributes = {}) {
            activeSpan.events.push({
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
            activeSpan.status = SpanStatus.ok;
        },
        fail(error) {
            activeSpan.status = SpanStatus.error;
            spanError = error;
        },
        [Symbol.dispose]() {
            if (disposed) {
                return;
            }
            disposed = true;
            const completion: SpanCompletion = {
                durationMs: Number(BigInt(Date.now()) * 1_000_000n - BigInt(activeSpan.startTimeUnixNano))
                    / 1_000_000,
                status: completionStatus(activeSpan.status),
                error: spanError,
            };
            onExit?.(activeSpan, completion);
            persistSpan(activeSpan);
            setCurrentSpan(parentSpan);
        },
    };
}

export { currentSpan } from "./trace.js";
