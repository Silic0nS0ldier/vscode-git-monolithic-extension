import { unknownCallsite } from "./callsite.js";
import { info, warn } from "./log.js";
import { persistSpan } from "./span-file.js";
import type { TraceId } from "./trace.js";
import {
    currentSpan,
    generateSpanId,
    generateTraceId,
    setCurrentSpan,
    type SpanContext,
    type SpanId,
} from "./trace.js";

type SpanArgs = {
    readonly traceId?: TraceId;
    readonly name: string;
    readonly output?: SpanOutput;
};

type SpanOutput = "none" | "start" | "completed";

export function span({ traceId, name, output = "none" }: SpanArgs, callsite = unknownCallsite): Disposable {
    const startTimeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
    const spanId = generateSpanId();
    const parentSpan = currentSpan();
    let parentId: SpanId | undefined;
    if (traceId == null) {
        if (parentSpan == null) {
            traceId = generateTraceId();
            warn(`No parent span found and no traceId provided, using ${traceId} as the trace ID.`);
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
    };
    setCurrentSpan(activeSpan);
    if (output === "start") {
        info(`Span started: ${name}`);
    }

    let disposed = false;
    return {
        [Symbol.dispose]() {
            if (disposed) {
                return;
            }
            disposed = true;
            persistSpan(activeSpan);
            if (output === "completed") {
                info(`Span completed: ${name}`);
            }
            setCurrentSpan(parentSpan);
        },
    };
}

export { currentSpan } from "./trace.js";
