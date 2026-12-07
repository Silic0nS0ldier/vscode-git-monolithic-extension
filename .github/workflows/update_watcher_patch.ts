import { execFileSync, spawnSync, type SpawnSyncOptions } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const extensionPackagePath = path.join(repoRoot, "extension/package.json");
const workspacePath = path.join(repoRoot, "pnpm-workspace.yaml");
const patchesDir = path.join(repoRoot, "patches");
const sourcePatchesDir = path.join(patchesDir, "watcher");
const defaultWorkDir = path.join(os.tmpdir(), "watcher-patch-build");

const args = process.argv.slice(2);
let force = false;
let workDir = defaultWorkDir;

for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    if (argument === "--force") {
        force = true;
    } else if (argument === "--work-dir") {
        const next = args[++index];
        if (!next) {
            throw new Error("--work-dir requires a path argument");
        }
        workDir = path.resolve(next);
    } else if (argument.startsWith("--work-dir=")) {
        workDir = path.resolve(argument.slice("--work-dir=".length));
    } else if (argument === "--help" || argument === "-h") {
        console.log(
            [
                "Usage: node .github/workflows/update_watcher_patch.ts [options]",
                "",
                "Options:",
                "  --force             Rebuild the pnpm patch even if the version already matches",
                "  --work-dir <dir>    Directory for the upstream watcher checkout",
                `                      (default: ${defaultWorkDir})`,
            ].join("\n"),
        );
        process.exit(0);
    } else {
        throw new Error(`Unknown argument: ${argument}`);
    }
}

function run(command: string, commandArgs: string[], options: SpawnSyncOptions = {}) {
    const result = spawnSync(command, commandArgs, {
        stdio: "inherit",
        ...options,
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`Command failed (${result.status}): ${command} ${commandArgs.join(" ")}`);
    }
}

const extensionPackage = JSON.parse(await fs.readFile(extensionPackagePath, "utf8")) as {
    dependencies?: Record<string, string>;
};
const targetVersion = extensionPackage.dependencies?.watcher;
if (!targetVersion || !/^\d+\.\d+\.\d+$/.test(targetVersion)) {
    throw new Error(`Could not determine pinned watcher version in ${extensionPackagePath}`);
}

const workspaceYaml = await fs.readFile(workspacePath, "utf8");
const patchedMatch = workspaceYaml.match(
    /"?watcher@(?<version>[^":\s]+)"?\s*:\s*"?patches\/watcher@[^"\s]+\.patch"?/,
);
const currentPatchedVersion = patchedMatch?.groups?.version ?? null;
const targetPatchPath = path.join(patchesDir, `watcher@${targetVersion}.patch`);
const targetPatchExists = await fs.stat(targetPatchPath).then(() => true, () => false);

if (!force && currentPatchedVersion === targetVersion && targetPatchExists) {
    console.log(`watcher@${targetVersion} patch is already up to date.`);
    process.exit(0);
}

await fs.rm(workDir, { recursive: true, force: true });
await fs.mkdir(path.dirname(workDir), { recursive: true });

console.log(`Cloning fabiospampinato/watcher@v${targetVersion} into ${workDir}...`);
run("git", [
    "clone",
    "--depth",
    "1",
    "--branch",
    `v${targetVersion}`,
    "https://github.com/fabiospampinato/watcher.git",
    workDir,
]);

const sourcePatches = (await fs.readdir(sourcePatchesDir))
    .filter(file => /^\d\d-.*\.patch$/.test(file))
    .sort();
if (sourcePatches.length === 0) {
    throw new Error(`No ordered source patches found in ${sourcePatchesDir}.`);
}

for (const sourcePatch of sourcePatches) {
    const sourcePatchPath = path.join(sourcePatchesDir, sourcePatch);
    console.log(`Applying ${path.relative(repoRoot, sourcePatchPath)}...`);
    run("git", ["apply", sourcePatchPath], { cwd: workDir });
}

console.log(`Installing watcher build dependencies in ${workDir}...`);
run(
    "./.devcontainer/dotslash/pnpm",
    [
        "add",
        "--save-dev",
        "--ignore-scripts",
        "--config.minimumReleaseAge=0",
        "@types/node@20.4.6",
        "tsex@3.2.1",
        "typescript@5.1.6",
    ],
    { cwd: workDir },
);
run(
    "./.devcontainer/dotslash/pnpm",
    ["add", "--save-prod", "--ignore-scripts", "--config.minimumReleaseAge=0", "tiny-readdir@3.1.2"],
    { cwd: workDir },
);

console.log("Building watcher distribution files...");
const tsconfigPath = path.join(workDir, "tsconfig.json");
const tsconfig = JSON.parse(await fs.readFile(tsconfigPath, "utf8")) as { include?: string[] };
tsconfig.include = ["src"];
await fs.writeFile(tsconfigPath, `${JSON.stringify(tsconfig, undefined, 2)}\n`);
run("node", ["node_modules/typescript/bin/tsc", "--outDir", "dist"], { cwd: workDir });
run("node", ["node_modules/tsex/dist/bin.js", "transform"], { cwd: workDir });

if (currentPatchedVersion && currentPatchedVersion !== targetVersion) {
    const cleanedWorkspaceYaml = workspaceYaml.replace(
        /\n\s*"?watcher@[^":\s]+"?\s*:\s*"?patches\/watcher@[^"\s]+\.patch"?/,
        "",
    );
    await fs.writeFile(workspacePath, cleanedWorkspaceYaml);
    await fs.rm(path.join(patchesDir, `watcher@${currentPatchedVersion}.patch`), { force: true });
    run("./.devcontainer/dotslash/pnpm", ["install", "--ignore-scripts", "--no-frozen-lockfile"], { cwd: repoRoot });
}

const patchEditDir = path.join(os.tmpdir(), `watcher-patch-edit-${targetVersion}-${process.pid}`);
await fs.rm(patchEditDir, { recursive: true, force: true });
run("./.devcontainer/dotslash/pnpm", ["patch", `watcher@${targetVersion}`, "--edit-dir", patchEditDir], {
    cwd: repoRoot,
});
await fs.rm(path.join(patchEditDir, "dist"), { recursive: true, force: true });
await fs.cp(path.join(workDir, "dist"), path.join(patchEditDir, "dist"), { recursive: true });

console.log(`Committing pnpm patch to ${path.relative(repoRoot, targetPatchPath)}...`);
run("./.devcontainer/dotslash/pnpm", ["patch-commit", patchEditDir], { cwd: repoRoot });

await fs.rm(patchEditDir, { recursive: true, force: true });
await fs.rm(workDir, { recursive: true, force: true });

execFileSync("git", ["diff", "--check", "--", path.relative(repoRoot, targetPatchPath)], {
    cwd: repoRoot,
    stdio: "inherit",
});

console.log(`Successfully regenerated ${path.relative(repoRoot, targetPatchPath)}.`);
