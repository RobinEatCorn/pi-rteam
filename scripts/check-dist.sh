#!/usr/bin/env bash
# Verify that the committed dist/ is exactly what a clean build of src/
# produces. This script deliberately builds in a temporary copy so a stale or
# hand-edited dist/ cannot be hidden by an in-place build.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/rteam-check-dist.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

BUILD="$TMP/build"
mkdir -p "$BUILD"

if [[ ! -d "$ROOT/dist" ]]; then
  echo "check-dist: dist/ is missing; run 'npm run compile' and commit dist/." >&2
  exit 1
fi

cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/tsconfig.json" "$BUILD/"
cp -R "$ROOT/src" "$BUILD/src"

echo "== check-dist: building src/ in a clean temporary directory =="
(
  cd "$BUILD"
  npm ci --no-audit --no-fund --silent
  npm run compile >/dev/null
)

if ! diff -ru "$ROOT/dist" "$BUILD/dist" >"$TMP/dist.diff"; then
  echo "check-dist: dist/ is out of date with src/." >&2
  echo "Run 'npm run compile' and commit the resulting dist/ files." >&2
  echo >&2
  sed -n '1,240p' "$TMP/dist.diff" >&2
  exit 1
fi

if [[ ! -x "$ROOT/dist/cli.js" ]]; then
  echo "check-dist: dist/cli.js is not executable." >&2
  echo "Run 'npm run compile' (or chmod +x dist/cli.js) and commit the file mode." >&2
  exit 1
fi

if [[ "$(head -n 1 "$ROOT/dist/cli.js")" != "#!/usr/bin/env node" ]]; then
  echo "check-dist: dist/cli.js does not start with the expected Node shebang." >&2
  exit 1
fi

echo "check-dist: dist/ matches a clean build of src/."
