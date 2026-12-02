# Watcher patches

This directory contains ordered source patches for
[`fabiospampinato/watcher`](https://github.com/fabiospampinato/watcher). They are the canonical
changes for the package; [`../watcher@2.3.1.patch`](../watcher@2.3.1.patch) is generated from the
`dist/` output and is the patch pnpm consumes.

The source patches are intentionally separate:

1. `01-node-esm-and-tiny-readdir.patch` adds ESM-compatible local import specifiers and adapts the
   declarations to `tiny-readdir` v3.
2. `02-inline-enums.patch` replaces `const enum` declarations with type-only literal unions and
   inlines their runtime values.
3. `03-index-polled-paths.patch` indexes polled paths by component so unlinking a directory only
   visits its tracked descendants.
4. `04-index-watcher-paths.patch` reuses that index for active watcher folders, avoiding a full
   watcher scan when a directory is removed.

## Regenerating the pnpm patch

Run:

```sh
node .github/workflows/update_watcher_patch.mjs --force
```

The script:

1. checks out the watcher tag matching `extension/package.json`;
2. applies every numbered patch in `patches/watcher/` in order;
3. builds `dist/` with the toolchain versions used for watcher 2.3.1;
4. starts a pnpm patch directory from the dependency in this workspace;
5. replaces that package's `dist/` with the rebuilt output and runs `pnpm patch-commit`.

When updating watcher itself, first attempt to rebase the source patches onto the new tag. Do not
edit the generated `patches/watcher@<version>.patch` directly.
