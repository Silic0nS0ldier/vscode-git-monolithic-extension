import { emitOutput } from "./log.js";
import type { SpanCompletion } from "./span.js";
import type { SpanContext } from "./trace.js";

type AnnouncementLevel = "trace" | "debug" | "info";

export interface SpanOutputOptions {
    readonly level?: AnnouncementLevel;
    readonly start: string;
    readonly complete: (completion: SpanCompletion) => string;
}

export function spanOutput({
    level = "trace",
    start,
    complete,
}: SpanOutputOptions): {
    readonly onEnter: (context: SpanContext) => void;
    readonly onExit: (context: SpanContext, completion: SpanCompletion) => void;
} {
    return {
        onEnter: context => {
            emitOutput(level, formatMessage(start, context), context.callsite);
        },
        onExit: (context, completion) => {
            emitOutput(level, formatMessage(complete(completion), context, completion.durationMs), context.callsite);
        },
    };
}

function formatMessage(
    message: string,
    context: SpanContext,
    durationMs?: number,
): string {
    const metadata = context.attributes.map(attribute => {
        const value = "stringValue" in attribute.value
            ? JSON.stringify(attribute.value.stringValue)
            : attribute.value.intValue;
        return `${attribute.key}=${value}`;
    });
    if (durationMs !== undefined) metadata.push(`duration=${durationMs.toFixed(1)}ms`);
    return metadata.length === 0 ? message : `${message} (${metadata.join("; ")})`;
}
