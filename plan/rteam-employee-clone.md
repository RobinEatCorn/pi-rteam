# Employee clone — plan

> Status: implemented (TG2–TG4), **not committed**.
> Probe: `plan/rteam-employee-clone-probe-report.md` (TG1, read-only investigation).
> Report: `plan/rteam-employee-clone-report.md`.
> Baseline HEAD when planning: `a46d8bc`.

## 1. Goal

Give rteam a way to create a new employee from an existing one's **configuration**
without copying its history, credentials or caches:

```bash
rteam clone <source> <new> [--json] [--lock-timeout <s>] [--with-extensions]
```

and the employee-side action `{ "action": "clone", "target": "<source>", "name": "<new>" }`.

## 2. Confirmed decisions (operator-selected)

| # | Question | Decision |
|---|---|---|
| Q1 | `AGENTS.md` | neutral template → regenerate for the new name; custom text → copy verbatim + warning when it mentions the source; `--agents` overrides |
| Q2 | `permissions` | copy all of them, including `manage`, with a warning; `--permission` overrides |
| Q3 | `settings` | copy behaviour keys, drop host/runtime keys with a warning |
| Q4 | custom extensions | a custom `extensions/rteam-agent.ts` aborts (`EMPLOYEE_EXTENSION_CUSTOM`); other `extensions/*` are opt-in (`--with-extensions`) |
| Q5 | inactive source | allowed; the clone is created `active: true` |
| Q6 | busy source | fail fast with `EMPLOYEE_BUSY` (no waiting) |
| Q7 | `bin/` and caches | always excluded (no opt-in) |
| Q8 | cloning a `manage` employee | allowed with a warning |
| — | self-clone through the agent tool | rejected (`INVALID_INPUT`); the caller holds its own lock, so it could only fail with `EMPLOYEE_BUSY` |
| — | CLI self-clone | operator may clone any source explicitly; only `source === new` is rejected |

## 3. Task groups

### TG1 — probe (done)

Read-only investigation of the employee directory, the reusable APIs
(`recruitEmployee`, `ensureRteamAgentExtension`, `createInitialGeneration`,
`installSkillFromDir`, `readEmployeeMetadata`, the management lock helpers) and
the lock/rollback constraints. Output: `plan/rteam-employee-clone-probe-report.md`.

### TG2 — clone core + management lock entry (done)

1. `src/scaffold.ts`: extract the profile-writing body of `recruitEmployee` into
   `createEmployeeProfile(options)`; `recruitEmployee` keeps its behaviour and
   error contract. The new function accepts an `identityEmployeeDir` so a staged
   profile can bake the **published** path into the generated wrapper.
2. `src/clone.ts`:
   - `cloneEmployee(workspaceRoot, source, input)` — the filesystem transaction.
   - read-only source access (`readEmployeeMetadata`, `readEmployeeSettings`,
     `readAgentsFile`, `isGeneratedAgentExtension`) — never `loadEmployee`, which
     can repair (and rewrite) a broken generation.
   - settings filtering (`NON_PORTABLE_SETTING_KEYS`), permission/tool merging,
     allowlist validation, AGENTS rules, skills/extensions selection with symlink
     containment checks, excluded-entry reporting.
   - staging directory `.rteam/employees/.clone-<random>` (hidden, and not a valid
     employee name, so `listEmployeeNames` never sees it), then one
     `renameSync(staging, employees/<new>)`.
   - rollback: remove staging on failure; remove the published directory when the
     post-publish `loadEmployee` validation fails.
3. `src/management.ts`: `cloneEmployeeLocked` — company lock → source
   `tryAcquire({ staleMs: 0 })` → clone → release. Busy/queued source →
   `EMPLOYEE_BUSY` with a hint. Same lock order as rename/update/fire.
4. `src/types.ts`: `CloneEmployeeInput`, `CloneEmployeeResult`.

### TG3 — CLI + agent action (done)

1. `rteam clone` with `--description`, `--permission`, `--tool-*`, `--setting`,
   `--agents`, `--with-extensions`, `--global-agent-dir`, `--lock-timeout`,
   `--json`; help text; `HELP` command list.
2. Agent action `clone` in `ACTIONS` + schema (`withExtensions`), `manage`
   permission, single `target`, required `name`, self-clone rejection, and the
   `promptGuidelines` entry.
3. No delegate-progress wiring: `clone` is not a delegate action.

### TG4 — tests + docs (done)

1. `test/clone.test.ts` (13 cases), `test/cli-clone.test.ts` (7 cases),
   `test/agent-extension.test.ts` (+2 cases, +1 gated action).
2. `README.md` (CLI section, agent action table, clone semantics),
   `docs/acceptance.md` §18, this plan, the report.

## 4. Non-goals

- Copying session history, cost history, credentials or caches.
- Rewriting operator text in `AGENTS.md`, skills or extensions.
- Copying `bin/`, `models-store.json`, `trust.json`, plugin caches or chat
  overlays.
- Hot cache reuse for the clone's system prompt.

## 5. Gates

```bash
npm run typecheck
npx tsx --test test/*.test.ts
npm run compile
npm run check-dist
npm run acceptance
```

`npm test` is never used: its `pretest` rewrites the tracked `dist/` directory.
