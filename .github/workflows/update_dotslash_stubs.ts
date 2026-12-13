import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tools } from "../../.devcontainer/dotslash-tools.mts";

const outDir = path.join(import.meta.dirname, "../../.devcontainer/dotslash");

interface DotSlashStub {
    name?: unknown;
    platforms?: Record<
        string,
        {
            size?: unknown;
            hash?: unknown;
            digest?: unknown;
            format?: unknown;
            path?: unknown;
            providers?: { url?: unknown }[] | undefined;
        }
    >;
}

function expand(template: string, version: string) {
    return template
        .replaceAll("{versionNoV}", version.replace(/^v/, ""))
        .replaceAll("{version}", version);
}

for (const [name, tool] of Object.entries(tools)) {
    const file = path.join(outDir, name);
    let existingStub: DotSlashStub | undefined;
    try {
        const existingContent = await fs.readFile(file, "utf-8");
        existingStub = JSON.parse(existingContent.slice(existingContent.indexOf("\n") + 1)) as DotSlashStub;
    } catch (error) {
        if (
            !(error instanceof SyntaxError
                || error instanceof Error && "code" in error && error.code === "ENOENT")
        ) {
            throw error;
        }
    }
    const isCurrent = existingStub?.name === name
        && Object.entries(tool.platforms).every(([platform, artifact]) => {
            const actual = existingStub.platforms?.[platform];
            return Object.keys(existingStub.platforms ?? {}).length === Object.keys(tool.platforms).length
                && typeof actual?.size === "number"
                && actual.hash === "sha256"
                && typeof actual.digest === "string"
                && /^[0-9a-f]{64}$/.test(actual.digest)
                && actual.format === artifact.format
                && actual.path === expand(artifact.path, tool.version)
                && actual.providers?.length === 1
                && actual.providers[0]?.url === expand(artifact.url, tool.version);
        });
    if (isCurrent) {
        continue;
    }

    const platforms: Record<string, unknown> = {};
    for (const [platform, artifact] of Object.entries(tool.platforms)) {
        const url = expand(artifact.url, tool.version);
        const res = await fetch(url);
        if (!res.ok) {
            throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
        }
        const body = new Uint8Array(await res.arrayBuffer());
        platforms[platform] = {
            size: body.byteLength,
            hash: "sha256",
            digest: createHash("sha256").update(body).digest("hex"),
            ...(artifact.format ? { format: artifact.format } : {}),
            path: expand(artifact.path, tool.version),
            providers: [{ url }],
        };
    }

    const stub = `#!/usr/bin/env dotslash\n${JSON.stringify({ name, platforms }, null, 2)}\n`;
    await fs.writeFile(file, stub, "utf-8");
    await fs.chmod(file, 0o755);
}
