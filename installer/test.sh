#!/bin/sh
# Test install.sh and uninstall.sh end to end, without touching this machine's ~/.dsh,
# Desktop app or network beyond the npm registry:
#
#   installer/test.sh             (from anywhere; needs Node, npm and DeepSeek Harness installed)
#
# It packs both plugins (npm pack, from their built lib/), serves the tarballs from a local
# web server, and runs the scripts with HOME set to a throwaway folder and DSH_APP set to a
# stand-in app whose dsh command links to the real one. The stand-in is never running, so
# the scripts neither quit nor open the real app; --no-open is passed as well. Desktop
# creates its profile itself, which a test cannot do, so the test writes one shaped like a
# fresh Desktop profile (dsh-base and dsh-web-app).
set -eu

INSTALLER=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
REPO=$(dirname "$INSTALLER")
REAL_APP="/Applications/DeepSeek Harness.app"
[ -x "$REAL_APP/Contents/Resources/runtime/cli/bin/dsh" ] || { echo "test: needs DeepSeek Harness at $REAL_APP" >&2; exit 1; }

T=$(mktemp -d "${TMPDIR:-/tmp}/apps-installer-test.XXXXXX")
server_pid=''
# `wait` returns the stopped server's status (143); without `|| true`, set -e would end the
# trap there, and a run in which every test passed would exit 143 with the folder left behind.
cleanup() { [ -n "$server_pid" ] && { kill "$server_pid"; wait "$server_pid" || true; } 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
mkdir -p "$T/home" "$T/served" "$T/tmp" "$T/app/Contents/Resources/runtime/cli/bin"
ln -s "$REAL_APP/Contents/Resources/runtime/cli/bin/dsh" "$T/app/Contents/Resources/runtime/cli/bin/dsh"

pass=0
ok() { pass=$((pass + 1)); echo "ok $pass - $*"; }
fail() { echo "not ok - $*" >&2; echo "(test folder kept: $T)" >&2; trap - EXIT; [ -n "$server_pid" ] && kill "$server_pid" 2>/dev/null; exit 1; }
bundles() { plutil -extract dsh.profile.bundles json -o - "$T/home/.dsh/profiles/desktop/package.json"; }
# The scripts see only a throwaway HOME and the stand-in app.
run() { env -i HOME="$T/home" PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR="$T/tmp" DSH_APP="$T/app" sh "$@"; }

echo "# packing the plugins"
VERSION=$(node -p "require('$REPO/plugins/apps/package.json').version")
[ "$VERSION" = "$(node -p "require('$REPO/plugins/whitelabel/package.json').version")" ] || fail "the plugins' versions differ; a release has one version"
for p in apps whitelabel; do
  [ -d "$REPO/plugins/$p/lib" ] || fail "plugins/$p has no lib/; run npm run build"
  (cd "$REPO/plugins/$p" && npm pack --silent --pack-destination "$T/served" >/dev/null)
done
# What ships is built, not tracked, so the pre-commit check never reads it: a build can write
# the builder's own path into lib/.
mkdir "$T/packed" && for t in "$T/served"/*.tgz; do tar xzf "$t" -C "$T/packed"; done
(cd "$T/packed" && git init -q && git add -A) && node "$REPO/scripts/check-public.mjs" --dir "$T/packed" >"$T/out" 2>&1 \
  && ok "the packed plugins hold no private detail" || fail "packed plugins: $(cat "$T/out")"

echo "# serving them"
node -e '
  const http = require("node:http"), fs = require("node:fs"), path = require("node:path")
  const dir = process.argv[1]
  http.createServer((req, res) => {
    const file = path.join(dir, path.basename(decodeURIComponent(req.url)))
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end() }
    res.writeHead(200, { "content-type": "application/gzip", "content-length": fs.statSync(file).size })
    req.method === "HEAD" ? res.end() : fs.createReadStream(file).pipe(res)
  }).listen(0, "127.0.0.1", function () { fs.writeFileSync(path.join(dir, "..", "port"), String(this.address().port)) })
' "$T/served" &
server_pid=$!
i=0; until [ -s "$T/port" ]; do i=$((i + 1)); [ "$i" -gt 50 ] && fail "the test server did not start"; sleep 0.1; done
URL="http://127.0.0.1:$(cat "$T/port")"

echo "# a fresh Desktop profile"
P="$T/home/.dsh/profiles/desktop"
mkdir -p "$P"
cat > "$P/package.json" <<'EOF'
{
  "name": "dsh-profile-desktop",
  "private": true,
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] } }
}
EOF
printf '[]\n' > "$P/cordis.yml"
printf '# the user own settings\n- id: ui-chat\n  name: "@deepseek-ai/dsh-client-ui-chat"\n  config:\n    transcriptView: standard\n' > "$P/cordis.patch.yml"
cp "$P/cordis.patch.yml" "$T/patch.before"

run "$INSTALLER/install.sh" --no-open >"$T/out" 2>&1 && fail "a copy with no release named should refuse"
grep -q "names no release" "$T/out" && ok "refuses with no release named" || fail "unexpected refusal: $(cat "$T/out")"

cp "$P/package.json" "$T/package.before"

run "$INSTALLER/install.sh" --from "$URL" --version 0.0.0-missing --no-open >"$T/out" 2>&1 && fail "a missing release should fail"
grep -q "cannot reach" "$T/out" && cmp -s "$P/package.json" "$T/package.before" && ok "a missing release fails before changing the profile" || fail "missing release: $(cat "$T/out")"

run "$INSTALLER/install.sh" --from "$URL/" --version "$VERSION" --no-open >"$T/out" 2>&1 || fail "install: $(cat "$T/out")"
b=$(bundles)
case "$b" in *'"dsh-apps"'*'"dsh-whitelabel"'*) ok "install puts both plugins in the bundle list" ;; *) fail "bundles after install: $b" ;; esac
case "$b" in *'dsh-web-app"'*) ok "install keeps the profile's own bundles" ;; *) fail "bundles after install: $b" ;; esac
cmp -s "$P/cordis.patch.yml" "$T/patch.before" && ok "install leaves the user's settings alone" || fail "cordis.patch.yml changed"
[ -f "$(ls -d "$T/home/.dsh/apps-installer/backups/"*/ | head -1)package.json" ] && ok "install backs up the profile first" || fail "no backup"

# The profile composes with both plugins, and with no patch that misses its target.
env -i HOME="$T/home" PATH=/usr/bin:/bin TMPDIR="$T/tmp" "$T/app/Contents/Resources/runtime/cli/bin/dsh" --profile desktop --dump-config >"$T/dump" 2>&1 \
  && fail "dsh should refuse to compose the desktop profile outside the app" || true
# dsh keeps the desktop profile to the app, so compose a copy of it under another name.
cp -R "$P" "$T/home/.dsh/profiles/copy"
env -i HOME="$T/home" PATH=/usr/bin:/bin TMPDIR="$T/tmp" "$T/app/Contents/Resources/runtime/cli/bin/dsh" --profile copy --dump-config >"$T/dump" 2>&1 || fail "compose: $(head -5 "$T/dump")"
grep -q '^# == dsh-apps' "$T/dump" && grep -q '^# == dsh-whitelabel' "$T/dump" && ok "the profile composes with both plugins" || fail "compose: plugins missing"
grep -q 'not found' "$T/dump" && fail "compose warned: $(grep 'not found' "$T/dump")" || ok "no patch misses its target"
rm -rf "$T/home/.dsh/profiles/copy"

sleep 1 # a second backup gets a folder of its own
run "$INSTALLER/install.sh" --from "$URL" --version "$VERSION" --no-open >"$T/out" 2>&1 || fail "second install: $(cat "$T/out")"
[ "$(bundles | grep -c '"dsh-apps"')" = 1 ] && ok "running it again changes nothing twice" || fail "bundles after a second install: $(bundles)"

sleep 1
run "$INSTALLER/uninstall.sh" --no-open >"$T/out" 2>&1 || fail "uninstall: $(cat "$T/out")"
b=$(bundles)
case "$b" in *dsh-apps*|*dsh-whitelabel*) fail "bundles after uninstall: $b" ;; esac
case "$b" in *'dsh-web-app"'*) ok "uninstall removes both plugins and keeps the rest" ;; *) fail "bundles after uninstall: $b" ;; esac
plutil -extract dependencies json -o - "$P/package.json" >/dev/null 2>&1 && fail "dependencies left after uninstall: $(cat "$P/package.json")"
ok "uninstall leaves no dependencies behind"
cmp -s "$P/cordis.patch.yml" "$T/patch.before" && ok "uninstall leaves the user's settings alone" || fail "cordis.patch.yml changed"

run "$INSTALLER/uninstall.sh" --no-open >"$T/out" 2>&1 && grep -q "nothing to remove" "$T/out" && ok "uninstall with nothing installed says so" || fail "second uninstall: $(cat "$T/out")"

echo "# all $pass passed"
