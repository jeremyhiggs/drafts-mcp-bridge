#!/usr/bin/env sh
set -eu

ROOT_DIR="${DRAFTS_MCP_BRIDGE_ROOT:-}"
if [ -z "$ROOT_DIR" ]; then
  ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
fi

cd "$ROOT_DIR"
if [ -x ./drafts-mcp-bridge ]; then
  exec ./drafts-mcp-bridge serve "$@"
fi
exec ./node_modules/.bin/tsx src/index.ts "$@"
