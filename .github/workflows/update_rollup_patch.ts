import { execFileSync, spawnSync, type SpawnSyncOptions } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Rollup ships pre-bundled CJS (`dist/shared/rollup.js`) and ESM (`dist/es/shared/node-entry.js`)
// artifacts in its npm package. Because even unrelated upstream commits shift line numbers and
// bundle order across `dist/`, a raw `patches/rollup@<version>.patch` cannot simply be renamed when
// Renovate bumps `rollup`.
//
// Instead, the canonical change lives as an unbundled TypeScript source patch against upstream
// `rollup/rollup` in `patches/rollup/fold-external-dynamic-imports.patch`. Whenever `rollup`'s
// pinned version in `build_defs/rollup_bundle/package.json` differs from the `rollup@<version>` key
// in `pnpm-workspace.yaml` (or `--force` is passed), this script:
//   1. Moves `patches/rollup/fold-external-dynamic-imports.patch` to `v<version>` with
//      `aspect edit-patches`, merging it with what changed upstream. If that conflicts, nothing is
//      changed and the command to resolve it is printed, after which this script can be run again.
//   2. Clones `rollup/rollup` at `v<version>` and applies the patch.
//   3. Builds Rollup's Node distribution bundles (`dist/rollup.d.ts`, `dist/shared/rollup.js`,
//      `dist/es/shared/node-entry.js`) with `SOURCE_DATE_EPOCH` matched to the published tarball's
//      banner timestamp so the resulting `pnpm patch` diff contains only our functional changes.
//   4. Runs `pnpm patch` + `pnpm patch-commit` and removes any stale `patches/rollup@*.patch`.

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const rollupBundlePkgPath = path.join(repoRoot, "build_defs/rollup_bundle/package.json");
const pnpmWorkspacePath = path.join(repoRoot, "pnpm-workspace.yaml");
const patchesDir = path.join(repoRoot, "patches");
const sourcePatchPath = path.join(patchesDir, "rollup/fold-external-dynamic-imports.patch");
const rollupRepo = "https://github.com/rollup/rollup.git";
// Exit status of `edit-patches` when patches do not apply.
const editPatchesConflict = 3;

const args = process.argv.slice(2);
let force = false;

for (const arg of args) {
    if (arg === "--force") {
        force = true;
    } else if (arg === "--help" || arg === "-h") {
        console.log(
            [
                "Usage: node .github/workflows/update_rollup_patch.ts [options]",
                "",
                "Options:",
                "  --force    Rebuild the pnpm patch even if the version already matches",
            ].join("\n"),
        );
        process.exit(0);
    } else {
        throw new Error(`Unknown argument: ${arg}`);
    }
}

function run(cmd: string, cmdArgs: string[], options: SpawnSyncOptions = {}) {
    const result = spawnSync(cmd, cmdArgs, {
        stdio: "inherit",
        ...options,
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`Command failed (${result.status}): ${cmd} ${cmdArgs.join(" ")}`);
    }
}

function capture(cmd: string, cmdArgs: string[], options: { cwd?: string } = {}) {
    return execFileSync(cmd, cmdArgs, {
        encoding: "utf8",
        ...options,
    }).trim();
}

const rollupBundlePkg = JSON.parse(await fs.readFile(rollupBundlePkgPath, "utf8")) as {
    dependencies?: Record<string, string>;
};
const targetVersion = rollupBundlePkg.dependencies?.rollup;
if (!targetVersion || !/^\d+\.\d+\.\d+/.test(targetVersion)) {
    throw new Error(`Could not determine pinned rollup version in ${rollupBundlePkgPath}`);
}

const workspaceYaml = await fs.readFile(pnpmWorkspacePath, "utf8");
const patchedMatch = workspaceYaml.match(/"?rollup@(?<version>[^":\s]+)"?\s*:\s*"?patches\/rollup@[^"\s]+\.patch"?/);
const currentPatchedVersion = patchedMatch?.groups?.version ?? null;
const targetPatchRelPath = `patches/rollup@${targetVersion}.patch`;
const targetPatchAbsPath = path.join(repoRoot, targetPatchRelPath);

const targetPatchExists = await fs.stat(targetPatchAbsPath).then(() => true, () => false);

if (!force && currentPatchedVersion === targetVersion && targetPatchExists) {
    console.log(`rollup@${targetVersion} patch is already up to date (${targetPatchRelPath}).`);
    process.exit(0);
}

console.log(`Updating Rollup patch for rollup@${targetVersion}...`);

// Merging needs the version the patch is for, which is unknown if there is no pnpm patch yet.
const upgradeFrom = currentPatchedVersion !== targetVersion ? currentPatchedVersion : null;
const refresh = spawnSync(path.join(repoRoot, ".devcontainer/dotslash/aspect"), [
    "edit-patches",
    "git",
    `--patch-dir=${path.relative(repoRoot, path.dirname(sourcePatchPath))}`,
    `--repo=${rollupRepo}`,
    ...(upgradeFrom !== null
        ? [`--ref=v${upgradeFrom}`, `--upgrade-to=${targetVersion}`]
        : [`--ref=v${targetVersion}`]),
    "--mode=refresh",
], { cwd: repoRoot, stdio: "inherit" });
if (refresh.error) {
    throw refresh.error;
}
if (refresh.status === editPatchesConflict) {
    console.error(`\n${path.relative(repoRoot, sourcePatchPath)} conflicts with rollup@${targetVersion}.`);
    console.error("Resolve this with the command above, then run this script again.");
    process.exit(1);
}
if (refresh.status !== 0) {
    throw new Error(`Failed to refresh ${path.relative(repoRoot, sourcePatchPath)} (${refresh.status})`);
}

const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "rollup-patch-build-"));
console.log(`Cloning rollup/rollup@v${targetVersion} into ${workDir}...`);
run("git", ["clone", "--depth", "1", "--branch", `v${targetVersion}`, rollupRepo, workDir]);
// Left uncommitted, as the banner of the bundles names the current commit.
run("git", ["apply", sourcePatchPath], { cwd: workDir });

// Ensure pnpm-workspace.yaml does not reference a stale rollup patch before running `pnpm install`
// or `pnpm patch`, as pnpm fails with ERR_PNPM_UNUSED_PATCH if patchedDependencies names a version
// no longer in the dependency graph.
if (currentPatchedVersion && currentPatchedVersion !== targetVersion) {
    const cleanedWorkspaceYaml = workspaceYaml.replace(
        /\n\s*"?rollup@[^":\s]+"?\s*:\s*"?patches\/rollup@[^"\s]+\.patch"?/,
        "",
    );
    await fs.writeFile(pnpmWorkspacePath, cleanedWorkspaceYaml, "utf8");
    const oldPatchPath = path.join(patchesDir, `rollup@${currentPatchedVersion}.patch`);
    await fs.rm(oldPatchPath, { force: true });
}

// Regenerate the lockfile and local node_modules for the target rollup version so `pnpm patch`
// can extract the unpatched upstream package tarball. The old patch mapping was removed above, so
// this install must not use pnpm's CI-default frozen-lockfile mode.
run("./.devcontainer/dotslash/pnpm", ["install", "--ignore-scripts", "--no-frozen-lockfile"], { cwd: repoRoot });

const patchEditDir = path.join(os.tmpdir(), `rollup-patch-edit-${targetVersion}-${process.pid}`);
await fs.rm(patchEditDir, { recursive: true, force: true });
run("./.devcontainer/dotslash/pnpm", ["patch", `rollup@${targetVersion}`, "--edit-dir", patchEditDir], {
    cwd: repoRoot,
});

// Extract the exact build timestamp from the published `dist/rollup.js` license banner so our
// rebuilt bundles produce a minimal diff without banner timestamp churn.
const upstreamRollupJs = await fs.readFile(path.join(patchEditDir, "dist/rollup.js"), "utf8");
const bannerDate = upstreamRollupJs.match(
    /^\s*(?<date>[A-Z][a-z]{2}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT) - commit /m,
)?.groups?.["date"];
const sourceDateEpoch = bannerDate !== undefined
    ? String(Math.floor(Date.parse(bannerDate) / 1000))
    : capture("git", ["log", "-1", "--format=%ct", "HEAD"], { cwd: workDir });

console.log(`Installing Rollup build dependencies in ${workDir}...`);
// Import Rollup's npm `package-lock.json` and install with `nodeLinker=hoisted` so Rollup's
// `fsEventsReplacement` build plugin finds `node_modules/chokidar/lib/fsevents-handler.js` at the
// exact path and version (`chokidar@3.x`) upstream built with.
run(path.join(repoRoot, ".devcontainer/dotslash/pnpm"), ["import"], {
    cwd: workDir,
    env: { ...process.env, npm_config_Minimum_release_age: "0" },
});
run(
    path.join(repoRoot, ".devcontainer/dotslash/pnpm"),
    [
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        "--config.nodeLinker=hoisted",
        "--config.minimumReleaseAge=0",
    ],
    { cwd: workDir },
);

console.log("Building Rollup distribution bundles (CJS + ESM)...");
run(
    path.join(workDir, "node_modules/.bin/rollup"),
    ["--config", "rollup.config.ts", "--configPlugin", "typescript", "--configIsBuildNode", "--forceExit"],
    {
        cwd: workDir,
        env: {
            ...process.env,
            SOURCE_DATE_EPOCH: sourceDateEpoch,
        },
    },
);

const distFilesToCopy = [
    "dist/rollup.d.ts",
    "dist/shared/rollup.js",
    "dist/es/shared/node-entry.js",
];
for (const relPath of distFilesToCopy) {
    await fs.copyFile(path.join(workDir, relPath), path.join(patchEditDir, relPath));
}

console.log(`Committing pnpm patch to ${targetPatchRelPath}...`);
run("./.devcontainer/dotslash/pnpm", ["patch-commit", patchEditDir], { cwd: repoRoot });

await fs.rm(patchEditDir, { recursive: true, force: true });
await fs.rm(workDir, { recursive: true, force: true });

console.log(`Successfully regenerated ${targetPatchRelPath}.`);
