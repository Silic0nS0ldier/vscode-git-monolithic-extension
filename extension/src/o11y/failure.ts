import type { ErrorShape } from "monolithic-git-interop/errors";
import { GitError } from "../git/error.js";

/** Why a span failed. */
export interface SpanFailure {
    /** Value of the `error.type` attribute, which should have few distinct values. */
    readonly type: string;
    /** Omitted when it would only repeat the type. */
    readonly message?: string;
}

export function describeFailure(error: unknown): SpanFailure {
    if (error instanceof Error) {
        return { type: errorType(error), message: error.message };
    }
    if (isErrorShape(error)) {
        const { cause, type } = error;
        if (typeof cause === "object" && cause !== null) {
            if ("error" in cause && cause.error instanceof Error) {
                return describeFailure(cause.error);
            }
            if ("exitCode" in cause && typeof cause.exitCode === "number") {
                return { type: symbolName(type), message: `Exit code ${cause.exitCode}` };
            }
        }
        return { type: symbolName(type) };
    }
    return typeof error === "string" ? { type: UNKNOWN_TYPE, message: error } : { type: UNKNOWN_TYPE };
}

/** The value OpenTelemetry specifies for errors without a more specific type. */
const UNKNOWN_TYPE = "_OTHER";

function errorType(error: Error): string {
    if (error instanceof GitError && error.gitErrorCode !== undefined) {
        return error.gitErrorCode;
    }
    // Set by Node, such as `ENOENT`.
    if ("code" in error && typeof error.code === "string") {
        return error.code;
    }
    // Few subclasses set `name`, but it is all that tells `DOMException`s, such as `AbortError`, apart.
    return error.name === "Error" ? error.constructor.name : error.name;
}

/** Whether this is an error returned by `monolithic-git-interop`, which aren't `Error`s. */
function isErrorShape(error: unknown): error is ErrorShape<symbol> {
    return typeof error === "object" && error !== null && "_error" in error && "type" in error
        && typeof error.type === "symbol";
}

function symbolName(symbol: symbol): string {
    return symbol.description ?? UNKNOWN_TYPE;
}
