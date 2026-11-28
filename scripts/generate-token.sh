#!/usr/bin/env sh
set -eu

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

if [ -x ./drafts-mcp-bridge ]; then
  exec ./drafts-mcp-bridge token "$@"
fi
exec ./node_modules/.bin/tsx src/generate-token.ts "$@"
