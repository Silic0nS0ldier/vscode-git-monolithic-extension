#!/usr/bin/env bash
# shellcheck shell=bash
# Runs the pinned browserless_chromium container as a shared external instance,
# authenticated with the hash of the runc_binary executable.
set -euo pipefail

# Keep the symlink path intact: the runc_binary launcher looks up its sidecar
# `.launch.json` next to argv[0] and resolves image layers from RUNFILES_DIR.
if [[ -z "${RUNFILES_DIR:-}" && -z "${RUNFILES_MANIFEST_FILE:-}" ]]; then
    if [[ -d "${0}.runfiles" ]]; then
        export RUNFILES_DIR="${0}.runfiles"
    else
        RUNFILES_DIR="$(cd .. && pwd)"
        export RUNFILES_DIR
    fi
fi

browserless_bin="$1"
token_file="$2"
shift 2

token="$(tr -d '[:space:]' <"$token_file")"
port="${PORT:-3000}"

echo "Starting external browserless on ws://127.0.0.1:${port}" >&2

exec "$browserless_bin" \
    --env "PORT=${port}" \
    --env "TOKEN=${token}" \
    "$@"
