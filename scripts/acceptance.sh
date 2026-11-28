#!/usr/bin/env bash
# Deterministic Phase 1 acceptance smoke test. It uses fake-pi, so it does not
# need model credentials or network access.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI="$ROOT/dist/cli.js"
FAKE_PI="$ROOT/test/fixtures/fake-pi.mjs"

cd "$ROOT"

echo "== build and unit/integration tests =="
npm run typecheck
npm test
npm run compile
test -x "$CLI" || { echo "dist/cli.js is not executable" >&2; exit 1; }

TMP="$(mktemp -d "${TMPDIR:-/tmp}/rteam-acceptance.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
GLOBAL="$TMP/global-agent"
WORK="$TMP/work"
LOG="$TMP/fake.log"
mkdir -p "$GLOBAL" "$WORK"
printf '{}\n' >"$GLOBAL/auth.json"
printf '{}\n' >"$GLOBAL/models.json"

export RTEAM_PI_BIN="$FAKE_PI"
export FAKE_PI_LOG="$LOG"
export FAKE_PI_REPLY="ACCEPTANCE-OK"
cd "$WORK"

run() {
  node "$CLI" "$@"
}

echo "== init and recruit =="
run init >/dev/null
run doctor --global-agent-dir "$GLOBAL" --json >"$TMP/doctor.json"
node -e '
const x = require(process.argv[1]);
if (!x.ok) throw new Error("doctor reported installation errors");
for (const id of ["node", "pi-command", "pi-version", "dist", "workspace", "lock-dir"]) {
  const check = x.checks.find((entry) => entry.id === id);
  if (!check || check.status !== "ok") throw new Error(`doctor check ${id} is not ok`);
}
' "$TMP/doctor.json"
run recruit alice --global-agent-dir "$GLOBAL" --model fake/fake-model --tool-deny bash >/dev/null
run show alice --json >"$TMP/show.json"
node -e '
const x = require(process.argv[1]);
if (!x.allowlist.tools.includes("rteam")) throw new Error("rteam missing from allowlist");
if (x.allowlist.tools.includes("bash")) throw new Error("bash should have been denied");
' "$TMP/show.json"

echo "== delegate, consult, status =="
run delegate alice --task "do the acceptance task" --json >"$TMP/delegate.json"
node -e '
const x = require(process.argv[1]);
if (x[0].result.text !== "ACCEPTANCE-OK") throw new Error("unexpected delegate result");
if (x[0].result.restarts !== 0) throw new Error("unexpected restarts");
' "$TMP/delegate.json"

BEFORE_HASH="$(sha256sum ".rteam/employees/alice/sessions/gen-0001.jsonl" | cut -d' ' -f1)"
run consult alice --question "what is the acceptance status?" --json >"$TMP/consult.json"
node -e '
const x = require(process.argv[1]);
if (x[0].result.text !== "ACCEPTANCE-OK") throw new Error("unexpected consult result");
' "$TMP/consult.json"
AFTER_HASH="$(sha256sum ".rteam/employees/alice/sessions/gen-0001.jsonl" | cut -d' ' -f1)"
test "$BEFORE_HASH" = "$AFTER_HASH" || { echo "consult modified the target session" >&2; exit 1; }

run status alice --json >"$TMP/status.json"
node -e '
const x = require(process.argv[1]);
if (x[0].status.model !== "fake/fake-model") throw new Error("unexpected status model");
if (x[0].status.busy !== false) throw new Error("employee should be idle");
' "$TMP/status.json"

echo "== manual compact creates a generation =="
run compact alice --json >"$TMP/compact.json"
node -e '
const x = require(process.argv[1]);
if (x.newGeneration !== 2) throw new Error("manual compact did not create generation 2");
' "$TMP/compact.json"
run history alice --json >"$TMP/history.json"
node -e '
const x = require(process.argv[1]);
if (x.length !== 2) throw new Error("history should contain two generations");
if (x[1].record.status !== "current") throw new Error("new generation is not current");
' "$TMP/history.json"

echo "== automatic compaction creates a generation and continues =="
run recruit bob --global-agent-dir "$GLOBAL" >/dev/null
FAKE_PI_AUTO_COMPACT=mid run delegate bob --task "automatic compaction" --max-generations 3 --json >"$TMP/auto.json"
node -e '
const x = require(process.argv[1]);
if (x[0].result.text !== "ACCEPTANCE-OK") throw new Error("unexpected automatic-compaction result");
if (x[0].result.generation !== 2) throw new Error("automatic compaction did not create generation 2");
if (x[0].result.restarts !== 1) throw new Error("automatic compaction did not restart once");
' "$TMP/auto.json"

echo "== RPC compact_self request is consumed =="
run recruit carol --global-agent-dir "$GLOBAL" >/dev/null
FAKE_PI_WRITE_COMPACT_REQUEST=1 run delegate carol --task "queue a self compaction" --json >"$TMP/self-compact.json"
node -e '
const x = require(process.argv[1]);
if (x[0].result.compactSelf !== true) throw new Error("compact_self request was not consumed");
if (x[0].result.generation !== 2) throw new Error("compact_self did not create generation 2");
' "$TMP/self-compact.json"

echo "== chat handoff restarts and creates a generation =="
# alice already has a compaction in generation 2; the fake TUI handoff uses it.
MARKER="$TMP/chat-marker"
RTEAM_ALLOW_NON_TTY=1 FAKE_PI_TUI_HANDOFF=1 FAKE_PI_TUI_MARKER="$MARKER" \
  run chat alice --max-restarts 1 --json >"$TMP/chat.json"
node -e '
const x = require(process.argv[1]);
if (x.restarts !== 1) throw new Error("chat did not restart exactly once");
if (x.generation !== 3) throw new Error("chat did not create generation 3");
' "$TMP/chat.json"

echo "== permissions and strict tool configuration =="
run update alice --permission compact-others=true --permission manage=true >/dev/null
run show alice --json >"$TMP/show-updated.json"
node -e '
const x = require(process.argv[1]);
if (!x.employee.metadata.permissions.compactOthers || !x.employee.metadata.permissions.manage) {
  throw new Error("permission update did not persist");
}
' "$TMP/show-updated.json"

echo "acceptance: PASS"
