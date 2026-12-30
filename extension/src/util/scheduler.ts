import { currentSpan, withSpan } from "../o11y/span.js";
import type { SpanContext } from "../o11y/trace.js";

export interface ScheduleOptions {
    /**
     * Name of the span the task runs in, which is attributed to every call sharing the task. Calls sharing a key should
     * share a name, as only the first call's is used.
     */
    readonly name: string;
    /**
     * Calls sharing a key join a queued (not yet started) task instead of queuing again; the joining call's `task` is
     * discarded. Once a task starts, a new call with its key queues afresh. Omit to always queue.
     *
     * The key must capture everything that changes what the task does. Read mutable state inside the task rather
     * than capturing it at call time, as a queued task runs later.
     */
    readonly key?: string;
    /**
     * Aborting rejects this call immediately with `signal.reason`. The task itself is only abandoned once every call
     * sharing it has aborted: removed from the queue if it has not started, otherwise its own signal is aborted (it
     * keeps its turn in the queue until it settles).
     */
    readonly signal?: AbortSignal;
}

export interface Scheduler {
    readonly schedule: <T>(options: ScheduleOptions, task: (signal: AbortSignal) => Promise<T>) => Promise<T>;
}

interface Caller {
    readonly origin: SpanContext | undefined;
}

interface Entry {
    /** Those still waiting on the task. */
    readonly callers: Set<Caller>;
    readonly controller: AbortController;
    readonly key: string | undefined;
    readonly promise: Promise<unknown>;
    readonly start: () => void;
    started: boolean;
}

/**
 * Creates a FIFO queue that runs one task at a time. A task starts synchronously when the queue is idle.
 */
export function createScheduler(): Scheduler {
    let active = false;
    const queue: Entry[] = [];
    const queuedByKey = new Map<string, Entry>();

    function startNext(): void {
        const next = queue.shift();
        if (next) {
            next.start();
        } else {
            active = false;
        }
    }

    function forget(entry: Entry): void {
        if (entry.key !== undefined && queuedByKey.get(entry.key) === entry) {
            queuedByKey.delete(entry.key);
        }
    }

    function createEntry<T>(
        name: string,
        key: string | undefined,
        task: (signal: AbortSignal) => Promise<T>,
    ): Entry {
        const controller = new AbortController();
        const { promise, resolve, reject } = Promise.withResolvers<unknown>();
        // Every caller may abort and stop listening while the task is still running.
        promise.catch(() => {});
        const entry: Entry = {
            callers: new Set(),
            controller,
            key,
            promise,
            start() {
                entry.started = true;
                forget(entry);
                const run = async (): Promise<T> => {
                    try {
                        // Unless it was idle, the scheduler gets here in the context of the task that just finished.
                        return await withSpan({
                            name,
                            attributes: { "scheduler.callers": entry.callers.size },
                            origins: Array.from(entry.callers, caller => caller.origin),
                            run: async span => {
                                try {
                                    return await task(controller.signal);
                                } catch (err) {
                                    span.fail(err);
                                    throw err;
                                }
                            },
                        });
                    } finally {
                        startNext();
                    }
                };
                run().then(resolve, reject);
            },
            started: false,
        };
        return entry;
    }

    function leave(entry: Entry, caller: Caller, reason: unknown): void {
        entry.callers.delete(caller);
        if (entry.callers.size > 0) {
            return;
        }
        if (entry.started) {
            entry.controller.abort(reason);
        } else {
            forget(entry);
            queue.splice(queue.indexOf(entry), 1);
        }
    }

    return {
        schedule<T>({ name, key, signal }: ScheduleOptions, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
            if (signal?.aborted) {
                // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- Aborting _must_ reject with the signal's reason.
                return Promise.reject(signal.reason);
            }

            const caller: Caller = { origin: currentSpan() };
            let entry = key === undefined ? undefined : queuedByKey.get(key);
            if (entry) {
                entry.callers.add(caller);
            } else {
                entry = createEntry(name, key, task);
                entry.callers.add(caller);
                if (active) {
                    queue.push(entry);
                    if (key !== undefined) {
                        queuedByKey.set(key, entry);
                    }
                } else {
                    active = true;
                    entry.start();
                }
            }

            const shared = entry.promise as Promise<T>;
            if (!signal) {
                return shared;
            }

            const joined = entry;
            const { promise, resolve, reject } = Promise.withResolvers<T>();
            let settled = false;
            const onAbort = (): void => {
                if (!settled) {
                    reject(signal.reason);
                    leave(joined, caller, signal.reason);
                }
            };
            signal.addEventListener("abort", onAbort, { once: true });
            shared.then(resolve, reject).finally(() => {
                settled = true;
                signal.removeEventListener("abort", onAbort);
            });
            return promise;
        },
    };
}
