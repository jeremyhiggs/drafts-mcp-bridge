#!/usr/bin/env sh
set -eu

LABEL="local.drafts-mcp-bridge"

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [release-folder]" >&2
  exit 1
fi
if [ ! -x "$ROOT_DIR/drafts-mcp-bridge" ]; then
  ROOT_DIR="$ROOT_DIR/release/drafts-mcp-bridge"
fi
ROOT_DIR="${1:-$ROOT_DIR}"
if [ ! -x "$ROOT_DIR/drafts-mcp-bridge" ]; then
  echo "Missing release folder. Build it with mise run build:release, or pass a release-folder path." >&2
  exit 1
fi
ROOT_DIR="$(CDPATH= cd -- "$ROOT_DIR" && pwd)"
SOURCE_ROOT="$ROOT_DIR"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SERVICE_DIR="$HOME/Library/Application Support/drafts-mcp-bridge"
RELEASES_DIR="$SERVICE_DIR/releases"
LOG_DIR="$HOME/Library/Logs/drafts-mcp-bridge"
STDOUT_LOG="$LOG_DIR/out.log"
STDERR_LOG="$LOG_DIR/err.log"
GUI_DOMAIN="gui/$(id -u)"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
SERVICE_PATH="$PATH"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

xml_escape() {
  printf '%s' "$1" \
    | sed \
      -e 's/&/\&amp;/g' \
      -e 's/</\&lt;/g' \
      -e 's/>/\&gt;/g' \
      -e 's/"/\&quot;/g' \
      -e "s/'/\&apos;/g" \
    | sed 's/[\\&#]/\\&/g'
}

render_template() {
  sed \
    -e "s#__LABEL__#$(xml_escape "$LABEL")#g" \
    -e "s#__WORKING_DIRECTORY__#$(xml_escape "$ROOT_DIR")#g" \
    -e "s#__EXECUTABLE__#$(xml_escape "$BRIDGE_BIN")#g" \
    -e "s#__PATH__#$(xml_escape "$SERVICE_PATH")#g" \
    -e "s#__CONFIG_HOME__#$(xml_escape "$CONFIG_HOME")#g" \
    -e "s#__STDOUT_LOG__#$(xml_escape "$STDOUT_LOG")#g" \
    -e "s#__STDERR_LOG__#$(xml_escape "$STDERR_LOG")#g" \
    "$ROOT_DIR/launchd/$LABEL.plist.template"
}

run_with_service_config() (
  cd "$ROOT_DIR"
  exec env -i HOME="$HOME" XDG_CONFIG_HOME="$CONFIG_HOME" PATH="$SERVICE_PATH" "$BRIDGE_BIN" "$@"
)

wait_for_service_removal() {
  attempts=0
  while :; do
    status=0
    launchctl print "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1 || status=$?
    case "$status" in
      0) ;;
      # launchctl reports an absent job as No such process or Could not find specified service.
      3|113) return 0 ;;
      *)
        echo "Could not confirm $LABEL was unloaded (launchctl print exited $status)." >&2
        return 1
        ;;
    esac
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 10 ]; then
      echo "Timed out waiting for $LABEL to stop." >&2
      return 1
    fi
    sleep 1
  done
}

bootstrap_launch_agent() {
  attempts=0
  while ! launchctl bootstrap "$GUI_DOMAIN" "$PLIST"; do
    attempts=$((attempts + 1))
    if [ "$attempts" -ge 5 ]; then
      echo "Failed to bootstrap $LABEL after $attempts attempts." >&2
      return 1
    fi
    sleep 1
  done
}

require_command launchctl
require_command plutil

if ! RELEASE_VERSION="$("$SOURCE_ROOT/drafts-mcp-bridge" --version)"; then
  echo "The bridge executable could not run. This release requires an Apple Silicon Mac." >&2
  exit 1
fi
if ! printf '%s\n' "$RELEASE_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\+[0-9a-f]{12}$'; then
  echo "The bridge executable reported an invalid release version." >&2
  exit 1
fi
mkdir -p "$RELEASES_DIR"
LOCK_DIR="$SERVICE_DIR/.install.lock"
if ! mkdir "$LOCK_DIR"; then
  echo "Another install is running, or $LOCK_DIR is stale." >&2
  exit 1
fi
NEW_RELEASE=""
cleanup() {
  if [ -n "$NEW_RELEASE" ]; then rm -rf "$NEW_RELEASE"; fi
  rmdir "$LOCK_DIR"
}
trap cleanup EXIT
echo "Installing bridge $RELEASE_VERSION."
ROOT_DIR="$(mktemp -d "$RELEASES_DIR/$RELEASE_VERSION.XXXXXX")"
NEW_RELEASE="$ROOT_DIR"
BRIDGE_BIN="$ROOT_DIR/drafts-mcp-bridge"
for part in drafts-mcp-bridge scripts launchd README.md .env.example package.json NODE-LICENSE.txt THIRD_PARTY_NOTICES.txt; do
  cp -R "$SOURCE_ROOT/$part" "$ROOT_DIR/"
done
TAILSCALE_SERVE="$(run_with_service_config launch-agent-mode)"
if [ "$TAILSCALE_SERVE" = "true" ]; then
  require_command tailscale
fi

mkdir -p "$HOME/Library/LaunchAgents" "$SERVICE_DIR" "$LOG_DIR"
STAGED_PLIST="$ROOT_DIR/$LABEL.plist"
render_template > "$STAGED_PLIST"
plutil -lint "$STAGED_PLIST" >/dev/null

launchctl bootout "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1 || true
wait_for_service_removal

mv -f "$STAGED_PLIST" "$PLIST"
NEW_RELEASE=""

echo "Starting $LABEL."
bootstrap_launch_agent
launchctl enable "$GUI_DOMAIN/$LABEL"
launchctl kickstart -k "$GUI_DOMAIN/$LABEL"
if ! run_with_service_config check --launch-agent; then
  echo "The LaunchAgent is installed, but verification failed. Previous releases were kept." >&2
  echo "Logs: $LOG_DIR" >&2
  exit 1
fi

for old_release in "$RELEASES_DIR"/*; do
  if [ "$old_release" != "$ROOT_DIR" ] && [ -d "$old_release" ] \
    && [ ! -L "$old_release" ] && [ -f "$old_release/package.json" ] \
    && { [ -x "$old_release/drafts-mcp-bridge" ] || [ -f "$old_release/dist/index.mjs" ]; }; then
    rm -rf "$old_release"
  fi
done

echo "Installed and verified $LABEL"
echo "Plist: $PLIST"
echo "Release: $ROOT_DIR"
echo "Logs:  $LOG_DIR"
