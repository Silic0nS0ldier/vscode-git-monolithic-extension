import * as fs from "node:fs/promises";
import { tools } from "../../.devcontainer/dotslash-tools.mts";

const mapping: Record<string, string> = {
    "darwin_arm64": "darwin-arm64.tar.xz",
    "darwin_amd64": "darwin-x64.tar.xz",
    "linux_arm64": "linux-arm64.tar.xz",
    "linux_ppc64le": "linux-ppc64le.tar.xz",
    "linux_s390x": "linux-s390x.tar.xz",
    "linux_amd64": "linux-x64.tar.xz",
    "windows_amd64": "win-x64.zip",
};

const moduleBazelArg = process.argv[2];
if (moduleBazelArg === undefined) {
    throw new Error("Usage: node .github/workflows/update_bazel_nodejs.ts <path to MODULE.bazel>");
}
const nodeTool = tools["node"];
if (nodeTool === undefined) {
    throw new Error("dotslash-tools.mts has no `node` tool");
}
const nodejsVersion = nodeTool.version.replace(/^v/, "");

const moduleBazelContent = await fs.readFile(moduleBazelArg, "utf-8");
const currentVersion = moduleBazelContent.match(
    /node\.toolchain\([\s\S]*?node_version\s*=\s*"([^"]+)",\n\)/,
)?.[1];
if (currentVersion === nodejsVersion) {
    console.log(`MODULE.bazel already pins Node.js ${nodejsVersion}; nothing to do.`);
    process.exit(0);
}

const res = await fetch(`https://nodejs.org/dist/v${nodejsVersion}/SHASUMS256.txt`);
const text = await res.text();
const lines = text.split("\n").filter(Boolean);
const artifacts = new Map(
    lines.map(line => {
        const [sha, filename] = line.split(/\s+/);
        return [filename, sha];
    }),
);

const processed = new Map<string, [string, string, string | undefined]>();
for (const [k, v] of Object.entries(mapping)) {
    const key = `${nodejsVersion}-${k}`;
    const artifactName = `node-v${nodejsVersion}-${v}`;
    const artifactDir = artifactName.replace(/\.tar\.xz$/, "").replace(/\.zip$/, "");
    const artifactSha = artifacts.get(artifactName);
    processed.set(key, [artifactName, artifactDir, artifactSha]);
}

const updatedModuleBazelContent = moduleBazelContent.replace(
    /node\.toolchain\(.*node_version\s=\s"\d+\.\d+\.\d+",\n\)/s,
    `\
node.toolchain(
    node_repositories = {
        ${
            Array.from(processed.entries())
                .map(([key, [artifactName, artifactDir, artifactSha]]) =>
                    `"${key}": ("${artifactName}", "${artifactDir}", "${artifactSha}"),`
                )
                .join("\n        ")
        }
    },
    node_version = "${nodejsVersion}",
)`,
);
await fs.writeFile(moduleBazelArg, updatedModuleBazelContent, "utf-8");
