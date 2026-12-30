import type { LogOutputChannel } from "vscode";
import { type Callsite, isSelected, unknownCallsite } from "./callsite.js";
import { describePersistenceFailure, JsonlFileOutput } from "./jsonl-file-output.js";
import { type AnyValue, type KeyValue, type ObservabilitySession } from "./otel.js";
import { currentSpan } from "./trace.js";

const severity = {
    trace: 1,
    debug: 5,
    info: 9,
    warn: 13,
    error: 17,
} as const;

type Severity = keyof typeof severity;

interface LogRecord {
    readonly timeUnixNano: string;
    readonly observedTimeUnixNano: string;
    readonly severityNumber: number;
    readonly severityText: string;
    readonly body: AnyValue;
    readonly attributes: KeyValue[];
    readonly droppedAttributesCount: number;
    readonly traceId?: string;
    readonly spanId?: string;
    readonly flags?: number;
}

interface LogsData {
    readonly resourceLogs: {
        readonly resource: {
            readonly attributes: KeyValue[];
        };
        readonly scopeLogs: {
            readonly scope: {
                readonly name: string;
                readonly version?: string;
            };
            readonly logRecords: LogRecord[];
        }[];
    }[];
}

export interface FileOutputOptions {
    readonly maxFileBytes?: number;
}

// NOTE: Implicitly uses `text/x-code-log-output` as the MIME type, which affects syntax highlighting in the output channel.
let outputChannel: LogOutputChannel | undefined;
export function setOutputChannel(oc: LogOutputChannel) {
    outputChannel = oc;
}
export function unsetOutputChannel() {
    outputChannel = undefined;
}

export function emitOutput(level: Severity, msg: string, callsite = unknownCallsite): void {
    if (!isSelected(callsite)) return;
    outputChannel?.[level](msg);
}

class FileOutput implements AsyncDisposable {
    readonly #session: ObservabilitySession;
    readonly #output: JsonlFileOutput;

    static async create(
        directory: string,
        options: FileOutputOptions,
        session: ObservabilitySession,
    ): Promise<FileOutput> {
        const output = await JsonlFileOutput.create(directory, `logs-${session.filePrefix}`, {
            maxFileBytes: options.maxFileBytes,
            onFailure: failure => {
                outputChannel?.warn(`Log file ${describePersistenceFailure(failure)}`);
            },
        });
        return new FileOutput(session, output);
    }

    private constructor(session: ObservabilitySession, output: JsonlFileOutput) {
        this.#session = session;
        this.#output = output;
    }

    append(level: Severity, msg: string, callsite: Callsite): void {
        const timeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
        const activeSpan = currentSpan();
        const attributes: KeyValue[] = [
            { key: "code.file.path", value: { stringValue: callsite.file } },
            { key: "code.line.number", value: { intValue: callsite.line.toString() } },
            { key: "code.column.number", value: { intValue: callsite.column.toString() } },
        ];

        const data: LogsData = {
            resourceLogs: [{
                resource: { attributes: [...this.#session.resourceAttributes] },
                scopeLogs: [{
                    scope: this.#session.scope,
                    logRecords: [{
                        timeUnixNano,
                        observedTimeUnixNano: timeUnixNano,
                        severityNumber: severity[level],
                        severityText: level.toUpperCase(),
                        body: { stringValue: msg },
                        attributes,
                        droppedAttributesCount: 0,
                        ...(activeSpan === undefined
                            ? {}
                            : {
                                traceId: activeSpan.traceId,
                                spanId: activeSpan.spanId,
                                flags: 1,
                            }),
                    }],
                }],
            }],
        };
        this.#output.append(data);
    }

    async [Symbol.asyncDispose](): Promise<void> {
        await this.#output[Symbol.asyncDispose]();
    }
}

let fileOutput: FileOutput | undefined;

export async function setFileOutput(
    directory: string,
    session: ObservabilitySession,
    options: FileOutputOptions = {},
): Promise<void> {
    await unsetFileOutput();
    fileOutput = await FileOutput.create(directory, options, session);
}

export async function unsetFileOutput(): Promise<void> {
    const output = fileOutput;
    fileOutput = undefined;
    if (output !== undefined) {
        await output[Symbol.asyncDispose]();
    }
}

export function emitLog(level: Severity, msg: string, callsite = unknownCallsite): void {
    emitOutput(level, msg, callsite);
    if (!isSelected(callsite)) return;
    fileOutput?.append(level, msg, callsite);
}

export function trace(msg: string, callsite?: Callsite) {
    emitLog("trace", msg, callsite);
}

export function debug(msg: string, callsite?: Callsite) {
    emitLog("debug", msg, callsite);
}

export function info(msg: string, callsite?: Callsite) {
    emitLog("info", msg, callsite);
}

export function warn(msg: string, callsite?: Callsite) {
    emitLog("warn", msg, callsite);
}

export function error(msg: string, callsite?: Callsite) {
    emitLog("error", msg, callsite);
}
