import { git_index_semantic_digest, git_index_shared_checksum } from "monolithic-git-wasm";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { inspect } from "node:util";
import { Disposable, type Event, EventEmitter, Uri } from "vscode";
import { error, trace } from "../o11y/log.js";
import { transientGitLocks } from "./lock-gate.js";
import { type SuspendHandle, watch } from "./watch.js";

class DotGitEventEmitter extends EventEmitter<Uri> {
    #lastGitIndexDigest: string | null = null;
    #gitIndexPath: string;
    #pendingIndexChange = Promise.resolve();

    constructor(dotGitDir: string) {
        super();
        this.#gitIndexPath = path.join(dotGitDir, "index");
    }

    override fire(data: Uri): void {
        if (data.fsPath === this.#gitIndexPath) {
            this.#pendingIndexChange = this.#pendingIndexChange.then(() => this.#maybeFireIndexChange(data)).catch(e =>
                error(`Failure while handling index change: ${inspect(e)}`)
            );
            return;
        }
        super.fire(data);
    }

    async #maybeFireIndexChange(data: Uri): Promise<void> {
        let currentIndexBuffer: Buffer;
        try {
            currentIndexBuffer = await fs.readFile(this.#gitIndexPath);
        } catch {
            if (this.#lastGitIndexDigest !== null) {
                this.#lastGitIndexDigest = null;
                super.fire(data);
            }
            return;
        }
        let currentIndexDigest: string;
        try {
            const sharedChecksum = git_index_shared_checksum(currentIndexBuffer);
            const sharedIndex = sharedChecksum === undefined
                ? undefined
                : await fs.readFile(path.join(path.dirname(this.#gitIndexPath), `sharedindex.${sharedChecksum}`));
            currentIndexDigest = git_index_semantic_digest(currentIndexBuffer, sharedIndex);
        } catch (e) {
            error(`Failure while parsing index for semantic comparison: ${inspect(e)}`);
            currentIndexDigest = `raw:${crypto.hash("SHA-1", currentIndexBuffer)}`;
        }

        if (currentIndexDigest === this.#lastGitIndexDigest) {
            trace("Index semantic content appears unchanged, skipping event.");
            return;
        }

        this.#lastGitIndexDigest = currentIndexDigest;
        super.fire(data);
    }
}

// Watch specific files for meaningful git events
// This is a lot more efficient then watching everything, and avoids workarounds for aids like watchman as an fsmonitor
export async function createDotGitWatcher(
    dotGitDir: string,
): Promise<{ event: Event<Uri>; readonly ready: Promise<void>; suspend: () => SuspendHandle } & Disposable> {
    const rootWatcher = await watch(
        [
            // Where we are
            {
                path: path.join(dotGitDir, "HEAD"),
                recursive: false,
            },
            // What we are tracking. `sharedindex.*` stores an immutable split-index base; changes are
            // selected by a corresponding `index` write and do not need a watcher of their own.
            {
                path: path.join(dotGitDir, "index"),
                recursive: false,
            },
            // Graph of what we know
            // NOTE: Directories are listed individually so ".git/refs/prefetch" (from `git maintenance`) is ignored.
            {
                path: path.join(dotGitDir, "refs/heads"),
                recursive: true,
            },
            {
                path: path.join(dotGitDir, "refs/remotes"),
                recursive: true,
            },
            {
                path: path.join(dotGitDir, "refs/tags"),
                recursive: true,
            },
            // Current commit message
            {
                path: path.join(dotGitDir, "COMMIT_EDITMSG"),
                recursive: false,
            },
            // How we do things
            {
                path: path.join(dotGitDir, "config"),
                recursive: false,
            },
        ],
        transientGitLocks(dotGitDir),
        () => false,
        [],
        "dot-git",
    );

    const emitter = new DotGitEventEmitter(dotGitDir);
    const disposable = Disposable.from(rootWatcher, emitter);

    rootWatcher.event((uri) => emitter.fire(uri));

    return {
        dispose: () => void disposable.dispose(),
        event: emitter.event,
        get ready() {
            return rootWatcher.ready;
        },
        suspend: () => rootWatcher.suspend(),
    };
}
