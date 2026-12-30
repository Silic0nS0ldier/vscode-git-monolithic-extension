import { unknownCallsite } from "./callsite.js";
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
} from "./trace.js";

type SpanArgs = {
    readonly traceId?: TraceId;
    readonly name: string;
    readonly attributes?: Readonly<Record<string, string | number>>;
};

export interface SpanHandle extends Disposable {
    readonly setAttribute: (key: string, value: string | number) => void;
    readonly recordEvent: (name: string, attributes?: Readonly<Record<string, string | number>>) => void;
    readonly succeed: () => void;
    readonly fail: (error?: unknown) => void;
}

export function span(args: SpanArgs, callsite = unknownCallsite): SpanHandle {
    const { traceId: explicitTraceId, name, attributes = {} } = args;
    let traceId = explicitTraceId;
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

    let disposed = false;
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
        fail() {
            activeSpan.status = SpanStatus.error;
        },
        [Symbol.dispose]() {
            if (disposed) {
                return;
            }
            disposed = true;
            persistSpan(activeSpan);
            setCurrentSpan(parentSpan);
        },
    };
}

export { currentSpan } from "./trace.js";
