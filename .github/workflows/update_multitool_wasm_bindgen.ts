import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";

interface MultitoolBinary {
    kind: string;
    url: string;
    file: string;
    sha256: string;
    os: string;
    cpu: string;
}

type MultitoolLockfile = Record<string, { binaries: MultitoolBinary[] } | undefined>;

const repoRoot = new URL("../../", import.meta.url);
const cargoTomlPath = new URL("Cargo.toml", repoRoot);
const lockfilePath = new URL("multitool.lock.json", repoRoot);

// multitool platform -> wasm-bindgen release target triple. musl builds are static, so they
// run regardless of the host glibc.
const TARGETS = [
    { os: "linux", cpu: "arm64", triple: "aarch64-unknown-linux-musl" },
    { os: "linux", cpu: "x86_64", triple: "x86_64-unknown-linux-musl" },
    { os: "macos", cpu: "arm64", triple: "aarch64-apple-darwin" },
    { os: "macos", cpu: "x86_64", triple: "x86_64-apple-darwin" },
];

const cargoToml = await fs.readFile(cargoTomlPath, "utf-8");
const version = cargoToml.match(
    /^\s*wasm-bindgen\s*=\s*\{[^}]*\bversion\s*=\s*"=([^"]+)"/m,
)?.[1];
if (version === undefined) {
    throw new Error("Could not find an exact `wasm-bindgen` workspace dependency in Cargo.toml");
}

const lockfile = JSON.parse(await fs.readFile(lockfilePath, "utf-8")) as MultitoolLockfile;
const wasmBindgen = lockfile["wasm-bindgen"];
if (!wasmBindgen) {
    throw new Error("multitool.lock.json has no `wasm-bindgen` tool");
}
const expectedBinaries = TARGETS.map(({ os, cpu, triple }) => {
    const name = `wasm-bindgen-${version}-${triple}`;
    return {
        kind: "archive",
        url: `https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${version}/${name}.tar.gz`,
        file: `${name}/wasm-bindgen`,
        os,
        cpu,
    };
});
const isCurrent = wasmBindgen.binaries.length === expectedBinaries.length
    && expectedBinaries.every(expected =>
        wasmBindgen.binaries.some(actual =>
            actual.kind === expected.kind
            && actual.url === expected.url
            && actual.file === expected.file
            && actual.os === expected.os
            && actual.cpu === expected.cpu
            && /^[0-9a-f]{64}$/.test(actual.sha256)
        )
    );
if (isCurrent) {
    console.log(`multitool.lock.json already pins wasm-bindgen ${version}; nothing to do.`);
    process.exit(0);
}

const binaries: MultitoolBinary[] = [];
for (const expected of expectedBinaries) {
    const { url, file, os, cpu } = expected;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`);
    }
    binaries.push({
        kind: "archive",
        url,
        file,
        sha256: createHash("sha256").update(new Uint8Array(await res.arrayBuffer())).digest("hex"),
        os,
        cpu,
    });
}

wasmBindgen.binaries = binaries;
await fs.writeFile(lockfilePath, `${JSON.stringify(lockfile, null, 2)}\n`, "utf-8");

console.log(`Pinned wasm-bindgen ${version} in multitool.lock.json.`);
