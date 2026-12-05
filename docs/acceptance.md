# rteam Phase 1 — End-to-end acceptance

> Status: Phase 1 acceptance complete; Phase 2 installation acceptance complete.
> Date: 2026-11-28.
> Environment: Linux, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Real-model checks: `deepseek/deepseek-flash`.
> Test suite: 90 tests.
> Phase 2 installation matrix: section 7.

This document is the operator-facing checklist and the record of the final
verification. It is intentionally separate from the design plan and the
implementation reports.

---

## 1. Prerequisites

- `node --version` is >= 20.
- `pi --version` is >= 1.7.0 and `pi` is on `PATH`.
- `~/.pi/agent/auth.json` can authenticate the selected model, or
  `--global-agent-dir` points at a directory containing working
  `auth.json`/`models.json`.
- A model is available (`pi models`).
- The workspace is writable.
- For interactive checks, run in a real terminal; the automated fake-TUI checks
  use `RTEAM_ALLOW_NON_TTY=1`.

---

## 2. Automated acceptance

From the repository:

```bash
npm install
npm run acceptance
```

`npm run acceptance` performs:

1. `npm run typecheck`
2. `npm test` (90 tests, fake pi, no network)
3. `npm run compile`
4. executable check on `dist/cli.js`
5. a temporary fake-pi company smoke flow:
   - `init`
   - `doctor`
   - `recruit`
   - `show` and strict allowlist inspection
   - `delegate`
   - `consult` plus target-session hash check
   - `status`
   - manual `compact` → generation 2
   - `history`
   - automatic mid-run compaction → generation 2 with one restart
   - RPC `compact_self` request → generation 2
   - fake TUI handoff → chat restart and generation 3
   - permission update inspection

Expected final line:

```text
acceptance: PASS
```

The script uses `test/fixtures/fake-pi.mjs`; it does not call a model provider.

---

## 3. Checklist and results

### 3.1 Company and profile

| Check | Result | Evidence |
|---|---|---|
| `rteam init` creates a company | ✅ | automated smoke; `test/company.test.ts` |
| `rteam recruit` creates a complete agentDir profile | ✅ | automated smoke; `test/scaffold.test.ts` |
| employee name validation and duplicate rejection | ✅ | `test/scaffold.test.ts` |
| atomic JSON/session writes | ✅ | `test/atomic.test.ts`; generation builder |
| `list`, `show`, `history` read-only views | ✅ | automated smoke; CLI tests |
| `update` preserves generation pointer | ✅ | `test/operations.test.ts` |
| `fire` preserves sessions; purge requires confirmation | ✅ | `test/operations.test.ts` |

Expected profile files are present:

```text
AGENTS.md
settings.json
employee.json
auth.json / models.json
skills/
extensions/rteam-agent.ts
sessions/gen-0001.jsonl
```

The generated employee directory can be passed directly to
`pi --agent-dir <employeeDir>`.

### 3.2 Collaboration commands

| Check | Result | Evidence |
|---|---|---|
| `delegate` returns one final answer | ✅ | automated smoke; runtime tests; real flash |
| `consult` returns one answer and does not write target | ✅ | automated hash check; real flash hash check |
| `compact` creates a new generation | ✅ | automated smoke; runtime tests |
| `chat` opens a TUI and handles handoff | ✅ | fake-TUI smoke; real TUI in task group 5 |
| `status` reports idle/busy and context | ✅ | automated smoke; runtime tests |
| timeouts and provider errors are failures | ✅ | RPC/runtime tests |
| RPC UI dialogs are auto-cancelled | ✅ | RPC tests; real UI probe below |

### 3.3 Generations

| Check | Result | Evidence |
|---|---|---|
| initial employee starts at generation 1 | ✅ | scaffold/company tests |
| ordinary delegate/consult/chat/model change does not create a generation | ✅ | runtime tests; generation records |
| manual compact creates one new generation | ✅ | automated smoke; real self-compact |
| every observed automatic compact event creates a generation | ✅ | fake mid-run; real RPC gen1→3; real TUI gen3→5 |
| old generation files remain archived | ✅ | history tests; real runs |
| current file missing falls back to newest valid generation | ✅ | `test/generation-builder.test.ts` |
| half-written generation does not become current | ✅ | atomic/generation tests |
| repeated compaction is bounded | ✅ | max-generation/max-restart tests |

### 3.4 Permissions and tools

| Check | Result | Evidence |
|---|---|---|
| default `delegate`, `consult`, `compactSelf` allowed | ✅ | `test/agent-extension.test.ts` |
| default `compactOthers`, `manage` denied | ✅ | `test/agent-extension.test.ts` |
| self compact uses `compactSelf`, not `compactOthers` | ✅ | agent-extension tests; real self request |
| employee tool identity cannot be spoofed by arguments | ✅ | wrapper identity tests; agent-extension tests |
| strict `--tools` computed and `rteam` forced | ✅ | tools tests; automated show; real pi |
| extension tools must be declared | ✅ | tools tests; real wrapper/extension |
| write/edit guard blocks the company directory unless the caller has `manage` | ✅ | `test/guard.test.ts`, `test/agent-extension.test.ts`, `test/operations.test.ts` |
| bash guard is only heuristic (and skipped for `manage` callers) | documented | `test/guard.test.ts`; known limitations below |
| `compact_self` RPC request is consumed at task boundary | ✅ | automated smoke; real gen1→2 |
| JSON/print `compact_self` is explicitly rejected | ✅ | agent-extension tests |
| model and tool update does not rewrite `employee.json` generation | ✅ | operations tests |

### 3.5 Concurrency and isolation

| Check | Result | Evidence |
|---|---|---|
| two delegates to one employee do not interleave | ✅ | `test/lock.test.ts`; `test/runtime.test.ts` |
| FIFO lock releases on process death | ✅ | cross-process lock tests |
| consult does not take the target write lock | ✅ | consult snapshot tests; real hash |
| consult trims a torn trailing line | ✅ | `test/runtime.test.ts` |
| `.pi` extensions/settings/skills are ignored with `-na` | ✅ | probe report; real pi profile |
| workspace root `AGENTS.md` remains visible | documented | probe report; known limitations |
| auth/models symlink behavior | ✅ | scaffold tests; probe report |
| Windows symlink fallback and warning | documented/tested fallback | scaffold tests |

### 3.6 Build, install, documentation

| Check | Result | Evidence |
|---|---|---|
| `npm run typecheck` | ✅ | final run |
| `npm test` | ✅ 90/90 | final run |
| `npm run compile` | ✅ | final run |
| `dist/cli.js` is executable | ✅ | acceptance script |
| `rteam doctor` checks Node, pi, dist, credentials, workspace, locks | ✅ | `test/doctor.test.ts`; acceptance script |
| `rteam` command can be placed on PATH | ✅ | `npm link` / package `bin` |
| README covers install, commands, permissions, tools, isolation, compaction, limits | ✅ | this repository |
| neutral example profile exists | ✅ | `examples/neutral-employee/` |
| acceptance checklist exists | ✅ | this document |
| task group 1 residual results recorded | ✅ | section 4 |

---

## 4. Task group 1 residual verification

The original residual items were:

1. RPC/TUI employee extension compaction behavior: safe-point scheduling,
   compaction completion, handoff, shutdown, supervisor/wrapper restart.
2. Strict `--tools` allowlist compatibility with the generated employee
   extension.
3. Real TUI multiple compaction/restart path.
4. RPC consult final-message extraction, UI auto-reject, and temp cleanup.

### 4.1 TUI and RPC compaction

**TUI (real pi 1.7.0 + flash).** One `rteam chat` session auto-compacted
gen3 → gen4 → gen5. Each `session_compact` wrote a handoff; the wrapper built the
next generation and restarted the TUI with the continuation prompt. The task
finished and `/quit` exited 0. See
[`plan/rteam-phase-1-task-group-5-report.md`](../plan/rteam-phase-1-task-group-5-report.md).

**RPC supervisor (real pi 1.7.0 + flash).** A `delegate` reading a large file
produced a mid-run compaction (gen1 → gen2) and a post-run compaction
(gen2 → gen3), returned one final answer, and reported `restarts=1`,
`generations=3`.

**RPC `compact_self` (real pi 1.7.0 + flash).** A fresh employee read a large
file, then called:

```json
{"action": "compact", "target": "self"}
```

The extension wrote `sessions/compact-request.json`; the delegate supervisor
consumed it at the task boundary, ran RPC `compact`, and committed generation 2.
Observed result:

```text
text: SELF-COMPACT-RPC-DONE
generation: 2
compactions: 1
compactSelf: true
stopReason: stop
```

The employee's `compaction.enabled` was false; `compaction.keepRecentTokens` was
set to 1000 so manual compaction had history to summarize. With a larger
`keepRecentTokens`, pi legitimately returned `Nothing to compact (session too
small)` and rteam did not create an empty generation.

### 4.2 Strict tools and generated extension

The real generated wrapper loaded under a computed strict allowlist, including
`rteam`. Real RPC and TUI calls to `rteam action=list` succeeded, and nested
delegate/consult calls worked. This was verified in task group 4 and reused by
the real supervisor runs.

### 4.3 RPC consult and UI auto-reject

A real flash consultation:

```bash
rteam consult frank --question "Reply with exactly CONSULT-FLASH-OK ..."
```

returned `CONSULT-FLASH-OK`. The target session hash and mtime were unchanged,
and no `rteam-consult-*` temporary directory remained.

For UI auto-reject, a temporary employee extension installed a
`before_agent_start` handler that called:

```ts
await ctx.ui.confirm("rteam UI probe", "...");
```

A real `rteam consult` returned:

```text
text: CONSULT-UI-OK
uiWarnings:
  - Auto-cancelled extension dialog "confirm" (rteam UI probe)
```

The target session hash was unchanged and no temporary consult directory
remained. The same extension was also exercised through a real delegate; it
returned the expected answer with the same UI warning. This proves the RPC runner
does not hang on an extension dialog.

### 4.4 Unresolved residual items

None of the task group 1 residual items remain as functional blockers for Phase
1. The design decision D2 (TUI `ctx.compact()` versus the RPC task-boundary
request) is still a documented design choice; the implementation does not
silently downgrade it. See the task group 4 and 5 reports.

---

## 5. Real-model command record

These commands were used for the final checks. Paths and employee names are
examples; create a fresh temporary workspace for a repeat run.

```bash
mkdir /tmp/rteam-accept-real && cd /tmp/rteam-accept-real
rteam init
rteam recruit worker --model deepseek/deepseek-flash
rteam update worker --setting compaction.enabled=false
rteam update worker --setting compaction.keepRecentTokens=1000

# Grow a session, then request self-compaction through the employee tool.
rteam delegate worker \
  --task "Read a large file, then reply with exactly SELF-COMPACT-SETUP-DONE."
rteam delegate worker \
  --task 'Use the rteam tool with action="compact" target="self", then reply exactly SELF-COMPACT-RPC-DONE.' \
  --json
rteam history worker

# Snapshot consultation and temp cleanup.
rteam consult worker --question "Reply with exactly CONSULT-FLASH-OK and nothing else." --json
```

For UI auto-reject, install a temporary profile extension with a
`before_agent_start` `ctx.ui.confirm` call, then run a normal `rteam consult` and
check `uiWarnings`. Do not ship that probe extension in an employee profile.

For TUI multi-compaction, enable automatic compaction and use a large-enough
session:

```bash
rteam update worker \
  --setting compaction.enabled=true \
  --setting compaction.reserveTokens=990000 \
  --setting compaction.keepRecentTokens=1000
rteam chat worker --max-restarts 3
```

The final automated, credential-free check is always:

```bash
npm run acceptance
```

---

## 6. Known limitations and acceptance boundaries

Acceptance does not claim:

- OS-level isolation from employees;
- credential secrecy from employees;
- a guarantee of provider prompt-cache hits;
- safe concurrent external pi processes against one employee;
- true protection against arbitrary shell writes to `.rteam`;
- multi-company support.

These are listed in the README and the Phase 1 plan. They are intentional Phase 1
boundaries, not silent behavior.

---

## 7. Phase 2 installation acceptance

> Date: 2026-11-28.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> CI also runs Node.js 20 and 24.

### 7.1 Automated installation checks

```bash
npm run release:check
npm run acceptance
npm run test:install
```

Results:

| Command | Result | What it covers |
|---|---|---|
| `npm run release:check` | ✅ | typecheck, check-dist, 90/90 tests, compile, pack dry-run |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end flow, including `rteam doctor` |
| `npm run test:install` | ✅ PASS | tarball install, no-flag Git install, flag regression control |
| GitHub Actions CI | ✅ | Node 20 and 24 matrix, check-dist, acceptance, install smoke |

`npm run test:install` verifies:

1. `npm pack` → temporary-prefix global install → `rteam --version` → `rteam doctor`;
2. clean clone → `npm install -g git+file://...` **without**
   `--install-links=true` → installed package is a directory, not a symlink →
   `rteam --version` → `rteam doctor`;
3. `--install-links=true` install only as an npm regression control.

### 7.2 Installation matrix

| Path | Command | Result | Evidence |
|---|---|---|---|
| npm registry (after publish) | `npm install -g rteam` | ⏳ not published | `npm publish --dry-run` passed; no npm credentials in this environment |
| GitHub Git URL | `npm install -g git+https://github.com/RobinEatCorn/pi-rteam.git` | ✅ | real install from `master`, version `0.1.0`, doctor OK |
| release tarball | `npm install -g ./rteam-0.1.0.tgz` | ✅ | `npm run test:install` |
| development checkout | `npm install && npm run compile && npm link` | ✅ | Phase 1 link test; `rteam doctor` |
| npm Git regression control | `npm install -g --install-links=true git+...` | ✅ | `test:install`; not a user path |
| `pi install git:...` | — | ❌ not supported | pi installs resources, not CLI `bin`; documented in README |

### 7.3 `rteam doctor` checks

| Check | Healthy result | Failure diagnosis |
|---|---|---|
| Node.js | ✅ >= 20 | error with installed version and required version |
| pi command | ✅ PATH or `RTEAM_PI_BIN` | error with source and path/hint |
| pi version | ✅ >= 1.7.0 | error for old version; warning if unparseable |
| dist CLI | ✅ executable + Node shebang | error with rebuild/reinstall hint |
| auth.json / models.json | ✅ readable | warning with credential path/hint |
| workspace | ✅ valid `.rteam` | warning if absent; error if broken |
| lock directory | ✅ writable | error with path/permission hint; skip without a company |

Expected healthy summary:

```text
Result: 8 ok, 0 warning(s), 0 error(s), 0 skipped
```

### 7.4 CI and release

- Workflow: `.github/workflows/ci.yml`.
- Matrix: Node.js 20 and 24 on Ubuntu.
- Steps: `npm ci` → `npm run check-dist` → `npm run acceptance` →
  `npm run test:install`.
- First successful run:
  `https://github.com/RobinEatCorn/pi-rteam/actions/runs/46148508218`.
- Release tag: `v0.1.0`.
- Release artifact: `rteam-0.1.0.tgz` from `npm pack`.

### 7.5 Residual installation limitations

- npm registry publication requires npm credentials and is not performed in this
  environment; `npm publish --dry-run` passed.
- Native Windows installation smoke is not run; CI covers Ubuntu Node 20/24.
- `rteam doctor` checks that credentials are readable but does not make a model
  request.

---

## 8. Phase 3 chat presentation acceptance

> Date: 2026-11-28.
> Environment: Linux/WSL2, Node.js 24.16.0, pi 1.7.0 (``@earendil-works/pi-coding-agent``
> installed 1.7.0, same source as `../pi`).
> Design: `plan/rteam-phase-3-chat-presentation.md` (D1=A display-only inheritance,
> D2=A stable shadow `agentDir` on the rteam side, D3=A chat only, global is the
> source of truth). Evidence: TG1 probe report, TG2A/TG2B reports.

### 8.1 Automated checks (run in this workspace)

```bash
npm run typecheck
npm run compile
npx tsx --test test/*.test.ts
npm run check-dist
npm run release:check
npm run acceptance
```

| Command | Result | What it covers |
|---|---|---|
| `npm run typecheck` | ✅ | `tsc --noEmit` for `src/**` |
| `npm run compile` | ✅ | `dist/**` regenerated from `src/**` (tracked artifact) |
| `npx tsx --test test/*.test.ts` | ✅ 121/121 | full unit/integration suite, including 21 `chat-presentation` tests and 9 chat-overlay integration tests |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run release:check` | ✅ | typecheck, check-dist, `npm test` (121), compile, `npm pack --dry-run` |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end: init/recruit, delegate, consult, status, manual compact, automatic compaction, RPC `compact_self`, chat handoff restart, permissions/tools |

Covered by the automated suite (relevant to Phase 3):

- presentation-key whitelist contains no behavior key; employee overrides;
  nested merge/array replacement; `themes` path absolutization and `+`/`-`/`!`
  prefixes; keybindings merge and invalid JSON;
- source precedence (`--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`),
  `PI_CODING_AGENT_DIR` ignored, employee profiles rejected;
- overlay build/rebuild: dynamic top-level linking (`mcp.json`, `SYSTEM.md`,
  `APPEND_SYSTEM.md`, `CLAUDE.md`, custom files/dirs), stale cleanup, real
  `themes/` directory, employee theme override, 0700/0600 modes, failed-link
  fallback to hardlink/copy, `removePresentationOverlay`;
- chat integration: `--agent-dir`/`PI_CODING_AGENT_DIR` point at the overlay,
  `--session` stays the employee generation file, no `--session-dir` is passed,
  `RTEAM_HANDOFF_PATH` unchanged, employee/global settings hashes unchanged,
  overlay survives exit, restart reuses the same overlay, `--no-user-settings`
  and empty operator profile keep the employee directory, failed build falls
  back with display flags, RPC `delegate` still uses the employee directory,
  `fire --purge` removes the overlay while ordinary `fire` keeps it;
- CLI: `chat --help` lists the new flags, `chat --json` reports `presentation`,
  `--no-user-settings` is forwarded.

### 8.2 Manual acceptance matrix (requires a real terminal)

The agent did not start an interactive TUI (no PTY automation in this task).
Every item below is **pending operator verification**; none is claimed as passed.

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | Two different global configs render differently (regular vs fullscreen, different theme, different keybinding) | ⏳ pending | With two profiles, run `rteam chat alice`; compare TUI mode, colors, and the key bound to exit |
| 2 | Employee `settings.json` display value overrides the operator's | ⏳ pending | Set `tuiMode`/`theme` in the employee settings; chat should use it |
| 3 | `--no-user-settings` restores pre-Phase-3 behavior | ⏳ pending | `rteam chat alice --no-user-settings`; TUI settings writes go to the employee `settings.json` |
| 4 | Resume hint reopens the same session | ⏳ pending | Exit chat, copy the printed `pi --agent-dir ... --session ...` command, run it, confirm the same session and history |
| 5 | In-chat display/behavior changes write only the overlay | ⏳ pending | Change theme/tuiMode/model/thinking in chat, exit, inspect `.rteam/runtime/chat/alice/v1-*/settings.json` and the session; global and employee settings unchanged; next chat resets |
| 6 | `delegate` / `consult` unaffected by presentation | ⏳ pending | Compare RPC behavior with and without operator display settings; RPC always uses the employee `agentDir` |
| 7 | Global extensions/skills/prompts/AGENTS do not leak into the overlay | ⏳ pending | Add a marker global extension/skill/`AGENTS.md`, start chat, confirm it is not loaded |
| 8 | Windows overlay fallbacks (junction, hardlink, copy) | ⏳ not covered | Needs a real Windows machine; Linux-only tests cover the fallback logic |

### 8.3 Residual limitations

- Real TUI rendering and the in-TUI settings paths are not exercised by the
  automated suite; they depend on the operator-run items above.
- Windows junction/hardlink/copy behavior is implemented but unverified on real
  Windows hardware.
- With skills present, chat's system-prompt skill `<location>` uses the overlay
  path, so chat and RPC can have different prompt prefixes (cache identity).
  Contents are identical; behavior is unaffected.
- Stable overlays must be kept for old resume commands; `rteam fire --purge`
  deletes them by design.

## 9. Phase 4 model/thinking acceptance

> Date: 2026-11-29.
> Environment: Linux/WSL2 (`6.18.58.1-microsoft-standard-WSL2`), Node.js 24.16.0,
> npm 11.13.0, pi 1.7.0 (`@earendil-works/pi-coding-agent`, installed build).
> Design: `plan/rteam-phase-4-model-thinking.md` (§1.4 semantics, §1.4.1 TG1
> conclusions). Evidence: `plan/rteam-phase-4-task-group-1-report.md` (real pi
> probe), `-2a`, `-2b`, `-2c` reports, summary in
> `plan/rteam-phase-4-report.md`.

Scope: an employee's explicit `settings.defaultProvider` / `defaultModel` /
`defaultThinkingLevel` is authoritative for `chat`, `delegate`, `consult`, and
`compact` (including sessions that already contain history). `status` stays
read-only. rteam never passes `--model`/`--thinking`; the generated
`extensions/rteam-agent.ts` applies the configuration in `session_start` via
`pi.setModel()` / `pi.setThinkingLevel()`.

### 9.1 Automated checks (run in this workspace)

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run release:check
npm run acceptance
```

| Command | Result | What it covers |
|---|---|---|
| `npm run typecheck` | ✅ | `tsc --noEmit` for `src/**` |
| `npx tsx --test test/*.test.ts` | ✅ 146/146 | full unit/integration suite (134 pre-Phase-4 + 12 for thinking config, behaviour application, `RTEAM_APPLY_BEHAVIOR` gate, status/configured fields and the `CONFIG` column) |
| `npm run compile` | ✅ | `dist/**` regenerated from `src/**` (tracked artifact) |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run release:check` | ✅ | typecheck, check-dist, `npm test` (146), compile, `npm pack --dry-run` (130 files) |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end: init/recruit, delegate, consult, status, manual compact, automatic compaction, RPC `compact_self`, chat handoff restart, permissions/tools |

Covered by the automated suite (Phase 4 specific):

- thinking validation: all seven levels accepted, `"banana"`/`"HIGH"`/non-strings
  rejected with `INVALID_INPUT`, whitespace trimmed, `--setting
  defaultThinkingLevel` validated (`null` allowed), `readConfiguredBehavior`
  ignoring invalid/empty settings values;
- `recruit --thinking` / `update --thinking` / `update --clear-thinking` write,
  replace, clear, and are idempotent (same value reports no change);
  `--clear-model` + `--thinking` combine without interfering;
  `--thinking` + `--clear-thinking` is a usage error (exit 2);
  invalid values never reach `settings.json`;
- `show` reports configured model/thinking (text + `--json.configured`);
- `status` reports actual `thinking` and `configuredModel`/`configuredThinking`,
  `--json` keeps the existing `model` semantics, and the text table has
  `THINKING` and `CONFIG` columns between `MODEL` and `CONTEXT`; `CONFIG`
  renders `model=<configured>` / `thinking=<configured>` only for values
  that differ from the actual session, and `-` otherwise;
- `update` prints `Model/thinking configuration changed; applies on the next
  chat/RPC start (...)` only when `model`/`thinking` actually changed;
- agent tool schema/parameters: `thinking` (recruit/update), `clearThinking`
  (update only), conflict detection, `INVALID_INPUT` for invalid levels;
- extension behaviour: `session_start` applies model+thinking, skips identical
  values, does nothing when `RTEAM_APPLY_BEHAVIOR=0`, warns and keeps the current
  model when the model is missing or credentials are absent (and does not apply
  thinking in that case), applies thinking-only configuration, survives a
  corrupted `settings.json`;
- env gate: `chat` (TUI) and `delegate` run with `RTEAM_APPLY_BEHAVIOR=1` even
  when the parent process sets `0`; `status` runs with `0`; no launch passes
  `--model` or `--thinking`;
- RPC: extension `notify` messages are surfaced through `uiWarnings`
  (`rteam: ui: ...`), so headless callers see behaviour warnings;
- `--no-user-settings` and the Phase 3 overlay are unchanged (pre-existing
  Phase 3 tests still pass).

Real-pi evidence (recorded in `plan/rteam-phase-4-task-group-1-report.md` and
`-2b-report.md`, not part of CI): with a session copy whose branch ends in
`deepseek-flash`/`high` and employee settings `deepseek-v4-pro`/`low`,
`RTEAM_APPLY_BEHAVIOR=1` produced `model_change`+`thinking_level_change` and the
next extension-free start stayed at `v4-pro`/`low`; `RTEAM_APPLY_BEHAVIOR=0`
started `flash`/`high` and left the file hash unchanged; an unauthenticated
`anthropic/claude-sonnet-4-5` produced a `no credentials ... keeping ...`
warning and left the session untouched.

### 9.2 Manual acceptance matrix (requires a real terminal / real model)

The agent did not start an interactive TUI and did not issue real model prompts
outside the TG1/TG2B read-only `get_state` probes. Every item below is
**pending operator verification**; none is claimed as passed.

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | Existing-history employee uses the new model/thinking after `rteam update` | ⏳ pending | Pick an employee with chat history; `rteam update alice --model <X> --thinking <Y>`; `rteam chat alice`; confirm the TUI shows X/Y and the session gained one `model_change` (+ `thinking_level_change`) |
| 2 | `status` shows actual, `show` shows configured, `status --json` has both | ⏳ pending | `rteam show alice` (Configured model/thinking), `rteam status alice` (MODEL/THINKING/**CONFIG** columns; `CONFIG` lists the configured values that differ, `-` when they match), `rteam status alice --json` (`thinking`, `configuredModel`, `configuredThinking`) |
| 3 | In-chat `/model` / `/thinking` do not survive a restart | ⏳ pending | Change model/thinking inside chat, exit, `rteam chat alice` again; the employee configuration must win |
| 4 | `delegate` / `consult` / `compact` use the same configuration | ⏳ pending | After updating settings, run `rteam delegate alice --task ...`, `rteam consult alice --question ...`, `rteam compact alice`; confirm each session's latest `model_change`/`thinking_level_change` matches |
| 5 | `status` is read-only (no behaviour flags, no session writes) | ⏳ pending | Hash `.rteam/employees/alice/sessions/gen-0001.jsonl`; run `rteam status alice` twice; hash again; compare `pi` args (no `--model`/`--thinking`) |
| 6 | `--clear-model` / `--clear-thinking` stop forcing values | ⏳ pending | `rteam update alice --clear-thinking`; start chat; the session keeps its recorded level, a brand-new session uses pi's default; `status`/`show` agree |
| 7 | Custom `extensions/rteam-agent.ts` produces a warning | ⏳ pending | Replace the generated wrapper with a custom file; run `rteam chat`/`delegate`; expect `rteam: warning: custom extension left untouched ... configured model/thinking ... will not be applied automatically` |
| 8 | Missing model / missing credentials warn and keep the current model | ⏳ pending | `rteam update alice --model nope/nope-model`, then chat/delegate; expect a warning and the previous model still in use; repeat with a provider that has no credentials in `auth.json` |
| 9 | `modelThinkingLevels` still works when `defaultThinkingLevel` is unset | ⏳ pending | Set only `modelThinkingLevels` for the model; start chat; pi's per-model level applies and rteam does not override it |

### 9.3 Design notes and acceptance boundaries

- **The extension writing the session is intended behavior, not a bug.** Applying
  a new configuration appends `model_change` (and `thinking_level_change`) to the
  session so that the change is real for that session, survives `resume`, and is
  visible to `status`. This replaces the discarded `--model`/`--thinking` flags
  approach, which changed only the running process and left `resume`/`status` on
  the old values (see `plan/rteam-phase-4-task-group-1-report.md`).
- **`status` is read-only by construction.** It launches pi with
  `RTEAM_APPLY_BEHAVIOR=0`, which makes the extension return before reading
  settings, and it never passes behaviour flags. pi may still backfill a
  `thinking_level_change` entry for a session that has none (pre-existing pi
  behaviour, unrelated to rteam).
- **`status` vs `show` lag is intentional.** `status` reports the session's
  actual values; after `rteam update` they only change on the next start.
  The `CONFIG` column surfaces that difference but is not a "not applied"
  assertion: it can also reflect a pi clamp (configured `high`, actual `max`)
  or an in-chat `/model` change.
- **rteam does not pass `--model`/`--thinking` to pi.** Mixing those pi flags with the extension
  breaks persistence (flags set the effective value first, so the extension skips
  the write); see the TG1 report.
- Real TUI rendering, real-model prompting, and Windows-specific behavior remain
  operator checks, exactly as in §8.

## 10. Codemode default for new employees

> Date: 2026-11-29.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-codemode-default.md`. Report: `plan/rteam-codemode-default-report.md`.

Scope: `rteam recruit` / agent `recruit` now write
`settings.defaultTools = ["read","bash","edit","write","codemode"]`. Existing
employees are never backfilled. No new CLI flag, no `codemode.mode` override; the
Phase 3 presentation overlay's inheritance/isolation semantics are unchanged
(the employee's own tool list still wins).

### 10.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 151/151 | +5 tests over Phase 4's 146 (see below) |
| `npm run compile` | ✅ | `dist/**` regenerated from `src/**` |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |

Covered by the suite:

- `test/scaffold.test.ts`: recruited `settings.json` has the 5-tool list;
  `employee.json.tools` stays `{allow:[],deny:[],extensions:["rteam"]}`;
  `DEFAULT_EMPLOYEE_TOOL_NAMES` is the 5-tool list, `neutralToolDefaults` stays
  the 4-tool neutral baseline, and `defaultEmployeeSettings()` returns a fresh
  copy (mutation does not leak);
- `test/operations.test.ts`: the default allowlist for a new employee is
  `read, bash, edit, write, codemode, rteam` (after `--tool-deny bash`:
  `read, edit, write, codemode, rteam`), with no `tool-unknown` diagnostic;
- `test/tools.test.ts`: `codemode` is a known built-in extension tool name
  (unchanged contract);
- `test/runtime.test.ts`: `delegate`, `consult`, and `status` launches pass
  `--tools` containing `codemode` **and** `read,bash,edit,write,rteam`; no
  `--codemode`/`--no-codemode`/`--model`/`--thinking` flag is ever added; a
  legacy employee (hand-written 4-tool `defaultTools`) and a
  `--tool-deny codemode` employee launch **without** codemode;
- `test/cli-codemode.test.ts`: `recruit` → `show`/`show --json` list codemode
  with zero allowlist warnings; `--tool-deny codemode` removes it from the
  effective allowlist while `settings.defaultTools` keeps it;
  `--tool-allow codemode` opts a legacy employee in without touching its
  `settings.json`; an explicit `--setting defaultTools=[...]` still wins
  (rteam never injects codemode).

### 10.2 Real pi 1.7 smoke (headless, `/tmp` profile)

No bare TUI. A probe extension in a throwaway `/tmp` agent profile recorded
`pi.getActiveTools()` / `pi.getAllTools()` at `session_start`; probe files were
deleted afterwards.

| Scenario | Launch | Observed |
|---|---|---|
| New employee (rteam `status`, real `--tools read,bash,edit,write,codemode,rteam`) | `pi --mode rpc --tools ...` | `activeTools = read,bash,edit,write,codemode,rteam`; `codemode` registered with exposure `model-only` (declared to the model, never called natively); `read/bash/edit/write/rteam` stay `direct` → `codemode.mode` is `on`, not `only` |
| Legacy employee (4-tool settings) | same | `activeTools = read,bash,edit,write,rteam`; `codemode` **not** registered |
| `--tool-deny codemode` | same | `activeTools = read,bash,edit,write,rteam`; `codemode` **not** registered |
| Script execution | `pi --print --tools read,bash,edit,write,codemode --model deepseek/deepseek-v4-flash` | Model called `codemode` with `tools.bash({command:"echo CODEMODE_SMOKE_OK"})` → nested `bash` tool_call → `isError:false`, reply `CODEMODE_SMOKE_OK` (exit 0) |
| Script execution (`read` + `bash`) | same | Codemode script called `tools.read` and `tools.bash` (`wc -l`) → both `isError:false`, reply `3`, exit 0 |

Result: **PASS** — codemode activates under rteam's strict `--tools` allowlist,
stays inactive when not listed, and a model-issued codemode script can call
`read`/`bash`.

### 10.3 Manual acceptance matrix (⏳ pending)

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | New `rteam recruit` employee shows codemode in the TUI tool list | ⏳ pending | `rteam recruit demo`, `rteam chat demo`, open the tool list; `read/bash/edit/write` still listed |
| 2 | A codemode script can call an active tool from the real TUI | ⏳ pending | In chat, ask for a codemode script that runs `bash` `echo ok`; confirm the result renders and no approval error appears |
| 3 | `rteam update demo --tool-deny codemode` hides it in a running/new TUI | ⏳ pending | Deny, restart chat, confirm codemode is gone and `read/bash` remain |
| 4 | Legacy employee stays 4-tool until opted in | ⏳ pending | Show an older employee, confirm no codemode; `--tool-allow codemode`, restart chat, confirm it appears |
| 5 | Phase 3 overlay still does not inherit tools/codemode | ⏳ pending | With an operator overlay that lists codemode, confirm the employee's own allowlist is unchanged |

Boundaries: codemode widens capability (scripts reach every active tool, including
`rteam`); permissions and the allowlist remain the boundary. Denying codemode
prints a `tool-conflict` warning because `settings.defaultTools` still lists it.

## 11. Consult generation

> Date: 2026-11-29.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-consult-generation.md`. Report: `plan/rteam-consult-generation-report.md`.

Scope: `rteam consult <target...> --question <q> [--generation <n>]` and the
employee-side `rteam` tool `consult` action accept an optional 1-based generation
index. Omitted = the target's current generation (previous behaviour). The
selector is an index only — no `--session`, path, or `file:` form. A generation
that is not recorded, missing on disk, or not a valid session is a hard error;
rteam never falls back to the current generation. Old generations contribute
messages only: the employee's current model/thinking/tools/system prompt stay
authoritative, and no ancestor chain is merged.

### 11.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 161/161 (Phase 5 baseline) | consult-generation suite; see §12 for the current total |
| `npm run compile` | ✅ | `dist/**` regenerated |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end suite |

Covered by the suite:

- `test/runtime.test.ts`:
  - default consult reports the current generation (`result.generation === 2`
    after one compaction) and the snapshot carries the current generation's
    post-compact marker, not the archived one;
  - `generation: 1` reads the archived file: the snapshot contains
    `GEN1-ARCHIVED-AFTER-COMPACT` and **not** `GEN2-ONLY-MARKER`; both the
    archived source and the current file keep their sha256 and mtime;
  - `generation: 2` matches the default;
  - `0`, `-1`, `1.5`, `NaN`, `Infinity` → `INVALID_INPUT`; index 9 →
    `GENERATION_MISSING` with the request in the message; deleted file →
    `GENERATION_MISSING`; corrupt file → `GENERATION_INVALID`; the restored file
    is consultable again (no sticky state);
  - `consultMany` applies the same index per target: `generation: 2` succeeds for
    the compacted employee and fails for the single-generation employee, while
    `generation: 1` succeeds for both;
  - `resolveConsultGeneration` resolves only metadata-recorded files (the source
    is always that employee's `sessions/gen-XXXX.jsonl`); path-shaped values
    (`sessions/gen-0001.jsonl`, `../gen-0001.jsonl`, `/etc/passwd`,
    `1.0000001`) are rejected with `INVALID_INPUT`.
- `test/cli-consult-generation.test.ts`:
  - `--json` reports `generation` 2 by default, 1 and 2 when explicit, and the
    snapshot log proves which file was read;
  - human output renders `--- alice (generation 1) ---` plus `usage:`;
  - `--generation 0` / `1.5` / `abc` → exit 2 with
    `Generation must be a positive integer`; a dash-prefixed value is rejected by
    the parser (exit 2); index 9 → exit 1 with
    `<target>: ... generation 9 does not exist`;
  - `--session`, `--path`, `--file` remain unknown options (exit 2);
  - multi-target: `alice` answers from generation 2 while `bob` fails with a
    readable error (exit 1), and generation 1 succeeds for both.
- `test/agent-extension.test.ts`: schema declares
  `generation: {type: "integer", minimum: 1}` with `additionalProperties: false`
  and no `session`/`path`; a valid integer is passed through as
  `input.generation`; omitting it sends no `generation` key; the result text
  carries `[generation N; ...]` and `details.result[].result.generation` matches;
  self-consult of an own generation is allowed; `0`, `-1`, `1.5`, `"2"`, `null`
  are rejected with `INVALID_INPUT` before any operation runs.
- Existing consult tests (snapshot isolation, concurrency, permission gating)
  still pass unchanged.

### 11.2 Manual acceptance matrix (⏳ pending)

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | `rteam consult alice --generation 1` answers from an archived generation in a real terminal | ⏳ pending | Compact an employee twice, then consult older generations and compare answers |
| 2 | Human output shows `(generation N)` for each target | ⏳ pending | Run a multi-target consult and read the headers |
| 3 | Employee-side tool self-consult of an ancestor works in a real chat/delegate | ⏳ pending | Ask an employee to `consult` itself with `generation: 1` |
| 4 | A missing/broken generation fails loudly in a real terminal | ⏳ pending | Delete an archived session, consult it, confirm the error text |
| 5 | Old generation does not restore historical model/thinking/tools | ⏳ pending | Consult an old generation of an employee whose model changed; confirm the current model is used |

Boundaries: reading an old generation can surface context that compaction
removed; the existing `consult` permission is the only gate. Multi-target
`--generation N` is per-target, not all-or-nothing.

## 12. Project trust, dynamic tools, and the fd/rg cache

> Date: 2026-11-29.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-project-trust-tools-cache.md`. Probe evidence:
> `plan/rteam-project-trust-tools-cache-probe-report.md`. Report:
> `plan/rteam-project-trust-tools-cache-report.md`.

Scope: the operator's global `trust.json` is authoritative and inherited by every
employee; trusted runs load the workspace `.pi` resources and use pi's dynamic
tool model (no `--tools`, deny-only `--exclude-tools`); `rteam status` never
trusts the project; chat overlays preserve `bin/` (fd/ripgrep cache) and symlink
`trust.json` to the operator store.

### 12.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 182/182 | +21 over the consult-generation baseline of 161 |
| `npm run compile` | ✅ | `dist/**` regenerated |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end suite |

Covered by the suite:

- `test/project-trust.test.ts` (7 tests): `--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR`
  > `~/.pi/agent` (and never `PI_CODING_AGENT_DIR`); nearest-ancestor matching with
  canonical paths (symlinked/trailing-slash workspaces); `true`/`false`/unknown;
  missing, malformed, non-object, and non-boolean stores fall back to `unknown`
  (never trusted); BOM tolerated; chat flags (`-a`, none, `-na` with
  `--no-trust-project`); RPC flags (`-a`/`-na`); `status` always `-na` even when
  trusted.
- `test/tools.test.ts` (+5 tests): `matchesToolPattern` exact/glob semantics;
  trusted policy forwards exact names and globs to `--exclude-tools`; a non-empty
  `tools.allow` produces `trusted-allow-ignored` (deny-only); deny entries that
  match `rteam` (`rteam`, `rte*`, `*`) are dropped with `tool-rteam-protected`;
  malformed deny entries are still errors.
- `test/trust-launch.test.ts` (9 tests), using fake-pi argv capture:
  - `delegate` with an operator trust entry passes `-a`, omits `--tools`, and sends
    `--exclude-tools probe_*` for `employee.tools.deny`;
  - unknown/untrusted and `--no-trust-project` pass `-na` plus the strict
    `--tools` allowlist; `consult` follows the same policy;
  - `getEmployeeStatus` passes `-na` and `--tools` even when the operator trusts
    the workspace;
  - overlay chat passes `-a` when trusted (no `--tools`), **no** trust flag when
    unknown (so pi's `/trust` can run), and `-na` with `--no-trust-project`;
  - `chat --no-user-settings` / off/fallback has no trust bridge: trusted still
    passes `-a` with dynamic tools, untrusted passes `-na` (no employee-local
    trust write);
  - the overlay's `trust.json` is a symlink to `<global-agent-dir>/trust.json`,
    survives rebuilds, and ignores an employee-local `trust.json`;
  - `<overlay>/bin/{fd,rg}` survives a rebuild; an employee `bin/` is linked; a
    deleted employee `bin/` leaves no dangling link; a symlinked employee `bin` is
    followed;
  - `fire --purge` removes the overlay root (including `bin/`);
  - a broken operator `trust.json` still launches, isolated.

### 12.2 Real pi 1.7 evidence (headless RPC, `/tmp` project)

Project `.pi/extensions/probe.ts` registers `probe_tool` (factory load) and
`probe_late_tool` (inside `session_start`), and records `getAllTools()` /
`getActiveTools()`.

| Scenario | Observed |
|---|---|
| `pi --mode rpc -a` (trusted, no `--tools`) | all: `read,bash,powershell,edit,write,grep,find,ls,probe_tool,probe_late_tool,codemode,tool_search`; active: `read,bash,edit,write,codemode,probe_tool,probe_late_tool` |
| `pi --mode rpc -na` | project extension never loads (no probe record) |
| `-a --exclude-tools probe_*` | both probe tools removed from registration and active set; codemode kept |
| `-a --exclude-tools bash` | `bash` gone, project tools still active |
| `rteam delegate alice` with operator trust (real pi + real model) | probe log shows `probe_tool`, `probe_late_tool`, `rteam`, `codemode` all active; delegate returned `OK` |
| `rteam delegate bob` untrusted (real pi) | only the employee-profile extension recorded; project extension absent; tools = `read,bash,edit,write,codemode,rteam` (strict allowlist) |
| `rteam update alice --tool-deny 'probe_*'` then trusted delegate | probe tools gone, `rteam`/`codemode` still active; delegate returned `OK` |

### 12.3 Manual acceptance matrix (⏳ pending)

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | `/trust` in a real chat persists to `~/.pi/agent/trust.json` | ⏳ pending | Untrust the repo, `rteam chat alice`, answer the trust prompt, then check the global `trust.json` and a second employee's launch (`-a`) |
| 2 | Trusted chat loads a project package plugin (e.g. `pi-web-access`) | ⏳ pending | Install a project plugin in `.pi/settings.json`, trust the project, confirm its tools are callable from the TUI |
| 3 | `--no-trust-project` isolates a trusted workspace in the TUI | ⏳ pending | Run `rteam chat alice --no-trust-project` and confirm plugin tools are unavailable |
| 4 | `rteam status` stays isolated on a trusted workspace | ⏳ pending | Watch for absence of project extension side effects during `rteam status` |
| 5 | fd/rg are not re-downloaded on the second chat | ⏳ pending | Chat twice in the same overlay, confirm no download output and that `<overlay>/bin` is populated |
| 6 | Deny a project tool from the TUI (`--tool-deny probe_tool`) | ⏳ pending | Confirm the tool disappears while other project tools remain |

Boundaries: project trust executes project extension code inside employee
processes; deny (exact or glob) is the only tool boundary in trusted mode;
concurrent `/trust` answers can overwrite each other (pi locks per overlay path).

## 13. Parallel delegation, lock scopes, and delegation chains

> Date: 2026-11-29.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-parallel-employees.md`. Probe evidence:
> `plan/rteam-parallel-employees-probe-report.md`. Report:
> `plan/rteam-parallel-employees-report.md`.

Scope: the `rteam` tool no longer declares `executionMode: "sequential"`, so
different employees delegate in parallel (no concurrency limit) while the same
employee still queues; `recruit`/`update`/`fire` stay globally serialized behind a
company mutation lock with a 30 s default wait; delegation is capped at 3 levels
and cannot loop.

### 13.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 209/209 | +27 over the project-trust baseline of 182 |
| `npm run compile` | ✅ | `dist/**` regenerated |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end suite |

Covered by the suite:

- `test/parallel-delegate.test.ts` (5 tests): three different targets finish in
  about one target's time (parallel), repeated targets take at least two full runs
  (employee FIFO lock), a failing target keeps the successful one and reports
  `EMPLOYEE_NOT_FOUND` in input order, and every child process receives
  `RTEAM_DELEGATION_CHAIN` (empty string when there is no chain, `lead,alice` when
  ancestors are passed) with one pi process per target.
- `test/delegation.test.ts` (6 tests): chain parsing (valid, empty, whitespace),
  damaged entries are flagged instead of dropped, `readDelegationPath` appends the
  current employee and fails closed with `DELEGATION_CHAIN_INVALID`,
  `assertDelegationAllowed` rejects cycles back to any ancestor, allows depth 1→2
  and 2→3, and rejects the 4th level with `DELEGATION_DEPTH_EXCEEDED`.
- `test/management-lock.test.ts` (9 tests): the company lock lives in
  `locks/.company` and is independent of an employee lock; `update` waits for a
  running delegate and applies on the reloaded employee; `fire` marks inactive only
  after the lock is free; `fire --purge` waits for the run, keeps the lock scope,
  and deletes afterwards; a purge/update timeout fails with `LOCK_TIMEOUT` before
  anything is deleted; `recruit` serializes on the company lock; a delegate queued
  behind `fire` (three processes) observes `EMPLOYEE_INACTIVE`; a failed inactive
  write still releases company + employee locks.
- `test/cli-parallel-delegate.test.ts` (4 tests): `rteam delegate a b c` prints in
  target order and takes less than twice a single-target run; a failing target
  yields exit 1 while the other targets still print; `--json` keeps input order
  with per-target `error`/`code`; `recruit`/`update`/`fire` advertise
  `--lock-timeout` and accept it.
- `test/agent-extension.test.ts` (+3 tests): the registered tool has no
  `executionMode`; a 3-target delegate reaches peak concurrency 3, keeps input
  order, marks the tool result `isError` while keeping the successes;
  `DELEGATION_CYCLE`/`DELEGATION_DEPTH_EXCEEDED`/`DELEGATION_CHAIN_INVALID` reject
  before any operation runs; management actions honor `lockTimeoutSeconds`.

### 13.2 Real pi 1.7 evidence (headless, `/tmp` workspace)

Real `pi --print` driven by an offline scripted provider, with the **generated
`rteam-agent.ts` extension** loaded from a real recruited employee profile, and a
stand-in `pi` (`RTEAM_PI_BIN`) for the delegated children that logs start/end.

| Scenario | Observed |
|---|---|
| Two `rteam` delegate calls in one assistant message (bob, carol) | children started at the same millisecond, both ended at ~900 ms → parallel |
| Two delegate calls to the **same** target (bob, bob) | second child started 262 ms after the first ended → serialized by the employee lock |
| Chain propagation | both children saw `RTEAM_DELEGATION_CHAIN=alice` |
| Parent chain `carol`, target `carol` | tool result `DELEGATION_CYCLE: carol -> alice -> carol`; no child process spawned |
| Same-target ordering with `Promise.all` in codemode | covered by the unit-level `NestedToolCallRunner` probe; no `executionMode` → peak 3, `sequential` → peak 1 |

### 13.3 Manual acceptance matrix (⏳ pending)

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | Two different employees delegate from one codemode `Promise.all` in a real TUI | ⏳ pending | Watch both targets progress simultaneously and compare wall-clock time with a serial baseline |
| 2 | Same-employee double delegate from the TUI | ⏳ pending | Confirm the second call reports waiting on the employee lock and starts after the first |
| 3 | Delegation cycle from a real model (A→B→A) | ⏳ pending | Let A delegate to B and B try A; expect `DELEGATION_CYCLE` in the tool result |
| 4 | 4th-level delegation rejection | ⏳ pending | Chain A→B→C, let C delegate; expect `DELEGATION_DEPTH_EXCEEDED` |
| 5 | `rteam update` during a long delegate | ⏳ pending | Confirm `LOCK_TIMEOUT` after 30 s (or `--lock-timeout`) instead of a silent wait |
| 6 | `fire --purge` during a long delegate | ⏳ pending | Confirm it waits, then deletes only after the task returns, and the transcript is not lost |

Boundaries: parallel delegation multiplies pi processes, memory, and token spend;
locks cover employees, generations, and management state, not arbitrary tool side
effects; the depth limit is a product rule and shell-based `rteam delegate`
always restarts at depth 1.


## 14. Employee rename and cross-generation total cost

> Date: 2026-11-29.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-rename-total-cost.md`. Probe evidence:
> `plan/rteam-rename-total-cost-probe-report.md`. Report:
> `plan/rteam-rename-total-cost-report.md`.

Scope: `rteam rename <old> <new>` plus the agent `rename` action perform a hard
rename of an **idle** employee (no alias, sessions untouched, old lock scope kept
as a tombstone), and `status`/`show` report a deduplicated cost across every
generation.

### 14.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 243/243 | +34 over the 209 baseline |
| `npm run compile` | ✅ | `dist/**` regenerated |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end suite |

Covered by the suite:

- `test/lock-try-acquire.test.ts` (5 tests): `tryAcquire` takes an idle scope and
  leaves it clean; returns `undefined` immediately (no waiting) while another
  process holds the lock; refuses when a live waiter is queued ahead and leaves
  that waiter's ticket intact; `staleMs: 0` recovers a dead owner plus dead
  tickets; an aborted signal throws `TASK_ABORTED` without creating a ticket.
- `test/rename.test.ts` (10 tests): directory/metadata/extension move with
  byte-identical sessions (sha256), `AGENTS.md`/`settings.json` untouched, cost
  unchanged, old lock scope kept, old chat overlay removed; conflicts, same name,
  invalid names, and unknown employees rejected without side effects; custom
  `rteam-agent.ts` refused before the move (`EMPLOYEE_EXTENSION_CUSTOM`); busy and
  queued employees fail with `EMPLOYEE_BUSY` and succeed once idle; inactive
  employee keeps `active:false`/`firedAt`; `rollbackRename` restores directory and
  bytes; a forced write failure after the move is reported and leaves the
  employee usable; a missing pre-existing extension is removed again on rollback.
- `test/cost.test.ts` (9 tests): four usage sources match pi's `getSessionStats`
  (assistant, toolResult, compaction, usage entry); copied entries counted once;
  duplicate id inside one file resolves first-wins; numeric and object cost;
  missing/non-finite cost reported; UTF-8 split across a 256 KiB chunk and blank
  lines are handled; missing generation and malformed line become
  warnings while a torn trailing line is ignored; id-less entries counted once;
  a 2 000-entry file larger than one read chunk is scanned correctly.
- `test/cli-rename.test.ts` (4 tests): happy path with byte-identical sessions and
  a gone old name, `--json` shape, conflict/busy/usage errors, `--lock-timeout`,
  tombstone left behind.
- `test/cli-total-cost.test.ts` (4 tests): `status` header
  `NAME ACTIVE BUSY GEN MODEL THINKING CONFIG COST CONTEXT ACTIVITY` with `COST`
  after `CONFIG` (existing column indexes unchanged), `--json` `totalCost` next to
  pi's `cost`, `show` text plus `--json` `totalCost`, missing generation warning
  without failing status, and `totalCost` surviving a rename.
- `test/agent-extension.test.ts` (+2 tests): the `rename` action performs the real
  transaction through the tool, refuses self-rename, requires `name`, rejects
  conflicts, and fails fast with `EMPLOYEE_BUSY` when the target is locked.

### 14.2 Real-pi and real-session evidence

| Scenario | Observed |
|---|---|
| Real pi resume with `parentSession` pointing at a renamed-away directory | `pi --print --session …` replied `RESUMED-OK`, exit 0; `get_session_stats` worked and pi did not rewrite the header |
| Duplicate entry ids across generations (real employees) | planner 574 assistant messages → 479 unique ids; engineer 907 → 802; investigator 291 → 245 |
| Deduplication effect | planner 2.725109 raw → 1.988814 deduplicated (27.0% saved); duplicate ids never disagreed on cost |
| Scanner vs pi per generation (planner, frozen copies) | per-file scan total equal to `get_session_stats.cost` exactly (delta 0 for all four files) |
| Scan cost | 14.8 MB / 13 files / 6 employees ≈ 0.36 s including Node start-up; 6–63 ms per employee |
| `status.cost` vs `totalCost` | renamed employee: `cost` 0.465112 (current generation), `totalCost` 1.988814 |

### 14.3 Manual acceptance matrix (⏳ pending)

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | `rteam rename` in a real TUI-based workflow | ⏳ pending | Rename an idle employee, then `rteam chat <new>` and confirm the same conversation continues |
| 2 | `/resume` listing after a rename | ⏳ pending | Confirm the renamed employee's generations appear (flat roots, no error) and the old name is gone |
| 3 | Rename during a long `rteam chat` | ⏳ pending | Confirm `EMPLOYEE_BUSY` immediately and no directory change |
| 4 | `COST` column in a real terminal | ⏳ pending | Check alignment/format with long model names and a `-` row for an error target |
| 5 | Old chat overlay removal | ⏳ pending | Confirm `.rteam/runtime/chat/<old>` is gone and a new overlay is created under the new name |

Boundaries: rename never rewrites sessions or `AGENTS.md`; the old name is gone
(no alias); `locks/<old>` is kept forever; total cost is an estimate from
`usage.cost`, not a provider bill.


## 15. Status `CONTEXT` with plugin-provider models

> Date: 2026-11-29.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Probe: `plan/rteam-status-plugin-provider-context-probe-report.md`. Report:
> `plan/rteam-status-plugin-provider-context-fix-report.md`.

Scope: `CONTEXT` must never print `null%`, must keep a real `0%`, and must
distinguish "pi cannot estimate the context yet" from "the model has no context
window". rteam does not invent a percentage.

### 15.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 252/252 | +9 over the 243 baseline |
| `npm run compile` | ✅ | `dist/**` regenerated |
| `npm run check-dist` | ✅ | `dist/` matches a clean build of `src/` |
| `npm run acceptance` | ✅ PASS | fake-pi end-to-end suite |

Covered by the suite:

- `test/rpc.test.ts` (+2): `contextUsage: {tokens: null, percent: null}` is kept
  as `null` (not normalized); `percent: 0` is kept as `0`; a missing
  `contextUsage` stays absent.
- `test/runtime.test.ts` (+3): status keeps `null` vs `0`; a missing
  `contextUsage` with `state.model.contextWindow` yields
  `contextUsage: {contextWindow}` without a fabricated percent; a model that
  declares no window gets one `model-context-window-missing` warning and no
  `error`.
- `test/cli-status-context.test.ts` (4): `formatContext` unit table
  (`undefined`/`null`/`NaN`/`Infinity` → `-`, `0` → `0%`); table cells `1.8%`,
  `0%`, `-` (never `null%`); `--json` preserves all three semantics and the
  fallback window; warning on stderr with exit 0.
- `test/fixtures/fake-pi.mjs`: new `FAKE_PI_CONTEXT_USAGE`
  (`normal`|`missing`|`null`|`zero`) and `FAKE_PI_CONTEXT_WINDOW`
  (`<number>`|`missing`) knobs.

### 15.2 Real pi 1.7.0 evidence

Minimal extension using `pi.registerProvider("litellm", { models: [...] })` in a
`/tmp` employee agent dir, `rteam status` via real pi (no network requests):

| Model definition | `status` table CONTEXT | `status --json` |
|---|---|---|
| plugin model, **no** `contextWindow` (`litellm/litellm-no-window`) | `-` + stderr `model-context-window-missing` | `contextUsage` omitted, `contextWarnings[0].code = model-context-window-missing` |
| plugin model with `contextWindow: 200000`, empty session | `0%` | `{tokens: 0, contextWindow: 200000, percent: 0}` |
| plugin model with `contextWindow: 200000`, session ends with a compaction and no post-compaction assistant turn | `-` (previously `null%`) | `{tokens: null, contextWindow: 200000, percent: null}` |

Additionally verified via real pi RPC that `get_available_models` returns the same
registry objects: the model without `contextWindow` also lacks it in the catalog,
so the catalog cannot backfill the window (and matching a routed model would be a
guess). rteam therefore does not call it.

### 15.3 Manual acceptance matrix (⏳ pending)

| # | Check | Status | How to verify |
|---|---|---|---|
| 1 | Real litellm plugin with `contextWindow` declared | ⏳ pending | Run `rteam status` in a workspace whose employee uses the real plugin and confirm a percentage appears |
| 2 | Real litellm plugin **without** `contextWindow` | ⏳ pending | Confirm `-` plus the `model-context-window-missing` warning, and that `rteam chat` still works |
| 3 | `CONTEXT` right after a real compaction | ⏳ pending | Compact an employee, then `rteam status` before the next turn: expect `-`, not `null%` |
| 4 | TUI footer vs `rteam status` | ⏳ pending | Compare pi's own context display with rteam's `CONTEXT` for the same session |

Boundaries: rteam reports what pi reports. A plugin provider that omits
`contextWindow` cannot be given a percentage by rteam; the fix belongs in the
plugin's model definition (or in pi's extension-provider composition).

rteam deliberately does **not**:

- substitute the `models.json` default of 128000 for a plugin model that omits
  `contextWindow` (it would look precise while being a guess);
- borrow a window from another model in the catalog;
- derive a percentage from `tokens.total` (cumulative session usage, not the
  current context);
- emit `model-context-window-missing` when the RPC probe itself failed — a
  failed `get_state`/`get_session_stats` reports `error` only, because nothing is
  known about the model in that case.

A real percentage therefore requires the plugin (or `models.json`) to declare the
model's real `contextWindow`.

---

## 16. Live `delegate` progress in the TUI

> Date: 2026-11-30.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-delegate-progress.md`. Probe:
> `plan/rteam-delegate-progress-probe-report.md`. Report:
> `plan/rteam-delegate-progress-report.md`.

Scope: while `rteam delegate` runs, the parent TUI shows a rich per-target panel
(phase, generation, elapsed, context size, step/tool counters, current tool and a
`latest:` excerpt of the newest content) and a footer overview. Progress is **display-only**: it must never reach the parent
conversation, the tool `content`, the tool `details`, or any session entry, and
it must be a hard no-op outside the TUI.

### 16.1 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 310/310 | +55 over the 255 baseline |
| `npm run compile` | ✅ | `dist/` rebuilt from `src/` |
| `npm run check-dist` | ✅ | `dist/` matches a clean build |
| `npm run acceptance` | ✅ | typecheck + tests + compile + CLI smoke |

What the new tests pin down:

| Area | Assertion |
|---|---|
| reducer deltas | `message_update` is delta-only: text accumulates per `contentIndex`, `text_end` and `message_end` replace it with authoritative content |
| reducer phases | `tool_execution_start/end` -> `tool`/`tool_result`, `compaction_*` -> `compacting`, `agent_settled` -> `settling`, restart clears the previous generation's text |
| priority (Q2) | running tool > terminal state > last finished tool > latest assistant text > plain phase |
| text safety | ANSI/C0 control characters removed, single line, ≤120 chars for summary/tool rows, `sk-`/`ghp_`/`AKIA`/`Bearer`/`password=` redacted, `bash` args never summarised, paths reduced to two segments |
| widget (Q4, rev2) | rich layout: single target gets summary + tool + **complete** text; 2–3 targets get three-row blocks; 4–5 targets get one compact row each; >5 gets `+N more`; the widget never exceeds 10 array entries even when `maxLines` is raised |
| rich counters | `step` counts assistant messages, `tools` counts `tool_execution_start`, both survive a generation restart and stay per-target under parallel delegation |
| rich timing | `elapsed`, current-tool duration and `idle` advance from the injected clock with **no child event**; the 1 s ticker stops once every target is terminal and `end()` cancels it |
| full text | a 500+ char assistant message reaches the widget data verbatim for a single target (no 100/120-char cut, one array entry, word-wrapped by pi); the multi-target layout uses the tail budget instead, and a compact row stays ≤120 chars |
| tool + text together | a running tool no longer hides the latest assistant text: both rows are present in the same block |
| throttle (Q3) | bursts inside one phase collapse into a single repaint; a phase change repaints immediately; identical content is not repainted |
| cleanup (Q5) | `end()` cancels the timer and clears widget/status, is idempotent, and does not touch other calls' keys |
| isolation | `ctx.mode` = `rpc`/`json`/`print` -> zero `setWidget`/`setStatus` calls; `notify` is never used for progress; a throwing TUI disables progress without failing the delegate |
| key uniqueness | widget/status keys embed the tool call id, so concurrent `rteam` calls cannot clear each other |
| duplicate targets | `["bob","bob"]` gets two rows (`bob`, `bob #2`) that update independently, driven by per-target slots |
| untrusted text | a target name / tool name / failure code containing `\n`, ESC or C0 characters is sanitized before it reaches the widget (no newline, no ANSI, single row) |
| terminal vs tool | a timeout/abort that lands while a tool is running renders `failed [CODE]`/`aborted`, not `tool: …` |
| message roles | `message_start` for `user`/`toolResult`/`custom`/`system` never wipes the assistant text |
| late UI failure | a panel that painted successfully is still cleared when a later `setWidget` throws |
| parent session | a delegate run calls `appendEntry` **0** times (progress is display-only) |
| result integrity | the final tool `content`/`details` contain no progress text, no widget key and no `uiWarnings` from progress; a throwing `onProgress` still returns the same result |
| rich e2e | two assistant turns + two tool calls through `fake-pi` end at `step 2 · tools 2`, `endedAt >= startedAt`, and the final answer stays visible as the single target's text row |
| context formatting | `ctx 12.3k/200k 6.2%`, `ctx 12.3k` (no window), `ctx ?/200k` (tokens unknown), `ctx ?` (nothing known), `ctx ~900` (estimate) — a window is never fabricated (no 128000 fallback) |
| context merge | `tokens: null` from pi clears the stale number but keeps the window; a partial update never drops a known window; a generation restart keeps the window and forgets the tokens |
| context estimate | a `message_end` usage becomes `tokens = totalTokens`, else `input+output+cacheRead+cacheWrite`, marked `estimated`; all-zero usage means "no information", and a user message never touches it |
| context polling | `fake-pi` reports 1200 → 3400 → 5600 tokens during one delegate: the snapshots carry growing, pi-reported values with `estimated: false`, and the final widget shows `ctx 5.6k/200k 2.8%` |
| no window | with `FAKE_PI_CONTEXT_USAGE=missing` and `FAKE_PI_CONTEXT_WINDOW=missing` the row shows `ctx ~18` only: no slash, no invented denominator |
| latest excerpt | text tail (≤80 chars, ANSI/C0 stripped, redacted) → tool action/result (`> read src/parser.ts`, `· bash error`, never a command line) → phase word (`compacting`, `waiting for the employee lock`) |
| latest in every layout | 1/2/3/4/5-target layouts each show context + a `latest:` item per target; the compact row drops `gen`/`s t`/`idle` first and never the context or the excerpt (≥24 chars) |
| ticker + context | advancing the clock and firing the ticker repaints elapsed without losing the last known `ctx` value |
| RPC isolation | `RpcProcess.onEvent` exceptions are recorded in `eventCallbackErrors`, never in `uiWarnings`, and never interrupt stdout handling |

### 16.2 Fake-pi evidence (headless, no TUI)

`FAKE_PI_PROGRESS=stream` streams `message_start` -> `text_delta` -> `text_end` ->
`tool_execution_start` -> `tool_execution_end`, then settles. Feeding it through
`delegateEmployee` with an `onProgress` collector produced:

```text
phases: starting, thinking, assistant, assistant, assistant, tool, tool_result,
        assistant, assistant, settling, done
texts:  ["Working", "Working on the parser", "FINAL-TEXT"]
lines:  starting | thinking | "Working" | "Working on the parser" |
        tool: bash | tool: bash ok (12ms) | done
result: FINAL-TEXT, uiWarnings: []
```

With `FAKE_PI_PROGRESS_TURNS=2` (two assistant messages, two tool calls) the
richest snapshot was:

```text
rteam delegate · 1 target · 00:00
  alice · done · gen 1 · 00:00 · step 2 · tools 2
  "FINAL-TEXT"
```

The fake child's `bash` args (`echo TOPSECRET-COMMAND`) and result
(`TOPSECRET-RESULT`) never appear in any progress snapshot or line, and the final
`DelegateResult` is byte-identical to the run without progress.

### 16.3 Manual acceptance matrix (⏳ pending)

| # | Scenario | Status | Expected observation |
|---|---|---|---|
| 1 | Two targets in one delegate | ⏳ pending | Two rows appear immediately; each updates independently; both finish |
| 2 | Same target delegated twice | ⏳ pending | Second row shows `queued` until the first finishes |
| 3 | Escape / abort during a run | ⏳ pending | Panel and footer disappear immediately; tool result is aborted/error |
| 4 | `timeoutSeconds` exceeded | ⏳ pending | Panel cleared; final error mentions the timeout |
| 5 | Mid-run compaction / restart | ⏳ pending | `compacting` then `restarting · gen N`; no stale text from the previous generation, counters keep growing |
| 6 | Six or more targets | ⏳ pending | Five rows plus `+N more`, no more than 10 widget entries |
| 7 | Narrow terminal | ⏳ pending | Summary/tool rows stay single-line; the full text row wraps inside the widget and never enters the transcript |
| 8 | Transcript check | ⏳ pending | Chat area shows only the final tool result; no progress text anywhere |
| 9 | Concurrent delegate calls (codemode) | ⏳ pending | Each call keeps its own panel; one finishing does not clear the other |
| 10 | Nested delegate | ⏳ pending | Parent shows only the direct child's `tool: rteam` activity (no recursion) |
| 11 | Long answer from one target | ⏳ pending | The complete last message is visible above the editor (several wrapped lines), nothing is cut mid-sentence |
| 12 | Silent child (long `bash`) | ⏳ pending | Elapsed, tool duration and `idle` keep ticking once per second without new events |
| 13 | Real context numbers | ⏳ pending | `ctx` matches `rteam status` `CONTEXT` for the same employee/session after the run |
| 14 | Plugin provider without a window | ⏳ pending | Row shows `ctx 12.3k` or `ctx ?` (never `/128000`), and `rteam status` shows `-` + the `model-context-window-missing` warning |
| 15 | Five targets on a narrow terminal | ⏳ pending | Every row still contains `ctx` + the current tool + a `latest:` excerpt; nothing is dropped |

### 16.4 Boundaries and known gaps

- **Not persisted, not replayed.** After the run the panel is gone; the transcript
  only ever holds the final tool result. There is no progress history.
- **No RPC host progress.** `rteam` guards on `ctx.mode === "tui"`, so an RPC host
  never sees progress, by design.
- **Nested delegation is not recursive.** A child's own `rteam delegate` call shows
  up as one `tool: rteam` row in the child's progress; its grandchildren are not
  proxied through the parent.
- **Redaction is best-effort.** Unusual token shapes may still slip through; the
  widget deliberately shows no tool args, tool results, stderr or reasoning to
  keep the exposure surface small.
- **The full text row is unbounded (by design).** A single-target panel prints the
  whole latest assistant message as one widget entry; pi word-wraps it, so a very
  long answer occupies many screen lines and can temporarily push the editor down.
  The only guard is the 16 KiB assistant buffer. Multi-target panels use the tail
  budget instead, and 4–5 target rows drop the text when less than ~20 columns
  remain.
- **Physical lines ≠ array entries.** pi renders each array entry as a `Text`
  component that word-wraps, so "≤10 entries" does not mean "≤10 screen lines".
- **The context number is a snapshot, and sometimes an estimate.** It is pi's own
  projection when `get_session_stats` answers; otherwise it comes from the last
  assistant usage and is marked `~`. Either way it steps once per turn, and after a
  compaction it is briefly unknown (`ctx ?/200k`) instead of showing the
  pre-compaction size.
- **Polling `get_session_stats` mid-run is source-verified, not live-verified.** In
  pi 1.7.0 the RPC `prompt` handler starts the run without blocking the command
  loop (`void session.prompt(...)` then `return undefined`) and
  `getSessionStats()` is a synchronous projection (no agent lock, no model call).
  The fake-pi e2e test interleaves the polls with the child's events; a live
  streaming probe against a local OpenAI-compatible stub was **not** achieved in
  this environment (pi 1.7.0 aborted the stub's SSE stream), so manual item 13
  stays ⏳.
- **A mid-run abort surfaced a pre-existing `PromiseRejectionHandledWarning`**
  inside `runSupervisedPrompt`'s waiter bookkeeping under `node:test` (a plain
  `RpcProcess.promptAndSettle` abort is clean, and no warning is emitted outside
  the test runner). It predates this change, does not involve the progress code,
  and is recorded here rather than fixed in this task.

---

## 17. `manage` employees may write inside the company directory

> Date: 2026-12-01.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Report: `plan/rteam-manage-rteam-access-report.md`.

Scope: an employee whose `employee.json` has `permissions.manage: true` may use
`write`/`edit` on any path inside the company directory (`.rteam/`),
including new files and new directories. Every other employee keeps the previous
behaviour, with the previous message.

### 17.1 What the guard actually covers

| Layer | Detail |
|---|---|
| Hook | the generated employee extension's `tool_call` handler (`src/agent-extension.ts`) |
| Tools blocked for non-`manage` | `write`, `edit` (path from `path` / `file_path`, leading `@` stripped) |
| Tools blocked best-effort | `bash`, only when the command mentions the company directory **and** looks like a direct write (`rm`/`mv`/`cp`/`tee`/`sed -i`/redirects/…) |
| Not blocked | `read`, `grep`, `find`, `ls`, `codemode` itself (its nested calls go through the same tool pipeline, so they are checked), anything outside the company directory |
| Identity | baked into the generated `extensions/rteam-agent.ts` at recruit/rename time — never from tool arguments or the environment |
| Permission | `employee.json.permissions.manage`, re-read on **every** tool call through `readEmployeePermissions()` (no generation recovery, no caching, fails closed on any error) |
| Path classification | `realResolve()` through the nearest existing ancestor, so symlinks and `..` are judged by their real target |

### 17.2 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 317/317 | +7 over the 310 baseline |
| `npm run compile` | ✅ | `dist/` rebuilt from `src/` |
| `npm run check-dist` | ✅ | `dist/` matches a clean build |
| `npm run acceptance` | ✅ | typecheck + tests + compile + CLI smoke |

| Area | Assertion |
|---|---|
| manage write/edit | `company.json`, `employees/<name>/employee.json`, `settings.json`, `locks/.company`, a brand-new nested directory and an `@`-prefixed path are all allowed for a `manage` caller |
| manage bash | the best-effort heuristic is skipped for `manage` callers (`rm -rf`, redirects, `ln -s`), and still fires for everyone else |
| non-manage unchanged | the same paths return `{ block: true }` with the byte-identical message `BLOCKED: write may not write inside .rteam (<path>)` |
| permission is live | flipping `manage` in `employee.json` between two tool calls changes the result immediately, with no restart |
| fail closed | broken JSON, an invalid permission value, an invalid array shape or an unknown/invalid employee name all fall back to `manage: false` (the guard never throws) |
| outside the company dir | `src/app.ts`, `..` back out of the directory and a symlink pointing outside stay unaffected for every employee |
| symlink into the directory | `company-link/company.json` (symlink → company dir) is still blocked for non-`manage` callers and allowed for `manage` callers |
| real writes | the atomic writer creates a new nested company file and rewrites `settings.json` after the guard authorises the path |
| generated profile | `AGENTS.md` states the default prohibition, the `manage` exception, `rteam update --permission manage=true`, and that the file itself grants nothing |

### 17.2b Real-artifact evidence (no model call)

A throwaway workspace was created with the compiled CLI (`rteam init` + `recruit`),
then each employee's **generated** `extensions/rteam-agent.ts` was imported the way
pi imports it and its `tool_call` handler was fired directly:

| Caller | `write company.json` | `edit bob/employee.json` | `write new nested dir` | `bash rm -rf sessions` | `bash cat company.json` | `write src/app.ts` |
|---|---|---|---|---|---|---|
| `bob` (default) | BLOCKED (original message) | BLOCKED | BLOCKED | BLOCKED (heuristic) | allowed | allowed |
| `alice` (`manage`) | allowed | allowed | allowed | allowed | allowed | allowed |

Live revocation through the same handler instance: `manage=true` → allowed,
`manage=false` → BLOCKED (no reload), `employee.json` broken → BLOCKED,
`manage=true` again → allowed. The generated `AGENTS.md` contains the `manage`
clause.

---

### 17.3 Manual acceptance matrix (⏳ pending)

| # | Scenario | Status | Expected observation |
|---|---|---|---|
| 1 | `manage` employee repairs `company.json` in a real TUI | ⏳ pending | `write` succeeds, no guard block, file content changed |
| 2 | non-`manage` employee tries the same | ⏳ pending | tool result contains `BLOCKED: write may not write inside .rteam (…)` |
| 3 | revoke `manage` mid-session | ⏳ pending | the next `write` is blocked without restarting the session |
| 4 | real `bash` write by a non-`manage` employee through a script | ⏳ pending | write succeeds (documented gap, not a security boundary) |

### 17.4 Boundaries and known gaps

- **The guard is cooperative, not a sandbox.** The employee process runs as the
  operator's user, so `bash` can always reach the company directory through a
  script, `python -c`, base64, a child process or a symlink. Only obvious direct
  writes are caught, which is deliberate: the heuristic must not block reads.
  This gap is unchanged by this feature and applies to every non-`manage`
  employee.
- **The heuristic has false positives.** While writing this section, a shell
  command that merely *documented* a path like `<name>` was blocked by the
  company-redirect pattern (`.rteam…<name>` looks like a redirect to the
  heuristic). A `manage` employee is not affected; a non-`manage` one must
  rephrase or ask an operator.
- **`manage` is not a workspace sandbox.** It only removes the company-directory
  block. Writing elsewhere was never restricted, and granting `manage` does not
  widen access to anything outside the company directory.
- **The block message is unchanged**, so tooling that matches
  `BLOCKED: <tool> may not write inside .rteam (` still works.
- **A broken `employee.json` denies `manage`.** The guard fails closed, so a
  `manage` employee cannot use its own broken profile to authorise itself; an
  operator (`rteam update`) must repair it.

---

## 18. Employee clone

> Date: 2026-12-03.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Plan: `plan/rteam-employee-clone.md`; report: `plan/rteam-employee-clone-report.md`.

Scope: `rteam clone <source> <new>` and the employee-side `rteam` action `clone`
copy the configuration of an idle employee into a new employee. Metadata, the
generated wrapper and the initial generation are re-created; session history,
credentials, caches and trust decisions are never copied.

### 18.1 Copy / exclude boundary

| Content | Behavior |
|---|---|
| `description`, `permissions`, `tools` | copied (overridable) |
| behaviour settings | copied, minus the host/runtime keys (`lastChangelogVersion`, `sessionDir`, `defaultProjectTrust`, `telemetry`, `packages`, `extensions`, `skills`, `prompts`, `themes`, `keybindings`), which are dropped with a warning |
| `AGENTS.md` | the neutral template is regenerated for the new name; custom text is copied verbatim with a warning when it names the source |
| `skills/**` | copied for directories containing `SKILL.md`; a skill whose tree contains a symlink resolving outside itself is skipped with a warning |
| `extensions/*` | not copied by default (`--with-extensions` / `withExtensions: true`); escaping symlinks are skipped; the generated wrapper is always rewritten |
| `employee.json` | regenerated: new name, new timestamps, `active: true`, generation 1 |
| `sessions/**` | excluded; the clone gets one new `gen-0001.jsonl` header and nothing else |
| `auth.json`/`models.json` | re-linked from the configured global agent dir; source bytes are never copied |
| `trust.json`, `models-store.json`, `bin/`, plugin caches, unknown entries | excluded and reported |

### 18.2 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 340/340 | +23 over the 317 baseline |
| `npm run compile` | ✅ | `dist/` rebuilt from `src/` |
| `npm run check-dist` | ✅ | `dist/` matches a clean build |
| `npm run acceptance` | ✅ | typecheck + tests + compile + CLI smoke |

| Area | Assertion |
|---|---|
| profile copy | description/permissions/tools/settings/AGENTS/skills are copied; `employee.json` is regenerated with a new name, `active: true`, generation 1 and new timestamps |
| excluded content | the clone has exactly one session file; `gen-0002.jsonl`, `models-store.json`, `trust.json`, `bin/`, `pi-web-access/` never appear and are reported in `excluded` |
| wrapper identity | the regenerated wrapper contains the clone's name and **published** directory (never the staging path) — a regression test that caught a real staging-path leak |
| source immutability | a full recursive sha256 tree of the source is identical before and after a clone (no generation repair, no write) |
| settings filter | host/runtime keys are dropped with `clone-settings-filtered`; `defaultTools`, `compaction`, model/thinking and custom keys survive |
| AGENTS rules | template → regenerated; custom → byte-identical copy + `clone-agents-copied`; missing → neutral template + `clone-agents-missing`; `--agents` overrides |
| custom wrapper | `EMPLOYEE_EXTENSION_CUSTOM`, nothing created, source unchanged |
| name rules | conflict `EMPLOYEE_ALREADY_EXISTS`; same name `INVALID_INPUT`; invalid name `INVALID_NAME`; missing source `EMPLOYEE_NOT_FOUND` |
| locking | a held or queued source lock fails fast with `EMPLOYEE_BUSY`; the clone keeps working once idle; a failed clone releases both locks (`tryAcquire` on the company lock succeeds immediately) |
| rollback | a failure inside the profile writer (invalid skill name) leaves no published employee, no `.clone-*` staging directory, and an unchanged source |
| inactive source | allowed, reported (`clone-source-inactive`), and the clone is active |
| manage permission | copied plus `clone-manage-permission`; `--permission manage=false` drops it |
| extensions | default: not copied + `clone-extensions-skipped`; `--with-extensions`: copied (except the wrapper) + `copiedExtensions` |
| symlink containment | a skill symlink and an extension symlink pointing outside the profile are skipped with warnings |
| result shape | `resources[].target` points at the published profile; `copied`/`excluded`/`warnings` are stable and covered by the CLI `--json` test |

### 18.3 Real CLI evidence (compiled `dist/cli.js`)

A throwaway workspace (`rteam init` + `recruit alice` with a custom skill,
`extensions/custom-tool.ts`, `trust.json`, `models-store.json`,
`gen-0002.jsonl`) was cloned with the compiled CLI:

```text
$ rteam clone alice bob
Cloned alice -> bob
Directory: /tmp/rteam-clone-smoke-…/.rteam/employees/bob
Session: …/bob/sessions/gen-0001.jsonl (generation 1)
Copied: description, permissions, tools, settings.json, AGENTS.md, skills/review
Not copied: models-store.json, trust.json
rteam: warning: The clone has the "manage" permission, so it can change .rteam/ like "alice" does [clone-manage-permission]
rteam: warning: Not copied from source extensions/: custom-tool.ts (use --with-extensions to copy them) [clone-extensions-skipped]
rteam: warning: Not copied from source: models-store.json, trust.json (…) [clone-excluded]
```

The resulting profile contains `AGENTS.md`, `auth.json`/`models.json` symlinks,
`extensions/rteam-agent.ts` (`"employee": "bob"`, `"employeeDir": ".../employees/bob"`),
`sessions/gen-0001.jsonl`, `settings.json` (model + thinking preserved),
`skills/review/{SKILL.md,checklist.md}` — and no history, caches or trust file.
The source tree hash was unchanged, `rteam doctor` reported 8 ok / 0 warnings,
and repeated runs left no `.clone-*` staging directory behind.

Error paths verified with the same binary: conflict, same name, custom wrapper
and missing source all exit 1 with a hint and create nothing.

### 18.4 Manual acceptance matrix (⏳ pending)

| # | Scenario | Status | Expected observation |
|---|---|---|---|
| 1 | Clone an employee in a real TUI session, then `rteam chat` the clone | ⏳ pending | the clone starts with an empty session and the copied configuration applied |
| 2 | Clone via the employee-side `rteam` action from a `manage` employee | ⏳ pending | tool result reports the clone; no progress widget appears |
| 3 | Clone while the source is running a delegate | ⏳ pending | immediate `EMPLOYEE_BUSY`, no new directory |
| 4 | `--with-extensions` clone whose extension registers a custom tool | ⏳ pending | the tool loads in the clone and not in a default clone |
| 5 | Clone a custom-`AGENTS.md` employee and read the warning in the TUI | ⏳ pending | warning lists the stale source name |

### 18.5 Boundaries and known gaps

- **Not a hot-cache reuse.** The clone has new paths, a new wrapper and a new
  session, so pi's system prompt/tool prefix cache starts cold; cloning does not
  inherit the source's cache.
- **Custom `AGENTS.md` is copied verbatim.** It may reference the source name,
  directory or absolute paths; the warning is the only signal, rteam never
  rewrites operator text.
- **Extension files are opt-in** because they execute arbitrary code on start.
  `tools.extensions` entries whose files were not copied only produce a warning.
- **Settings filtering is a fixed list.** An operator-defined key that happens to
  describe host state is copied; use `--setting` to remove/override it.
- **Credentials are re-linked, not cloned.** A source profile that pointed
  elsewhere gets `clone-resource-target-dropped` and the configured global agent
  dir instead.
- **Inactive sources can be cloned** and the clone is created active; the
  `clone-source-inactive` warning is the only trace of the source's state.
- **The clone never inherits the source chat overlay**, locks or runtime
  directory; those are company-level or name-derived.

---

## 19. Employee-side `status` action

> Date: 2026-12-03.
> Environment: Linux/WSL2, Node.js 24.16.0, npm 11.13.0, pi 1.7.0.
> Report: `plan/rteam-agent-status-action-report.md`.

Scope: the employee-side `rteam` tool gained a read-only `status` action:

```json
{ "action": "status", "target": "<employee>" }
```

It returns the same data as `rteam status <name> --json` (context usage, tokens,
model/thinking, configured model/thinking, busy/active, generation, cost,
`totalCost`, warnings, probe `error`) as stable JSON text.

### 19.1 Contract

| Property | Behavior |
|---|---|
| Permission | none (same class as `list`/`show`/`history`); any employee may query any employee, including itself |
| Lock | none taken; the target's lock state is only *read* (`busy`/`lockOwner`) |
| Side effects | none on rteam's side: the probe starts pi in RPC mode with `RTEAM_APPLY_BEHAVIOR=0` and read-only trust resolution; it never applies the configured model/thinking, never starts a task and never creates a generation. **pi itself** appends one `thinking_level_change` entry per RPC start (see 19.5) |
| Reuse | delegates to `getEmployeeStatus()` — no separate RPC implementation |
| Response | `JSON.stringify(status, null, 2)` in the tool text plus the same object in `details.result` |
| `contextUsage` | `tokens`/`percent` may be `null`, `contextWindow`-only when pi reports no usage, or absent when the active model declares no window (`contextWarnings` explains it); never coerced to `0` |
| Parameter rules | `target` is required and must name exactly one employee; missing / array / non-string → `INVALID_INPUT`; unknown name → `EMPLOYEE_NOT_FOUND` |
| Progress UI | none (not a delegate action; no widget, no status line, no transcript entry) |

### 19.2 Automated checks

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

| Command | Result | Notes |
|---|---|---|
| `npm run typecheck` | ✅ | no diagnostics |
| `npx tsx --test test/*.test.ts` | ✅ 344/344 | +4 over the 340 baseline |
| `npm run compile` | ✅ | `dist/` rebuilt from `src/` |
| `npm run check-dist` | ✅ | `dist/` matches a clean build |
| `npm run acceptance` | ✅ | typecheck + tests + compile + CLI smoke |

| Area | Assertion |
|---|---|
| success shape | the tool text parses as JSON and carries `target`, `active`, `busy`, `generation`, `sessionFile`, `model`, `thinking`, `configuredModel`, `configuredThinking`, `contextUsage`, `tokens`, `cost`, `totalCost`, `uiWarnings`; `details.result` mirrors it |
| real pi probe (normal) | fake pi reports `{tokens: 12300, contextWindow: 200000, percent: 6.15}` and it is passed through unchanged |
| real pi probe (null) | post-compaction `{tokens: null, contextWindow: 1000, percent: null}` survives as null (never `0%`) |
| real pi probe (missing usage) | `{contextWindow: 200000}` only — window from `get_state`, no invented percent |
| read-only probe (fake pi) | every child process logs `applyBehavior: "0"` and `mode: "rpc"`, and the target session file is byte-identical afterwards |
| no permission needed | an employee with `delegate`/`consult`/`compact*`/`manage` all disabled can query status |
| self status | `target: "<own name>"` works |
| parameter validation | missing target → `target is required for status` and **no probe runs**; array of two → `exactly one employee`; non-string → `INVALID_INPUT`; unknown name → `EMPLOYEE_NOT_FOUND` |
| no side effects | the call adds no delegate/consult/compact calls, no transcript entries, no widgets/status lines and no notifications |
| action registry | `status` is part of the tool description, the action enum, the prompt guidelines, and the "read-only actions paint nothing" regression test |

### 19.3 Manual acceptance matrix (⏳ pending)

| # | Scenario | Status | Expected observation |
|---|---|---|---|
| 1 | `manage`-less employee asks for `status` of a running teammate in a real TUI | ⏳ pending | JSON shows `busy: true` with a lock owner; the teammate's run is unaffected |
| 2 | `status` of an employee whose provider model has no `contextWindow` | ⏳ pending | `contextUsage` absent/short plus a `model-context-window-missing` warning |
| 3 | `status` while the observer itself is `delegate`-ing | ⏳ pending | the probe returns promptly and does not queue behind the caller's own lock |

### 19.4 Boundaries

- The probe spawns a short-lived `pi` RPC child per call; it is not free. Repeated
  polling in a tight loop is the caller's responsibility.
- `status` reports the *session* model/thinking that pi has loaded plus the
  employee's *configured* values; it never applies the configured values (that is
  the extension's job at the next authoritative start).
- `cost` is pi's number for the current generation; `totalCost` comes from the
  local deduplicated scan across generations and may be absent if the scan fails
  (`costWarnings`).
- `error` only covers the RPC probe; profile-level problems (invalid
  `employee.json`, missing generation) still fail the whole call with the usual
  error codes.

### 19.5 Finding: pi appends to the session on every RPC start (pre-existing)

While verifying "never writes the target session", a real `pi` 1.7.0 RPC probe was
run three ways. All three sessions started from an identical file:

| Probe | Session appended | `get_session_stats().tokens` |
|---|---|---|
| raw `pi --mode rpc --session <file>` (no rteam extension, no rteam code) | **+1 line** (`{"type":"thinking_level_change",…,"thinkingLevel":"off"}`) | reported normally |
| `rteam status <name>` (existing CLI command, same `getEmployeeStatus`) | **+1 line per run** (repeated runs keep appending) | reported normally |
| raw `pi --mode rpc --no-session --session <file>` | 0 lines | `input/output/…: 0` — the session is not loaded |

So the write comes from pi's own session bookkeeping, not from rteam, and it is
shared with the pre-existing `rteam status` command. pi's `--no-session` flag
suppresses it but destroys the numbers status exists to report, so rteam keeps
loading the session. Consequences and options:

- Repeated `status` calls (CLI or tool) add one small entry per probe to the
  target's session; this changes its mtime and therefore `recentActivity`.
- rteam's own code writes nothing: no generation, no lock, no task, no
  `employee.json`/`settings.json` change, and `RTEAM_APPLY_BEHAVIOR=0` reaches
  every child.
- A strictly zero-write status would have to stop starting pi and derive
  tokens/context from the session file locally (`rteam` already mirrors pi's
  token calculation for the progress estimate, and `rteam show` stays file-only),
  at the cost of pi's authoritative numbers. That redesign is deliberately **not**
  part of this change; it needs an explicit decision because it changes the
  existing `rteam status` semantics.
