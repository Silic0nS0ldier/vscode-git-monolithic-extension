import { randomUUID } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";
import type { LogOutputChannel } from "vscode";
import { type Callsite, isSelected, unknownCallsite } from "./callsite.js";

const severity = {
    trace: 1,
    debug: 5,
    info: 9,
    warn: 13,
    error: 17,
} as const;

type Severity = keyof typeof severity;

type AnyValue =
    | { readonly stringValue: string }
    | { readonly intValue: string };

interface KeyValue {
    readonly key: string;
    readonly value: AnyValue;
}

interface LogRecord {
    readonly timeUnixNano: string;
    readonly observedTimeUnixNano: string;
    readonly severityNumber: number;
    readonly severityText: string;
    readonly body: AnyValue;
    readonly attributes: KeyValue[];
    readonly droppedAttributesCount: number;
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
    readonly serviceName?: string;
    readonly serviceVersion?: string;
}

const defaultMaxFileBytes = 10 * 1024 * 1024;

// NOTE: Implicitly uses `text/x-code-log-output` as the MIME type, which affects syntax highlighting in the output channel.
let outputChannel: LogOutputChannel | undefined;
export function setOutputChannel(oc: LogOutputChannel) {
    outputChannel = oc;
}
export function unsetOutputChannel() {
    outputChannel = undefined;
}

class FileOutput implements AsyncDisposable {
    readonly #directory: string;
    readonly #maxFileBytes: number;
    readonly #resourceAttributes: KeyValue[];
    readonly #scope: { readonly name: string; readonly version?: string };
    readonly #sessionName: string;
    #file: FileHandle;
    #fileBytes = 0;
    #part = 0;
    #queue: Promise<void> = Promise.resolve();
    #failure: Error | undefined;

    static async create(directory: string, options: FileOutputOptions): Promise<FileOutput> {
        const maxFileBytes = options.maxFileBytes ?? defaultMaxFileBytes;
        if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) {
            throw new RangeError("maxFileBytes must be a positive safe integer");
        }

        const serviceName = options.serviceName ?? "git-monolithic";
        const sessionId = randomUUID();
        const sessionStartedAt = new Date().toISOString().replace(/[:.]/g, "");
        const fileSafeServiceName = serviceName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const sessionName = `${fileSafeServiceName}-${sessionStartedAt}-${sessionId}`;
        const file = await open(join(directory, `${sessionName}-000.jsonl`), "a");
        return new FileOutput(
            directory,
            maxFileBytes,
            serviceName,
            options.serviceVersion,
            sessionId,
            sessionName,
            file,
        );
    }

    private constructor(
        directory: string,
        maxFileBytes: number,
        serviceName: string,
        serviceVersion: string | undefined,
        sessionId: string,
        sessionName: string,
        file: FileHandle,
    ) {
        this.#directory = directory;
        this.#maxFileBytes = maxFileBytes;
        this.#sessionName = sessionName;
        this.#file = file;
        this.#resourceAttributes = [
            { key: "service.name", value: { stringValue: serviceName } },
            { key: "service.instance.id", value: { stringValue: sessionId } },
            { key: "process.pid", value: { intValue: process.pid.toString() } },
        ];
        if (serviceVersion !== undefined) {
            this.#resourceAttributes.push({ key: "service.version", value: { stringValue: serviceVersion } });
        }
        this.#scope = serviceVersion === undefined
            ? { name: `${serviceName}.extension` }
            : { name: `${serviceName}.extension`, version: serviceVersion };
    }

    append(level: Severity, msg: string, callsite: Callsite): void {
        if (this.#failure !== undefined) {
            return;
        }

        const timeUnixNano = (BigInt(Date.now()) * 1_000_000n).toString();
        const attributes: KeyValue[] = [
            { key: "code.file.path", value: { stringValue: callsite.file } },
            { key: "code.line.number", value: { intValue: callsite.line.toString() } },
            { key: "code.column.number", value: { intValue: callsite.column.toString() } },
        ];

        const data: LogsData = {
            resourceLogs: [{
                resource: { attributes: this.#resourceAttributes },
                scopeLogs: [{
                    scope: this.#scope,
                    logRecords: [{
                        timeUnixNano,
                        observedTimeUnixNano: timeUnixNano,
                        severityNumber: severity[level],
                        severityText: level.toUpperCase(),
                        body: { stringValue: msg },
                        attributes,
                        droppedAttributesCount: 0,
                    }],
                }],
            }],
        };
        const line = `${JSON.stringify(data)}\n`;
        this.#queue = this.#queue.then(() => this.#write(line)).catch(ex => {
            if (this.#failure === undefined) {
                this.#failure = ex instanceof Error ? ex : new Error("Log file persistence failed", { cause: ex });
                outputChannel?.warn(`Log file persistence stopped; exception=${inspect(this.#failure)}`);
            }
        });
    }

    async [Symbol.asyncDispose](): Promise<void> {
        await this.#queue;
        await this.#file.close();
        if (this.#failure !== undefined) {
            throw this.#failure;
        }
    }

    async #write(line: string): Promise<void> {
        if (this.#failure !== undefined) {
            return;
        }
        const lineBytes = Buffer.byteLength(line);
        if (this.#fileBytes > 0 && this.#fileBytes + lineBytes > this.#maxFileBytes) {
            this.#part++;
            const part = this.#part.toString().padStart(3, "0");
            const nextFile = await open(join(this.#directory, `${this.#sessionName}-${part}.jsonl`), "a");
            const previousFile = this.#file;
            this.#file = nextFile;
            this.#fileBytes = 0;
            await previousFile.close();
        }
        await this.#file.appendFile(line);
        this.#fileBytes += lineBytes;
    }
}

let fileOutput: FileOutput | undefined;

export async function setFileOutput(directory: string, options: FileOutputOptions = {}): Promise<void> {
    await unsetFileOutput();
    await mkdir(directory, { recursive: true });
    fileOutput = await FileOutput.create(directory, options);
}

export async function unsetFileOutput(): Promise<void> {
    const output = fileOutput;
    fileOutput = undefined;
    if (output !== undefined) {
        await output[Symbol.asyncDispose]();
    }
}

function log(level: Severity, msg: string, callsite = unknownCallsite): void {
    if (!isSelected(callsite)) return;
    outputChannel?.[level](msg);
    fileOutput?.append(level, msg, callsite);
}

export function trace(msg: string, callsite?: Callsite) {
    log("trace", msg, callsite);
}

export function debug(msg: string, callsite?: Callsite) {
    log("debug", msg, callsite);
}

export function info(msg: string, callsite?: Callsite) {
    log("info", msg, callsite);
}

export function warn(msg: string, callsite?: Callsite) {
    log("warn", msg, callsite);
}

export function error(msg: string, callsite?: Callsite) {
    log("error", msg, callsite);
}
