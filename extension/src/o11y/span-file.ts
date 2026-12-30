import { callsiteLocation } from "./callsite.js";
import { describePersistenceFailure, JsonlFileOutput } from "./jsonl-file-output.js";
import { warn } from "./log.js";
import { type KeyValue, type ObservabilitySession } from "./otel.js";
import { type SpanContext, type SpanEvent, type SpanLink, SpanStatus } from "./trace.js";

interface TracesData {
    readonly resourceSpans: {
        readonly resource: { readonly attributes: readonly KeyValue[] };
        readonly scopeSpans: {
            readonly scope: ObservabilitySession["scope"];
            readonly spans: {
                readonly traceId: string;
                readonly spanId: string;
                readonly parentSpanId?: string;
                readonly name: string;
                readonly kind: number;
                readonly startTimeUnixNano: string;
                readonly endTimeUnixNano: string;
                readonly attributes: KeyValue[];
                readonly droppedAttributesCount: number;
                readonly events: SpanEvent[];
                readonly droppedEventsCount: number;
                readonly links: readonly SpanLink[];
                readonly droppedLinksCount: number;
                readonly status: { readonly code: number; readonly message?: string };
            }[];
        }[];
    }[];
}

export interface SpanFileOutputOptions {
    readonly maxFileBytes?: number;
}

let fileOutput: { readonly output: JsonlFileOutput; readonly session: ObservabilitySession } | undefined;

export async function setSpanFileOutput(
    directory: string,
    session: ObservabilitySession,
    options: SpanFileOutputOptions = {},
): Promise<void> {
    await unsetSpanFileOutput();
    const output = await JsonlFileOutput.create(directory, `traces-${session.filePrefix}`, {
        maxFileBytes: options.maxFileBytes,
        onFailure: failure => warn(`Span file ${describePersistenceFailure(failure)}`),
    });
    fileOutput = { output, session };
}

export async function unsetSpanFileOutput(): Promise<void> {
    const output = fileOutput;
    fileOutput = undefined;
    if (output !== undefined) {
        await output.output[Symbol.asyncDispose]();
    }
}

export function persistSpan(span: SpanContext): void {
    const target = fileOutput;
    if (target === undefined) return;

    const attributes: KeyValue[] = [
        { key: "code.location", value: { stringValue: callsiteLocation(span.callsite) } },
        ...span.attributes,
    ];
    if (span.failure !== undefined) {
        attributes.push({ key: "error.type", value: { stringValue: span.failure.type } });
    }
    const endTimeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
    const data: TracesData = {
        resourceSpans: [{
            resource: { attributes: target.session.resourceAttributes },
            scopeSpans: [{
                scope: target.session.scope,
                spans: [{
                    traceId: span.traceId,
                    spanId: span.spanId,
                    ...(span.parentId === undefined ? {} : { parentSpanId: span.parentId }),
                    name: span.name,
                    kind: 1,
                    startTimeUnixNano: span.startTimeUnixNano,
                    endTimeUnixNano,
                    attributes,
                    droppedAttributesCount: 0,
                    events: span.events,
                    droppedEventsCount: 0,
                    links: span.links,
                    droppedLinksCount: span.droppedLinksCount,
                    status: { code: otlpStatusCode(span.status), message: span.failure?.message },
                }],
            }],
        }],
    };
    target.output.append(data);
}

function otlpStatusCode(status: SpanContext["status"]): number {
    switch (status) {
        case SpanStatus.ok:
            return 1;
        case SpanStatus.error:
            return 2;
        default:
            return 0;
    }
}
