import { randomUUID } from "node:crypto";

/**
 * A trace ID is created for each external interaction. e.g.
 * - A watched file change.
 * - A user action within the extension.
 * - A configuration change (may be triggered by this extension, the user, another extension, or the system).
 */
export type TraceId = string & { readonly [TraceIdSymbol]: typeof TraceIdSymbol };
declare const TraceIdSymbol: unique symbol;

export function generateTraceId(): TraceId {
    return randomUUID().replace(/-/g, "").slice(0, 32) as TraceId;
}
