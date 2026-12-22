#!/bin/sh
# Remove Apps Agent (dsh-apps) and dsh-whitelabel from DeepSeek Harness's Desktop profile.
#
#   sh uninstall.sh [--no-open]
#
# It quits the app, backs up the profile's files as install.sh does, removes the plugins
# with the app's own dsh command (which also takes them out of the bundle list), and reopens
# the app. It leaves the app, your sessions, your settings and the backups alone; nothing
# install.sh added needs restoring by hand.
#
# Environment: DSH_APP (the app's path), DSH_HOME (default ~/.dsh).
# It runs as the user whose ~/.dsh it changes, and refuses root.
set -eu

PLUGINS='dsh-apps dsh-whitelabel'
APP="${DSH_APP:-/Applications/DeepSeek Harness.app}"
OPEN_AT_END=1
for arg in "$@"; do
  case "$arg" in
    --no-open) OPEN_AT_END=0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nApps Agent uninstaller: %s\n' "$*" >&2; exit 1; }

# As root, what it writes in ~/.dsh would belong to root, and the app would open in no one's session.
[ "$(id -u)" != 0 ] || die "run it as yourself, not as root (no sudo)"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME/profiles/desktop"
DSH="$APP/Contents/Resources/runtime/cli/bin/dsh"

[ -x "$DSH" ] || die "DeepSeek Harness is not installed at $APP"
[ -f "$PROFILE_DIR/package.json" ] || die "there is no Desktop profile at $PROFILE_DIR; nothing to remove"

# Only what is installed: pnpm refuses to remove a package the profile does not have.
deps=$(plutil -extract dependencies json -o - "$PROFILE_DIR/package.json" 2>/dev/null || true)
present=''
for p in $PLUGINS; do
  case "$deps" in *"\"$p\""*) present="$present $p" ;; esac
done
if [ -z "$present" ]; then
  echo "Apps Agent and whitelabel are not installed; nothing to remove"
  exit 0
fi

desktop_running() { pgrep -f "$APP/Contents/MacOS/DeepSeek Harness" >/dev/null 2>&1; }
step "Quitting DeepSeek Harness"
if desktop_running; then
  osascript -e "tell application \"$APP\" to quit" >/dev/null 2>&1 || true
  i=0
  while desktop_running; do
    i=$((i + 1)); [ "$i" -gt 60 ] && die "DeepSeek Harness did not quit within a minute; quit it (Cmd+Q) and run this again"
    sleep 1
  done
fi

step "Backup"
backup="$DSH_HOME/apps-installer/backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$backup"
for f in package.json pnpm-lock.yaml cordis.patch.yml; do
  [ -f "$PROFILE_DIR/$f" ] && cp -p "$PROFILE_DIR/$f" "$backup/$f"
done
echo "$backup"

step "Remove"
# shellcheck disable=SC2086 # present is a list of package names
env DSH_HOME="$DSH_HOME" "$DSH" plugin --profile desktop remove $present \
  || die "removing the plugins failed; the details are in $PROFILE_DIR/.plugin-manager/logs"
echo "removed:$present"

if [ "$OPEN_AT_END" = 1 ]; then
  step "Opening DeepSeek Harness"
  open "$APP"
fi
