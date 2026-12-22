#!/bin/sh
# Install Apps Agent (dsh-apps) and dsh-whitelabel into DeepSeek Harness on a Mac, for people who
# are not developers: no Homebrew, git, Node or build. Safe to run again (it updates).
#
#   sh install.sh                       the release this copy was published with
#   sh install.sh --from <URL> --version <x.y.z>   another release (or a local test server)
#
# What it does, step by step: installer/README.md.
#
# It changes only ~/.dsh and, when the app is missing, /Applications; never the app itself.
# It does not set up a model: enter a model provider's key in the app (Settings -> Models).
#
# Options: --from <URL> (the folder the tarballs are in), --version <x.y.z>, --no-open.
# Environment: DSH_APP (the app's path), DSH_HOME (default ~/.dsh).
# It runs as the user whose ~/.dsh it changes, and refuses root.
# The plugin list is also written elsewhere: docs/development.md, *Adding or removing a plugin*.
set -eu

# The release pipeline writes these two lines; a copy that still holds the placeholders
# needs --from and --version.
RELEASE_URL='__RELEASE_URL__'
VERSION='__VERSION__'

PLUGINS='dsh-apps dsh-whitelabel'
APP="${DSH_APP:-/Applications/DeepSeek Harness.app}"
FEED='https://download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml'
OPEN_AT_END=1
while [ $# -gt 0 ]; do
  case "$1" in
    --from) [ $# -ge 2 ] || { echo "--from needs a URL" >&2; exit 2; }; RELEASE_URL=${2%/}; shift 2 ;;
    --version) [ $# -ge 2 ] || { echo "--version needs a version" >&2; exit 2; }; VERSION=$2; shift 2 ;;
    --no-open) OPEN_AT_END=0; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nApps Agent installer: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die "this installer is for macOS"
[ "$(uname -m)" = arm64 ] || die "DeepSeek Harness needs a Mac with Apple silicon"
case "$RELEASE_URL$VERSION" in *__*) die "this copy of the installer names no release; run it with --from <URL> --version <x.y.z>" ;; esac

# As root, what it writes in ~/.dsh would belong to root, and the app would open in no one's session.
[ "$(id -u)" != 0 ] || die "run it as yourself, not as root (no sudo)"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME/profiles/desktop"
DSH="$APP/Contents/Resources/runtime/cli/bin/dsh"

desktop_running() { pgrep -f "$APP/Contents/MacOS/DeepSeek Harness" >/dev/null 2>&1; }
quit_desktop() {
  desktop_running || return 0
  echo "quitting DeepSeek Harness"
  osascript -e "tell application \"$APP\" to quit" >/dev/null 2>&1 || true
  i=0
  while desktop_running; do
    i=$((i + 1)); [ "$i" -gt 60 ] && die "DeepSeek Harness did not quit within a minute; quit it (Cmd+Q) and run this again"
    sleep 1
  done
}

step "DeepSeek Harness"
if [ -d "$APP" ]; then
  echo "found $APP"
else
  echo "not installed; downloading the current stable release from DeepSeek"
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl -fsSL "$FEED" -o "$work/feed.yml" || die "could not reach DeepSeek's download feed ($FEED)"
  # The feed lists the zip after `path:` and its digest after the last `sha512:`, each on the next line.
  zip_url=$(awk '/^path:/{getline; gsub(/^[ \t]+/, ""); print; exit}' "$work/feed.yml")
  zip_sha=$(awk '/^sha512:/{getline; gsub(/^[ \t]+/, ""); s=$0} END{print s}' "$work/feed.yml")
  case "$zip_url" in https://download.deepseek.com/*.zip) ;; *) die "DeepSeek's feed did not name a download" ;; esac
  [ -n "$zip_sha" ] || die "DeepSeek's feed gave no checksum"
  curl -fL --progress-bar "$zip_url" -o "$work/app.zip" || die "the download failed: $zip_url"
  [ "$(openssl dgst -sha512 -binary "$work/app.zip" | base64)" = "$zip_sha" ] || die "the download does not match DeepSeek's checksum; run this again"
  ditto -x -k "$work/app.zip" "$work/unzipped"
  [ -d "$work/unzipped/DeepSeek Harness.app" ] || die "the download holds no DeepSeek Harness.app"
  dest=$(dirname "$APP")
  [ -w "$dest" ] || die "cannot write to $dest; sign in as an administrator, or drag DeepSeek Harness into Applications yourself and run this again"
  ditto "$work/unzipped/DeepSeek Harness.app" "$APP"
  echo "installed $APP"
fi
[ -x "$DSH" ] || die "this DeepSeek Harness has no dsh command at $DSH; update the app and run this again"

step "Desktop profile"
if [ -f "$PROFILE_DIR/package.json" ]; then
  echo "found $PROFILE_DIR"
else
  echo "opening DeepSeek Harness once so it sets itself up; finish any first-run screen it shows"
  open "$APP"
  i=0
  until [ -f "$PROFILE_DIR/package.json" ]; do
    i=$((i + 1)); [ "$i" -gt 300 ] && die "DeepSeek Harness did not set itself up within 5 minutes; open it, finish its first-run screen, and run this again"
    sleep 1
  done
  sleep 5
fi
quit_desktop

step "Release $VERSION"
specs=''
for p in $PLUGINS; do
  url="$RELEASE_URL/$p-$VERSION.tgz"
  curl -fsSLI -o /dev/null "$url" || die "cannot reach $url; check the internet connection, or the release address and version"
  specs="$specs $url"
done
for s in $specs; do echo "found $s"; done

step "Backup"
backup="$DSH_HOME/apps-installer/backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$backup"
for f in package.json pnpm-lock.yaml cordis.patch.yml; do
  if [ -f "$PROFILE_DIR/$f" ]; then cp -p "$PROFILE_DIR/$f" "$backup/$f"; fi
done
echo "$backup"
restore() {
  for f in package.json pnpm-lock.yaml cordis.patch.yml; do
    if [ -f "$backup/$f" ]; then cp -p "$backup/$f" "$PROFILE_DIR/$f"; fi
  done
}

step "Install"
# shellcheck disable=SC2086 # specs is a list of URLs with no spaces
if ! env DSH_HOME="$DSH_HOME" "$DSH" plugin --profile desktop add $specs; then
  restore
  die "installing the plugins failed; the profile's files were put back from the backup. The details are in $PROFILE_DIR/.plugin-manager/logs"
fi
bundles=$(plutil -extract dsh.profile.bundles json -o - "$PROFILE_DIR/package.json" 2>/dev/null || true)
for p in $PLUGINS; do
  case "$bundles" in *"\"$p\""*) ;; *) restore; die "$p was installed but is not in the profile's bundle list; the profile's files were put back from the backup" ;; esac
done
echo "installed: $PLUGINS"

if [ "$OPEN_AT_END" = 1 ]; then
  step "Opening DeepSeek Harness"
  open "$APP"
fi

cat <<'EOF'

Done. In DeepSeek Harness:
  1. Settings -> Models: enter your model provider's API key and choose a model.
  2. Choose the Apps Agent mode in a new chat, and ask it for the app you want.
To remove Apps Agent, run uninstall.sh from the same release.
EOF
