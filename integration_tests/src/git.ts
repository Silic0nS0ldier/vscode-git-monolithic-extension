import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { testTmpDir, workspaceDir } from "./harness.js";

const execFileAsync = promisify(execFile);

/** Calls outside a poll have no deadline of their own, so a git that never exits would hang the suite. */
const GIT_TIMEOUT_MS = 10_000;

let cachedBin: string | undefined;

/** The fixture task records the absolute path of the Bazel-provided git build here. */
async function gitBin(): Promise<string> {
    cachedBin ??= (await readFile(join(testTmpDir(), "git-bin"), "utf8")).trim();
    return cachedBin;
}

async function git(...args: string[]): Promise<string> {
    const { stdout } = await execFileAsync(await gitBin(), ["-C", workspaceDir(), ...args], {
        env: {
            ...process.env,
            // The dugite build ships its own config; ignore whatever the host has.
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_SYSTEM: "/dev/null",
            // Polling `git status` would otherwise take `index.lock` out from under the extension.
            GIT_OPTIONAL_LOCKS: "0",
        },
        timeout: GIT_TIMEOUT_MS,
    });
    return stdout;
}

/**
 * Runs git in the workspace the way a user's terminal does: with optional locks enabled and
 * no retry on `index.lock`, so any lock contention with the extension surfaces immediately.
 */
export async function userGit(...args: string[]): Promise<string> {
    const bin = await gitBin();
    const { stdout } = await execFileAsync(bin, ["-C", workspaceDir(), ...args], {
        env: {
            ...process.env,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_SYSTEM: "/dev/null",
            GIT_EDITOR: "true",
            GIT_EXEC_PATH: join(dirname(bin), "..", "libexec", "git-core"),
            GIT_OPTIONAL_LOCKS: undefined,
        },
        timeout: 30_000,
    });
    return stdout;
}

/** Path to its two-letter porcelain status code, e.g. `tracked.txt` -> `M ` (staged). */
export async function status(): Promise<Record<string, string>> {
    const stdout = await git("status", "--porcelain");
    return Object.fromEntries(
        stdout.split("\n").filter(line => line !== "").map(line => [line.slice(3), line.slice(0, 2)]),
    );
}

export async function headSubject(): Promise<string> {
    return (await git("log", "-1", "--format=%s")).trim();
}

/** Subject line of the commit a revision resolves to. */
export async function subjectOf(rev: string): Promise<string> {
    return (await git("log", "-1", "--format=%s", rev)).trim();
}

/** Object name a ref resolves to, or undefined when the ref does not exist. */
export async function resolveRef(ref: string): Promise<string | undefined> {
    try {
        return (await git("rev-parse", "--verify", "--quiet", ref)).trim();
    } catch {
        return undefined;
    }
}

/** The branch ref `HEAD` points at, or undefined when `HEAD` is detached. */
export async function symbolicHead(): Promise<string | undefined> {
    try {
        return (await git("symbolic-ref", "--quiet", "HEAD")).trim();
    } catch {
        return undefined;
    }
}

/** Value of a key in the repository's own config, or undefined when it is unset. */
export async function localConfig(key: string): Promise<string | undefined> {
    try {
        return (await git("config", "--local", "--get", key)).trim();
    } catch {
        return undefined;
    }
}

/** Object name of a revision, abbreviated the way the SCM UI renders it. */
export async function shortCommit(rev: string): Promise<string> {
    return (await git("rev-parse", rev)).trim().slice(0, 8);
}

/** Full object name of a revision, resolved in `dir` relative to the workspace. */
export async function commitIn(dir: string, rev: string): Promise<string> {
    return (await git("-C", dir, "rev-parse", rev)).trim();
}

/** Commits tracked changes in a workspace repository, retrying an index-lock race. */
export async function commitAllIn(dir: string, message: string): Promise<void> {
    await writeIndex("-C", dir, "commit", "-a", "-m", message);
}

export async function setLocalConfig(key: string, value: string): Promise<void> {
    await git("config", key, value);
}

export async function unsetLocalConfig(key: string): Promise<void> {
    await git("config", "--local", "--unset", key);
}

/** Value of a key in the user config the editor's git sees, or undefined when it is unset. */
export async function userConfig(key: string): Promise<string | undefined> {
    // code-server.sh points `HOME` here.
    const file = join(testTmpDir(), "code-server", ".gitconfig");
    try {
        return (await git("config", "--file", file, "--get", key)).trim();
    } catch {
        return undefined;
    }
}

export async function setUserConfig(key: string, value: string): Promise<void> {
    await git("config", "--file", join(testTmpDir(), "code-server", ".gitconfig"), key, value);
}

export async function unsetUserConfig(key: string): Promise<void> {
    await git("config", "--file", join(testTmpDir(), "code-server", ".gitconfig"), "--unset", key);
}

/** `HEAD`'s author and committer, each as `Name <email>`. */
export async function headIdentities(): Promise<{ author: string; committer: string }> {
    const [author = "", committer = ""] = (await git("log", "-1", "--format=%an <%ae>%n%cn <%ce>")).trim().split("\n");
    return { author, committer };
}

export async function stage(...paths: string[]): Promise<void> {
    await writeIndex("add", "--", ...paths);
}

/** Renames a tracked file and stages the rename, like `git mv`. */
export async function move(from: string, to: string): Promise<void> {
    await writeIndex("mv", "--", from, to);
}

/** The extension refreshes the index (taking `index.lock`) when files change, so a write may race it; retry that. */
async function writeIndex(...args: string[]): Promise<void> {
    const deadline = Date.now() + GIT_TIMEOUT_MS;
    for (;;) {
        try {
            await git(...args);
            return;
        } catch (error) {
            const message = error instanceof Error ? error.message : "";
            if (!message.includes("index.lock") || Date.now() >= deadline) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
}

/**
 * Pushes a new commit onto `origin/main`'s tip with no relation to any local commit, so
 * `--cherry` sees a unique entry ahead of whatever it already reports as equivalent.
 */
export async function pushUnrelatedUpstreamCommit(): Promise<void> {
    await pushUnrelatedUpstreamCommitUnfetched();
    await git("fetch", "origin");
}

/**
 * Like {@link pushUnrelatedUpstreamCommit}, but leaves `origin/main` behind, so a later fetch by the extension can be
 * observed. Returns the pushed commit.
 */
export async function pushUnrelatedUpstreamCommitUnfetched(): Promise<string> {
    const tip = (await git("rev-parse", "origin/main")).trim();
    const commit = (await git("commit-tree", "origin/main^{tree}", "-p", tip, "-m", "Unrelated newer change")).trim();
    await git("push", "origin", `${commit}:refs/heads/main`);
    return commit;
}

/**
 * Makes every later push to `origin` (accepted or rejected) create `marker`, by wrapping the receive-pack command
 * git runs for the local bare remote.
 */
export async function markPushesToOrigin(marker: string): Promise<void> {
    await setLocalConfig("remote.origin.receivepack", `touch '${marker}' && '${await gitBin()}' receive-pack`);
}
