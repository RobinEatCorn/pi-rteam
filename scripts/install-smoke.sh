#!/usr/bin/env bash
# Verify the committed package can be installed without running a build.
# This intentionally tests the tarball and a plain Git URL; --install-links is
# used only for the npm regression control, never for the documented path.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FAKE_PI="$ROOT/test/fixtures/fake-pi.mjs"
VERSION="$(node -e 'const fs=require("fs"); const p=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); process.stdout.write(p.version)' "$ROOT/package.json")"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rteam-install-smoke.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

if [[ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null)" ]]; then
  echo "install-smoke: warning: working tree is dirty; Git install tests committed HEAD" >&2
fi

GLOBAL="$TMP/global-agent"
WORK="$TMP/work"
mkdir -p "$GLOBAL" "$WORK"
printf '{}\n' >"$GLOBAL/auth.json"
printf '{}\n' >"$GLOBAL/models.json"

export RTEAM_PI_BIN="$FAKE_PI"
export RTEAM_GLOBAL_AGENT_DIR="$GLOBAL"

check_doctor() {
  local cli=$1
  local label=$2
  echo "== doctor: $label =="
  (cd "$WORK" && "$cli" doctor --json >"$TMP/doctor-$label.json")
  node -e '
const fs = require("node:fs");
const report = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
if (!report.ok || report.summary.errors !== 0) {
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
}
' "$TMP/doctor-$label.json"
}

echo "== tarball install =="
PACK_DIR="$TMP/pack"
mkdir -p "$PACK_DIR"
(
  cd "$ROOT"
  npm pack --silent --pack-destination "$PACK_DIR" >/dev/null
)
TARBALL="$PACK_DIR/rteam-$VERSION.tgz"
test -f "$TARBALL"
tar -tzf "$TARBALL" >"$TMP/tarball-files.txt"
grep -qx 'package/dist/cli.js' "$TMP/tarball-files.txt"
TAR_PREFIX="$TMP/tarball-prefix"
npm install -g --prefix "$TAR_PREFIX" --no-audit --no-fund "$TARBALL" >"$TMP/tarball-install.log" 2>&1
TAR_VERSION="$("$TAR_PREFIX/bin/rteam" --version)"
test "$TAR_VERSION" = "$VERSION"
(cd "$WORK" && "$TAR_PREFIX/bin/rteam" init >/dev/null)
check_doctor "$TAR_PREFIX/bin/rteam" "tarball"
echo "tarball install: PASS"

echo "== clean clone Git install (no extra flags) =="
CLONE="$TMP/clone"
git clone --quiet --no-hardlinks "$ROOT" "$CLONE"
GIT_PREFIX="$TMP/git-prefix"
npm install -g --prefix "$GIT_PREFIX" --no-audit --no-fund "git+file://$CLONE" >"$TMP/git-install.log" 2>&1
test -d "$GIT_PREFIX/lib/node_modules/rteam"
if [[ -L "$GIT_PREFIX/lib/node_modules/rteam" ]]; then
  echo "install-smoke: Git install was left as a symlink" >&2
  exit 1
fi
GIT_VERSION="$("$GIT_PREFIX/bin/rteam" --version)"
test "$GIT_VERSION" = "$VERSION"
check_doctor "$GIT_PREFIX/bin/rteam" "git"
echo "Git install without --install-links: PASS"

echo "== npm regression control (not a user install path) =="
CONTROL_PREFIX="$TMP/control-prefix"
npm install -g --prefix "$CONTROL_PREFIX" --install-links=true --no-audit --no-fund "git+file://$CLONE" >"$TMP/control-install.log" 2>&1
CONTROL_VERSION="$("$CONTROL_PREFIX/bin/rteam" --version)"
test "$CONTROL_VERSION" = "$VERSION"
echo "npm regression control: PASS"

echo "install smoke: PASS"
