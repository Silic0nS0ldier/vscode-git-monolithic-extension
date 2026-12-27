import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { type Callsite, unknownCallsite } from "./callsite.js";
import { warn } from "./log.js";
import type { TraceId } from "./trace.js";
import { generateTraceId } from "./trace.js";

type SpanId = string & { readonly [SpanIdSymbol]: typeof SpanIdSymbol };
declare const SpanIdSymbol: unique symbol;

function generateSpanId(): SpanId {
    return randomUUID().replace(/-/g, "").slice(0, 16) as SpanId;
}

type Span = {
    readonly traceId: TraceId;
    readonly spanId: SpanId;
    readonly parentId: SpanId | undefined;
    readonly startTime: number;
    readonly name: string;
    readonly callsite: Callsite;
};
const spanIdStore = new AsyncLocalStorage<Span | undefined>();

type SpanArgs = {
    readonly traceId?: TraceId;
    readonly name: string;
};

export function span({ traceId, name }: SpanArgs, callsite = unknownCallsite): Disposable {
    const startTime = Date.now();
    const spanId = generateSpanId();
    const parentSpan = spanIdStore.getStore();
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

    const span: Span = {
        traceId,
        spanId,
        parentId,
        startTime,
        name,
        callsite,
    };
    spanIdStore.enterWith(span);

    let disposed = false;
    return {
        [Symbol.dispose]() {
            if (disposed) {
                return;
            }
            disposed = true;
            spanIdStore.enterWith(parentSpan);
        },
    };
}

export function currentSpan(): Span | undefined {
    return spanIdStore.getStore();
}
