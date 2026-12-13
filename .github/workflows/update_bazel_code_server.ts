import * as fs from "node:fs/promises";

// code-server is the source of truth for the VS Code version this repo targets. Its
// releases are cut from upstream VS Code, so they land a few days later; deriving
// `engines.vscode` from the pinned release keeps the extension floor and the
// integration test host from drifting apart.

interface GitHubRelease {
    body?: string | null;
    assets: { name: string; digest?: string | null }[];
}

interface NpmPackument {
    versions?: Record<string, unknown>;
}

interface VSCodePackageJson {
    dependencies?: Record<string, string>;
}

const repoRoot = new URL("../../", import.meta.url);
const moduleBazelPath = new URL("MODULE.bazel", repoRoot);
const packageJsonPath = new URL("extension/vsix/package.json", repoRoot);
const extensionPackageJsonPath = new URL("extension/package.json", repoRoot);

// Repo name in MODULE.bazel -> code-server release asset platform.
const PLATFORMS: Record<string, string> = {
    code_server_linux_x64: "linux-amd64",
    code_server_linux_arm64: "linux-arm64",
};

let moduleBazelContent = await fs.readFile(moduleBazelPath, "utf-8");

const releaseMatch = moduleBazelContent.match(
    /_CODE_SERVER_RELEASE = "(?<release>(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+))"/,
);
const releaseGroups = releaseMatch?.groups;
if (
    releaseGroups?.["release"] === undefined
    || releaseGroups["major"] !== "4"
    || releaseGroups["minor"] === undefined
    || releaseGroups["patch"] === undefined
) {
    throw new Error("Could not find _CODE_SERVER_RELEASE in MODULE.bazel");
}
const release = releaseGroups["release"];

// The integration host already guards this 4.x.y -> 1.x.y relationship.
// Use the pin-derived version to avoid contacting GitHub on unrelated Renovate PRs.
const vscodeVersion = `1.${releaseGroups["minor"]}.${releaseGroups["patch"]}`;
const packageJsonContent = await fs.readFile(packageJsonPath, "utf-8");
const engineRe = /("engines"\s*:\s*\{[^}]*"vscode"\s*:\s*")[^"]*(")/;
const currentVscodeVersion = packageJsonContent.match(/"engines"\s*:\s*\{[^}]*"vscode"\s*:\s*"\^([^"]+)"/)?.[1];
if (currentVscodeVersion === vscodeVersion) {
    console.log(`code-server ${release} and VS Code ${vscodeVersion} are already pinned; nothing to do.`);
    process.exit(0);
}

const releaseRes = await fetch(
    `https://api.github.com/repos/coder/code-server/releases/tags/v${release}`,
    { headers: { accept: "application/vnd.github+json" } },
);
if (!releaseRes.ok) {
    throw new Error(`Failed to fetch code-server release v${release}: ${releaseRes.status}`);
}
const releaseJson = await releaseRes.json() as GitHubRelease;

// Release notes open with the bundled build, e.g. "Code v1.132.0". The 4.x.y <-> 1.x.y
// alignment is a convention, so read the version rather than deriving it from the tag.
const releaseVscodeVersion = releaseJson.body?.match(/Code v(?<version>\d+\.\d+\.\d+)/)?.groups?.["version"];
if (releaseVscodeVersion === undefined) {
    throw new Error(`code-server v${release} release notes do not state the bundled Code version`);
}
if (releaseVscodeVersion !== vscodeVersion) {
    throw new Error(
        `code-server v${release} release notes bundle VS Code ${releaseVscodeVersion}, expected ${vscodeVersion}`,
    );
}

const assetsByName = new Map(releaseJson.assets.map(asset => [asset.name, asset]));
for (const [repoName, platform] of Object.entries(PLATFORMS)) {
    const assetName = `code-server-${release}-${platform}.tar.gz`;
    const asset = assetsByName.get(assetName);
    if (!asset) {
        throw new Error(`code-server v${release} has no ${assetName}`);
    }
    const sha256 = asset.digest?.replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(sha256 ?? "")) {
        throw new Error(`code-server v${release} exposes no sha256 digest for ${assetName}`);
    }

    // buildifier alphabetises attributes, so match the whole block by name and
    // substitute within it rather than assuming a fixed attribute order.
    const blockRe = new RegExp(`http_archive\\(\\s*name = "${repoName}",[\\s\\S]*?\\n\\)`);
    const blockMatch = moduleBazelContent.match(blockRe);
    if (!blockMatch) {
        throw new Error(`Could not find http_archive block for ${repoName} in MODULE.bazel`);
    }
    const updatedBlock = blockMatch[0].replace(/sha256\s*=\s*"[^"]*"/, `sha256 = "${sha256}"`);
    moduleBazelContent = moduleBazelContent.replace(blockMatch[0], () => updatedBlock);
}

await fs.writeFile(moduleBazelPath, moduleBazelContent, "utf-8");

// Rewritten in place, rather than via JSON.stringify, to leave the rest of the
// (generated contribution point heavy) manifest untouched.
if (!engineRe.test(packageJsonContent)) {
    throw new Error("Could not find engines.vscode in extension/vsix/package.json");
}
await fs.writeFile(
    packageJsonPath,
    packageJsonContent.replace(engineRe, `$1^${vscodeVersion}$2`),
    "utf-8",
);

// `@types/vscode` gates which APIs the extension can compile against, so it must never
// describe a build newer than the host. It is not published for every VS Code release
// (there is no 1.132.0, for instance), so take the newest one at or below the bundled
// build. The pin is exact: a caret would let a later `pnpm install` resolve past the host.
const typesRes = await fetch("https://registry.npmjs.org/@types/vscode", {
    headers: { accept: "application/vnd.npm.install-v1+json" },
});
if (!typesRes.ok) {
    throw new Error(`Failed to fetch @types/vscode versions: ${typesRes.status}`);
}
const typesJson = await typesRes.json() as NpmPackument;

const toParts = (version: string) => version.split(".").map(Number);
const compare = (a: string, b: string) => {
    const [aParts, bParts] = [toParts(a), toParts(b)];
    for (let i = 0; i < 3; i++) {
        const [aPart = 0, bPart = 0] = [aParts[i], bParts[i]];
        if (aPart !== bPart) {
            return aPart - bPart;
        }
    }
    return 0;
};

const typesVersion = Object.keys(typesJson.versions ?? {})
    .filter(version => /^\d+\.\d+\.\d+$/.test(version) && compare(version, vscodeVersion) <= 0)
    .sort(compare)
    .at(-1);
if (!typesVersion) {
    throw new Error(`No @types/vscode release at or below VS Code ${vscodeVersion}`);
}

const extensionPackageJsonContent = await fs.readFile(extensionPackageJsonPath, "utf-8");
const typesRe = /("@types\/vscode"\s*:\s*")[^"]*(")/;
if (!typesRe.test(extensionPackageJsonContent)) {
    throw new Error("Could not find @types/vscode in extension/package.json");
}

// `@vscode/diff` is an experimental prerelease series, so follow the build VS Code ships rather
// than every publish. The pin is exact: a caret would admit later prereleases of the same version.
const vscodePackageRes = await fetch(
    `https://raw.githubusercontent.com/microsoft/vscode/${vscodeVersion}/package.json`,
);
if (!vscodePackageRes.ok) {
    throw new Error(`Failed to fetch VS Code ${vscodeVersion} package.json: ${vscodePackageRes.status}`);
}
const vscodeDiffVersion = (await vscodePackageRes.json() as VSCodePackageJson).dependencies?.["@vscode/diff"];
if (vscodeDiffVersion === undefined || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(vscodeDiffVersion)) {
    throw new Error(`VS Code ${vscodeVersion} has no exact @vscode/diff dependency, found "${vscodeDiffVersion}"`);
}
const diffRe = /("@vscode\/diff"\s*:\s*")[^"]*(")/;
if (!diffRe.test(extensionPackageJsonContent)) {
    throw new Error("Could not find @vscode/diff in extension/package.json");
}

await fs.writeFile(
    extensionPackageJsonPath,
    extensionPackageJsonContent
        .replace(typesRe, `$1${typesVersion}$2`)
        .replace(diffRe, `$1${vscodeDiffVersion}$2`),
    "utf-8",
);

console.log(
    `Pinned code-server ${release} (VS Code ${vscodeVersion}, @types/vscode ${typesVersion}, `
        + `@vscode/diff ${vscodeDiffVersion}).`,
);
