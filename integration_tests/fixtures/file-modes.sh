#!/usr/bin/env bash
# shellcheck shell=bash
# Repository state for `src/file-modes.test.ts`: changes to modes alone, and files replaced by symbolic links.
set -euo pipefail

git_bin="$1"
workspace="$2"

git() { "$git_bin" -C "$workspace" "$@"; }

printf '#!/bin/sh\necho hello\n' >"$workspace/script.sh"
echo "becomes a link" >"$workspace/unstaged-link.txt"
echo "becomes a link" >"$workspace/staged-link.txt"
echo "target" >"$workspace/target.txt"
echo "before" >"$workspace/content.txt"
git add -- script.sh unstaged-link.txt staged-link.txt target.txt content.txt
git commit --message "Initial commit"

chmod +x "$workspace/script.sh"
rm "$workspace/unstaged-link.txt" "$workspace/staged-link.txt"
ln -s target.txt "$workspace/unstaged-link.txt"
ln -s target.txt "$workspace/staged-link.txt"
git add -- staged-link.txt
echo "after" >"$workspace/content.txt"
