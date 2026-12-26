import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";

// Completes bumps of the GitHub source archives in MODULE.aspect, of which Renovate only updates the
// tag in the URL.

const moduleAspectPath = new URL("../../MODULE.aspect", import.meta.url);
const original = await fs.readFile(moduleAspectPath, "utf-8");

function replaceAttribute(block: string, name: string, value: string) {
    const attribute = new RegExp(`(\\b${name}\\s*=\\s*)"[^"]*"`);
    if (!attribute.test(block)) {
        throw new Error(`Could not find ${name} in MODULE.aspect block:\n${block}`);
    }
    return block.replace(attribute, (_, assignment: string) => `${assignment}"${value}"`);
}

let updated = original;
for (const [block] of original.matchAll(/^axl_archive_dep\([\s\S]*?^\)/gm)) {
    const { url, repo, tag } = block.match(
        /"(?<url>https:\/\/github\.com\/[^/"]+\/(?<repo>[^/"]+)\/archive\/refs\/tags\/(?<tag>[^"]+)\.tar\.gz)"/,
    )?.groups ?? {};
    if (url === undefined || repo === undefined || tag === undefined) {
        throw new Error(`Could not find a GitHub source archive in MODULE.aspect block:\n${block}`);
    }

    // The archive's directory names the version, so it is outdated only if the URL was bumped. An
    // unchanged URL must keep its integrity, or a tag being moved would go unnoticed.
    const directory = `${repo}-${tag.replace(/^v(?=\d)/, "")}`;
    if (block.includes(`"${directory}"`)) {
        console.log(`MODULE.aspect already matches ${repo} ${tag}; nothing to do.`);
        continue;
    }

    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
    }
    const digest = createHash("sha512").update(new Uint8Array(await res.arrayBuffer())).digest("base64");
    const updatedBlock = replaceAttribute(
        replaceAttribute(block, "integrity", `sha512-${digest}`),
        "strip_prefix",
        directory,
    );
    updated = updated.replace(block, () => updatedBlock);
    console.log(`Updated ${repo} to ${tag} in MODULE.aspect.`);
}

if (updated !== original) {
    await fs.writeFile(moduleAspectPath, updated, "utf-8");
}
