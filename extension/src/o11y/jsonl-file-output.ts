import type { FileHandle } from "node:fs/promises";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";

export interface JsonlFileOutputOptions {
    readonly maxFileBytes?: number;
    readonly onFailure?: (failure: Error) => void;
}

const defaultMaxFileBytes = 10 * 1024 * 1024;

export class JsonlFileOutput implements AsyncDisposable {
    readonly #directory: string;
    readonly #maxFileBytes: number;
    readonly #prefix: string;
    readonly #onFailure: ((failure: Error) => void) | undefined;
    #file: FileHandle;
    #fileBytes = 0;
    #part = 0;
    #queue: Promise<void> = Promise.resolve();
    #failure: Error | undefined;

    static async create(
        directory: string,
        prefix: string,
        options: JsonlFileOutputOptions,
    ): Promise<JsonlFileOutput> {
        const maxFileBytes = options.maxFileBytes ?? defaultMaxFileBytes;
        if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes <= 0) {
            throw new RangeError("maxFileBytes must be a positive safe integer");
        }
        await mkdir(directory, { recursive: true });
        const file = await open(join(directory, `${prefix}-000.jsonl`), "a");
        return new JsonlFileOutput(directory, maxFileBytes, prefix, options.onFailure, file);
    }

    private constructor(
        directory: string,
        maxFileBytes: number,
        prefix: string,
        onFailure: ((failure: Error) => void) | undefined,
        file: FileHandle,
    ) {
        this.#directory = directory;
        this.#maxFileBytes = maxFileBytes;
        this.#prefix = prefix;
        this.#onFailure = onFailure;
        this.#file = file;
    }

    append(value: unknown): void {
        if (this.#failure !== undefined) return;
        const line = `${JSON.stringify(value)}\n`;
        this.#queue = this.#queue.then(() => this.#write(line)).catch(ex => {
            if (this.#failure === undefined) {
                this.#failure = ex instanceof Error ? ex : new Error("JSONL persistence failed", { cause: ex });
                this.#onFailure?.(this.#failure);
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
        if (this.#failure !== undefined) return;
        const lineBytes = Buffer.byteLength(line);
        if (this.#fileBytes > 0 && this.#fileBytes + lineBytes > this.#maxFileBytes) {
            this.#part++;
            const part = this.#part.toString().padStart(3, "0");
            const nextFile = await open(join(this.#directory, `${this.#prefix}-${part}.jsonl`), "a");
            const previousFile = this.#file;
            this.#file = nextFile;
            this.#fileBytes = 0;
            await previousFile.close();
        }
        await this.#file.appendFile(line);
        this.#fileBytes += lineBytes;
    }
}

export function describePersistenceFailure(failure: Error): string {
    return `persistence stopped; exception=${inspect(failure)}`;
}
