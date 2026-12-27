import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Callsite } from "./callsite.js";

/**
 * A trace ID is created for each external interaction. e.g.
 * - A watched file change.
 * - A user action within the extension.
 * - A configuration change (may be triggered by this extension, the user, another extension, or the system).
 */
export type TraceId = string & { readonly [TraceIdSymbol]: typeof TraceIdSymbol };
declare const TraceIdSymbol: unique symbol;

export type SpanId = string & { readonly [SpanIdSymbol]: typeof SpanIdSymbol };
declare const SpanIdSymbol: unique symbol;

export interface SpanContext {
    readonly traceId: TraceId;
    readonly spanId: SpanId;
    readonly parentId: SpanId | undefined;
    readonly startTimeUnixNano: string;
    readonly name: string;
    readonly callsite: Callsite;
}

const spanStore = new AsyncLocalStorage<SpanContext | undefined>();

export function generateTraceId(): TraceId {
    return randomUUID().replace(/-/g, "").slice(0, 32) as TraceId;
}

export function generateSpanId(): SpanId {
    return randomUUID().replace(/-/g, "").slice(0, 16) as SpanId;
}

export function currentSpan(): SpanContext | undefined {
    return spanStore.getStore();
}

export function setCurrentSpan(span: SpanContext | undefined): void {
    spanStore.enterWith(span);
}
