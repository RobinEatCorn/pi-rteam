# Employee clone — implementation report

> Date: 2026-12-03.
> Task: implement `rteam clone` (CLI + employee-side `rteam` action) from
> `plan/rteam-employee-clone-probe-report.md` and the confirmed decisions.
> Status: implemented, **not committed**, nothing pushed.
> Baseline HEAD: `a46d8bc` (`feat: allow manage employees to write company files`).

---

## 1. What was built

```bash
rteam clone <source> <new> \
  [--description <text>] [--permission <name=true>] \
  [--tool-allow|--tool-deny|--tool-extension <name>] \
  [--setting <key=json>] [--agents <file>] \
  [--with-extensions] [--global-agent-dir <dir>] \
  [--lock-timeout <seconds>] [--json]
```

```jsonc
// employee-side rteam tool
{ "action": "clone", "target": "<source>", "name": "<new>",
  "description"?, "permissions"?, "tools"?, "settings"?, "agentsMd"?, "withExtensions"? }
```

The clone is built from the source's **configuration**, never from a raw
directory copy: metadata, the generated wrapper and the initial generation are
re-created for the new employee, and history/credentials/caches/trust decisions
are never carried over.

## 2. Files and size

| File | Lines | Change |
|---|---|---|
| `src/clone.ts` | 541 | **new** — transaction core, settings/AGENTS/skills/extensions rules, staging + publish |
| `src/scaffold.ts` | +154/−? | `createEmployeeProfile()` extracted from `recruitEmployee`; optional `identityEmployeeDir` |
| `src/management.ts` | +70 | `cloneEmployeeLocked()` (company lock → source `tryAcquire`) |
| `src/types.ts` | +35 | `CloneEmployeeInput`, `CloneEmployeeResult` |
| `src/cli.ts` | +84 | `clone` command, `CLONE_USAGE`, help entry |
| `src/agent-extension.ts` | +71/−? | `clone` action, schema `withExtensions`, permission + self-clone checks, guideline |
| `test/clone.test.ts` | 506 | **new** — 14 cases |
| `test/cli-clone.test.ts` | 256 | **new** — 7 cases |
| `test/agent-extension.test.ts` | +85 | +2 cases, +1 gated action |
| `README.md` | +59 | CLI `clone` section, agent action row, semantics table |
| `docs/acceptance.md` | +121 | §18 (boundary, automated matrix, real CLI evidence, manual ⏳, gaps) |
| `plan/rteam-employee-clone.md` | 102 | **new** — plan (TG1–TG4, decisions, non-goals) |
| `plan/rteam-employee-clone-report.md` | this file | **new** |
| `dist/**` | rebuild | `dist/clone.*` new; `agent-extension`, `cli`, `management`, `scaffold`, `types` regenerated |

`src` + tests + docs: 13 files, **+638/−41** tracked plus 2 new source/test files
(`src/clone.ts`, `test/clone.test.ts`, `test/cli-clone.test.ts`) and `dist/clone.*`.

## 3. Behavior

### 3.1 Copy / regenerate / exclude

| Content | Behavior |
|---|---|
| `description`, `permissions` (incl. `manage`), `tools` | copied; `--permission`/`--tool-*` override |
| behaviour settings | copied over the recruit defaults; `--setting` deep-merges |
| host/runtime settings keys | dropped + `clone-settings-filtered` (`lastChangelogVersion`, `sessionDir`, `defaultProjectTrust`, `telemetry`, `packages`, `extensions`, `skills`, `prompts`, `themes`, `keybindings`) |
| `AGENTS.md` | template → regenerated for the new name; custom → byte-identical copy + `clone-agents-copied` when it mentions the source name/dir; missing → template + `clone-agents-missing`; `--agents` overrides |
| `skills/**` | only directories containing `SKILL.md`; whole-tree symlink containment; escaping skill or escaping nested link → skipped + `clone-skill-skipped` |
| `extensions/*` | not copied by default (`clone-extensions-skipped`, plus `clone-extension-tools-missing` when `tools.extensions` declares them); `--with-extensions` copies files/dirs except the wrapper, with symlink containment (`clone-extension-skipped`) |
| `extensions/rteam-agent.ts` | always regenerated for the new identity; a custom wrapper aborts with `EMPLOYEE_EXTENSION_CUSTOM` + repair hint |
| `employee.json` | regenerated: new name/timestamps, `active: true`, `generation 1` |
| `sessions/**` | excluded; one new `gen-0001.jsonl` header |
| `auth.json`/`models.json` | re-linked from the configured global agent dir (never copied bytes); a differing source target gives `clone-resource-target-dropped` |
| `trust.json`, `models-store.json`, `bin/`, plugin caches, unknown entries | excluded + one aggregated `clone-excluded` warning |

### 3.2 Locking

`cloneEmployeeLocked` takes the **company lock**, then the source's employee lock
with `tryAcquire({ staleMs: 0 })` — the same order as `rename`/`update`/`fire`, so
it cannot deadlock against `delegate`/`compact`, which only hold an employee lock.
A held **or queued** source fails immediately with `EMPLOYEE_BUSY` and a hint; the
clone never queues behind a task and never interrupts one. Company-lock waiting
honours `--lock-timeout` / `lockTimeoutSeconds` (default 30 s → `LOCK_TIMEOUT`).

### 3.3 Atomicity

1. everything is written into `.rteam/employees/.clone-<12 hex>`;
2. the staged `employee.json` is re-validated (`readEmployeeMetadata`);
3. a single `renameSync(staging, employees/<new>)` publishes it;
4. any failure removes the staging directory (and, if the post-publish
   `loadEmployee` check fails, the published directory), so there is never a
   partial employee and the source is untouched.

The staging name starts with `.` and is not a valid employee name, so
`listEmployeeNames`/`rteam list` never observe it.

## 4. Tests

`npx tsx --test test/*.test.ts` → **317 → 340 (+23)**, 340 pass, 0 fail.

- `test/clone.test.ts` (14): full copy matrix and independent profile; template vs
  custom vs missing AGENTS; custom wrapper refused; conflict/same-name/invalid
  name/missing source; busy **and queued** source; failed-clone rollback (no
  published dir, no staging leftovers, company lock free); inactive source;
  `manage` copy + override; `--with-extensions` (and never the wrapper); escaping
  skill symlink, escaping extension symlink and escaping nested extension link;
  symlinked skill directory; overrides (`description`/`agentsMd`/`settings`/
  `tools`); snapshot isolation from later source edits; **source tree sha256
  unchanged**; `resources[].target` points at the published profile.
- `test/cli-clone.test.ts` (7): happy path (fresh generation, exclusions, manage
  warning, wrapper identity), `--json` shape, conflict/missing/same/custom-wrapper
  exit codes and hints, busy source (cross-process lock), `--lock-timeout` with a
  held company lock, `--with-extensions` + `--description`/`--permission`/
  `--setting`/`--agents`, usage errors (exit 2) and `--help`.
- `test/agent-extension.test.ts` (+2): `clone` action end-to-end (details,
  generation 1, sessions, self-clone, missing name, target array, conflict) and
  busy-source failure; the existing permission-gate test now also covers
  `clone` → `PERMISSION_DENIED`.

## 5. Evidence

### 5.1 Automated (gates)

```text
npm run typecheck                ✅ no diagnostics
npx tsx --test test/*.test.ts    ✅ 340/340
npm run compile                  ✅
npm run check-dist               ✅ dist/ matches a clean build of src/
npm run acceptance               ✅ PASS
```

### 5.2 Real compiled-CLI run (throwaway workspace, deleted afterwards)

`rteam init` → `recruit alice` (custom skill `review` with a support file,
`extensions/custom-tool.ts`, `trust.json`, `models-store.json`, `gen-0002.jsonl`)
→ `rteam clone alice bob`:

```text
Cloned alice -> bob
Directory: /tmp/rteam-clone-smoke-…/.rteam/employees/bob
Session: …/bob/sessions/gen-0001.jsonl (generation 1)
Copied: description, permissions, tools, settings.json, AGENTS.md, skills/review
Not copied: models-store.json, trust.json
rteam: warning: The clone has the "manage" permission, so it can change .rteam/ like "alice" does [clone-manage-permission]
rteam: warning: Not copied from source extensions/: custom-tool.ts (use --with-extensions to copy them) [clone-extensions-skipped]
rteam: warning: Not copied from source: models-store.json, trust.json (…) [clone-excluded]
```

Observed in the resulting profile: `AGENTS.md`, `auth.json`/`models.json` symlinks,
`extensions/rteam-agent.ts` with `"employee": "bob"` and
`"employeeDir": "…/employees/bob"` (published path, not staging), a single
`sessions/gen-0001.jsonl`, `settings.json` with `defaultModel`/`defaultThinkingLevel`
copied, `skills/review/{SKILL.md,checklist.md}`, and no history/caches/trust.
`clone --with-extensions --json` reported
`"copied": [… "skills/review", "extensions/custom-tool.ts"]` and
`resources[].target` under `…/employees/carol/`.

The script also verified: source tree sha256 unchanged, conflict / same name /
custom wrapper / missing source all exit 1 with hints and create nothing,
`rteam doctor` → 8 ok / 0 warnings / 0 errors, and no `.clone-*` directory left
behind after all runs.

### 5.3 Defects caught by the new tests (fixed before the report)

1. **Staging path baked into the wrapper.** The first implementation generated
   `extensions/rteam-agent.ts` from the staging directory, so the clone's identity
   pointed at a path that was then renamed away — and `ensureRteamAgentExtension`
   even created `employees/<new>/extensions/` early, making the publish rename
   fail with `ENOTEMPTY`. Fixed with `identityEmployeeDir` + a direct wrapper
   write inside the staged profile; the test asserts the published path and that
   the source identity never appears.
2. **Staging paths in the reported result.** `--json`/`clone --with-extensions`
   returned `resources[].target` pointing at `.clone-…/auth.json`. Fixed by
   rewriting the targets after publish; asserted in `test/clone.test.ts` and
   re-verified with the compiled binary.

## 6. Deviations from the probe recommendations

- `--copy-extra`, `--copy-bin` and `--regenerate-agents` were not implemented:
  the confirmed decisions exclude `bin/` and unknown entries unconditionally and
  regenerate the neutral template automatically, so the flags would only add
  surface area. `--agents` already covers the "different AGENTS.md" case.
- `--description`, `--permission`, `--tool-*`, `--setting` and
  `--global-agent-dir` were added on top of the requested minimum so the CLI can
  adjust a clone without a second `rteam update`.
- A custom `extensions/rteam-agent.ts` is refused, as in `rename`
  (`EMPLOYEE_EXTENSION_CUSTOM`, same hint style).

## 7. Unverified / manual (⏳)

| # | Item | Status |
|---|---|---|
| 1 | Clone in a real TUI, then `rteam chat` the clone | ⏳ pending (needs a model/API key; not available here) |
| 2 | Clone through the employee-side `rteam` action in a real session | ⏳ pending |
| 3 | Clone while the source runs a real `delegate` | ⏳ pending (covered cross-process with a held lock instead) |
| 4 | `--with-extensions` clone whose extension registers a tool, loaded by pi | ⏳ pending |
| 5 | Warning rendering for a stale-name `AGENTS.md` in the TUI | ⏳ pending |

Not verified here: an actual pi process loading a cloned profile (no provider
credentials in this environment); the automated checks stop at the generated
files plus `loadEmployee` validation.

## 8. Risks / limitations

1. **Copied extension code runs on start.** `--with-extensions` is opt-in for that
   reason; copied files may contain the source's absolute paths or identity
   strings (rteam does not rewrite operator code).
2. **Custom `AGENTS.md` carries stale references** — warning only, by design.
3. **`settings` filtering is a fixed key list.** Unknown operator keys that happen
   to describe host state are copied; `--setting <key>=null` removes them.
4. **`manage` is copied** (with a warning): a `manage` caller can therefore mint
   another `manage` employee. This matches the confirmed decision; operators who
   want to avoid it pass `--permission manage=false`.
5. **Not a cache warm-up.** New paths/wrapper/session mean pi's prompt cache starts
   cold; cloning does not inherit the source's cached prefix.
6. **`tools.extensions` entries can outlive their files** when cloning without
   `--with-extensions`; only a warning is emitted (the tool simply will not exist).
7. **Inactive sources can be cloned** and the clone is created active — the
   warning is the only trace of the source's state.
8. **No copy of `bin/`, caches, trust or chat overlays** is intentional; a clone
   re-downloads `fd`/`rg` and re-makes project-trust decisions on first use.
9. Test-suite wall time grows by ~40 s (13 in-process clone tests on the filesystem
   plus 7 CLI spawns).

## 9. Compliance

- Not committed, not pushed; `plan/want.txt` and `plan/.want.txt.swp` remain
  untracked.
- No changes to `.rteam/`, `../pi`, or any governing `plan/*.md`.
- `npm test` was never run; only `typecheck`, `npx tsx --test`, `compile`,
  `check-dist` and `acceptance`.
- Temp artifacts: `/tmp/clone-smoke.sh` and the throwaway workspaces
  `/tmp/rteam-clone-smoke-*` (removed after the run).
