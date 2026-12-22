#!/bin/sh
# Set up (or bring up to date) this repo's dsh plugins on a Mac, as far as can be automated.
#
#   ./scripts/bootstrap.sh            from a clone of this repo; safe to rerun after git pull
#
# It:
#   1. checks for Homebrew, then installs Node.js 22.19+ and the DeepSeek Harness Desktop
#      app (Homebrew cask deepseek-harness) when they are missing
#   2. opens Desktop once if its profile does not exist yet, so the app creates it
#   3. quits Desktop (dsh will not change the profile's plugins while it runs)
#   4. sets the repo's commit hook (.githooks), installs each plugin's dependencies exactly as
#      locked (npm ci), builds and tests them
#   5. starts your profiles/ from profiles/example/ when you have none, pushes it into ~/.dsh and links the plugins (npm run profile:push)
#   6. checks the result (npm run doctor) and reopens Desktop
#
# It stops at the first step that fails, and names that step, so a failed test is not mistaken
# for a setup that went through: the profile push and doctor come after the tests.
#
# Not automated: Homebrew itself and API keys.
# Enter the keys in Desktop (Settings -> Models) when doctor asks for them.
#
# Options: --no-open (leave Desktop closed at the end), --skip-tests.
# Environment: DSH_APP (the app's path), DSH_HOME (default ~/.dsh). The app is found, quit and
# opened as the stock DeepSeek Harness (its process name and bundle id), not a renamed build.
set -eu

APP="${DSH_APP:-/Applications/DeepSeek Harness.app}"
APP_ID=com.deepseek.dsh
PROFILE="${DSH_HOME:-$HOME/.dsh}/profiles/desktop/package.json"
REPO=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
OPEN_AT_END=1
RUN_TESTS=1
for arg in "$@"; do
  case "$arg" in
    --no-open) OPEN_AT_END=0 ;;
    --skip-tests) RUN_TESTS=0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

STEP=start
step() { STEP="$*"; printf '\n==> %s\n' "$*"; }
# set -eu stops at the first failing command; say which step that was, and that the later ones
# (the profile push among them) did not run.
on_exit() {
  status=$?
  [ "$status" = 0 ] && return
  [ "$STEP" = Check ] && return
  printf '\nbootstrap: stopped in step "%s" (exit %s); the steps after it did not run.\n' "$STEP" "$status" >&2
  case "$STEP" in
    Plugins:*) [ "$RUN_TESTS" = 1 ] && printf 'bootstrap: if the tests failed, run npm test to see which; ./scripts/bootstrap.sh --skip-tests goes on without them.\n' >&2 ;;
  esac
}
trap on_exit EXIT
die() { printf 'bootstrap: %s\n' "$*" >&2; exit 1; }
desktop_running() { pgrep -f "$APP/Contents/MacOS/DeepSeek Harness" >/dev/null 2>&1; }
quit_desktop() {
  desktop_running || return 0
  echo "quitting DeepSeek Harness"
  osascript -e "quit app id \"$APP_ID\"" >/dev/null 2>&1 || true
  i=0
  while desktop_running; do
    i=$((i + 1)); [ "$i" -gt 60 ] && die "Desktop did not quit within 60 s; quit it (Cmd+Q) and run this again"
    sleep 1
  done
}

[ "$(uname -s)" = Darwin ] || die "this script is for macOS"
[ "$(uname -m)" = arm64 ] || die "DeepSeek Harness Desktop needs an Apple silicon Mac"

step "Prerequisites"
command -v brew >/dev/null 2>&1 || die 'Homebrew is missing. Install it from https://brew.sh, then run this again.'
node_ok() { command -v node >/dev/null 2>&1 && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)'; }
if node_ok; then echo "node $(node --version)"; else echo "installing Node.js"; brew install node; node_ok || die "Node.js 22.19+ is still not on PATH"; fi
if [ -d "$APP" ]; then
  echo "DeepSeek Harness $(defaults read "$APP/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || echo '(version unknown)')"
else
  echo "installing DeepSeek Harness (Homebrew cask)"
  brew install --cask deepseek-harness
fi

step "Desktop profile"
if [ -f "$PROFILE" ]; then
  echo "found $PROFILE"
else
  echo "opening Desktop once so it creates its profile"
  open -b "$APP_ID"
  i=0
  until [ -f "$PROFILE" ]; do
    i=$((i + 1)); [ "$i" -gt 180 ] && die "Desktop did not create $PROFILE within 3 minutes; open it, finish any first-run screen, and run this again"
    sleep 1
  done
  sleep 5
fi
quit_desktop

step "Plugins: install, build, test"
cd "$REPO"
git config core.hooksPath .githooks
for dir in plugins/*/; do
  [ -f "$dir/package.json" ] || continue
  echo "-- $dir"
  if [ -f "$dir/package-lock.json" ]; then npm --prefix "$dir" ci --no-audit --no-fund; else npm --prefix "$dir" install --no-audit --no-fund; fi
done
if [ "$RUN_TESTS" = 1 ]; then npm test; else npm run build; fi

step "Profile"
npm run profile:push

step "Check"
doctor_status=0
npm run --silent doctor || doctor_status=$?

if [ "$OPEN_AT_END" = 1 ]; then
  step "Opening Desktop"
  open -b "$APP_ID"
fi
# Every step ran: doctor's own output says what it found.
trap - EXIT
exit "$doctor_status"
