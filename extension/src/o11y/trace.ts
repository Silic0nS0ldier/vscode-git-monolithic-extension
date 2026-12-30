import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Callsite } from "./callsite.js";
import type { SpanFailure } from "./failure.js";
import type { KeyValue } from "./otel.js";

export const SpanStatus = {
    unset: Symbol("unset"),
    ok: Symbol("ok"),
    error: Symbol("error"),
} as const;

export type SpanStatus = typeof SpanStatus[keyof typeof SpanStatus];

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
    readonly attributes: KeyValue[];
    readonly events: SpanEvent[];
    readonly links: readonly SpanLink[];
    readonly droppedLinksCount: number;
    status: SpanStatus;
    /** Only set while the status is `error`. */
    failure?: SpanFailure;
}

/** A span related to another other than as its parent, such as one of several requests served by the same work. */
export interface SpanLink {
    readonly traceId: TraceId;
    readonly spanId: SpanId;
}

export interface SpanEvent {
    readonly name: string;
    readonly timeUnixNano: string;
    readonly attributes: KeyValue[];
    readonly droppedAttributesCount: number;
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

export function runWithSpan<T>(span: SpanContext, fn: () => T): T {
    return spanStore.run(span, fn);
}
