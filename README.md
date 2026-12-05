# rteam

Persistent multi-agent team harness for the [pi coding agent](https://pi.dev).

rteam gives every employee an isolated, persistent pi `agentDir` profile and adds
a small collaboration layer around it: synchronous delegation, snapshot
consultation, safe-point compaction, generation files, cross-process locks, and
an employee-side `rteam` tool. It does **not** prescribe roles, managers, teams,
or reporting relationships. The operator configures all of that.

This repository implements **Phase 1**. The design and implementation history are
in [`plan/rteam-phase-1.md`](plan/rteam-phase-1.md) and the reports under
[`plan/`](plan/). Phase 1 does not modify pi core.

---

## Requirements

- **Node.js >= 20**
- **pi >= 1.7.0** on `PATH` (for `--agent-dir` support)
- Provider credentials configured for pi, normally in `~/.pi/agent/auth.json`
- A provider/model available to pi (see `pi models`)

rteam invokes the `pi` executable. To use a different executable, set
`RTEAM_PI_BIN=/absolute/path/to/pi`.

---

## Install

`rteam` is a CLI. Install it with npm or from a release tarball. `pi install`
installs pi resources (extensions, skills, prompts, themes), not npm `bin`
entries, so it does **not** install the `rteam` command.

### npm package (recommended after publication)

```bash
npm install -g rteam
rteam --version
rteam doctor
```

### GitHub

```bash
npm install -g git+https://github.com/RobinEatCorn/pi-rteam.git
rteam --version
rteam doctor
```

Git installs use the committed `dist/`; no local build is required. A release
tarball is more stable and does not depend on npm's Git handling.

### Release tarball

```bash
npm install -g ./rteam-0.1.0.tgz
rteam --version
rteam doctor
```

### Development checkout

```bash
git clone <this-repository>
cd rteam
npm install
npm run compile
npm link                 # exposes the rteam command on PATH
rteam doctor
```

`npm run compile` compiles `src/` to `dist/` and makes `dist/cli.js` executable.
If you do not want to link globally, use `node /absolute/path/to/rteam/dist/cli.js`
in every example below.

### Why not `pi install`?

`pi install` installs pi resources, not package `bin` entries, and it does not
run rteam's build. Use `npm install -g` or the tarball for the CLI. Employee-side
`rteam-agent` is generated per employee by `rteam recruit`/`rteam update`; it is
not a global pi extension.

### Verify the installation

```bash
rteam --version
rteam doctor
```

`rteam doctor` checks Node.js >= 20, pi >= 1.7.0 (on `PATH` or via
`RTEAM_PI_BIN`), `dist/cli.js`, global auth/models, the current `.rteam`
workspace, and lock directory writability. It exits `1` on installation errors
and `0` when only warnings remain. `rteam doctor --json` is available for
scripts.

### Upgrade

For the npm package:

```bash
npm install -g rteam@latest
rteam --version
rteam doctor
```

For a Git or tarball install, uninstall the old package and install the new
artifact from the same source:

```bash
npm uninstall -g rteam
npm install -g git+https://github.com/RobinEatCorn/pi-rteam.git
rteam doctor
```

Upgrading the CLI does not rewrite existing `.rteam/` companies or employee
sessions. A source checkout only needs `git pull`, `npm install` when
dependencies change, `npm run compile`, and `npm link` if it was linked.

### Uninstall

```bash
npm uninstall -g rteam
```

This removes the CLI only. Existing `.rteam/` workspaces, employee profiles,
sessions, and `~/.pi/agent` credentials are left untouched. Remove a workspace's
`.rteam/` directory manually if you no longer need its history.

### Troubleshooting

Run `rteam doctor` first; it names the failing component:

| Symptom | Action |
|---|---|
| `Node.js ... older than the required >= 20` | Install Node.js 20 or newer. |
| `pi command` error / `pi` not found | Install pi >= 1.7.0, add it to `PATH`, or set `RTEAM_PI_BIN=/absolute/path/to/pi`. |
| `pi version` error | Upgrade pi to 1.7.0 or newer. |
| `dist CLI` error | Reinstall rteam, or in a source checkout run `npm run compile` and commit `dist/`. |
| `auth.json` / `models.json` warning | Configure pi credentials/models, or set `RTEAM_GLOBAL_AGENT_DIR`. |
| `Workspace` warning | Run `rteam init` in the workspace root. |
| `Lock directory` error | Make `.rteam/` writable by the user running rteam. |
| `rteam: command not found` | Ensure the npm global `bin` directory is on `PATH` (see `npm prefix -g`). |

If a Git URL install misbehaves, use the release tarball instead. Do not use
`pi install` for the rteam CLI; it does not install npm `bin` entries.

For a deterministic local check that does not call a model:

```bash
npm run acceptance
```

This compiles, runs the test suite, and executes a fake-pi end-to-end smoke test.
The detailed checklist is in [`docs/acceptance.md`](docs/acceptance.md).

---

## Quick start

```bash
mkdir my-team
cd my-team

rteam init
rteam recruit alice \
  --description "Neutral example employee" \
  --model deepseek/deepseek-flash

rteam list
rteam show alice

rteam delegate alice --task "Reply with exactly QUICKSTART-OK and nothing else."
rteam consult alice --question "In one sentence, what is this workspace?"
rteam compact alice
rteam history alice
rteam status alice
```

Open an interactive session:

```bash
rteam chat alice
```

`rteam init` creates `.rteam/` in the current workspace. rteam discovers an
existing company by walking up from the current directory. Run commands from the
workspace, not from inside `.rteam/`.

Every employee starts at generation 1. An ordinary delegate, consult, chat, or
model change does **not** create a generation. A real compaction does.

The generated employee role is intentionally neutral. Edit
`.rteam/employees/alice/AGENTS.md`, `settings.json`, `employee.json`, skills, and
permissions to define what that employee is for. See
[`examples/README.md`](examples/README.md).

---

## What rteam does and does not do

rteam provides:

- a company directory (`.rteam/`) under the workspace;
- one persistent pi profile per employee;
- a human CLI for administration and synchronous collaboration;
- an employee-side `rteam` tool with permission checks and path guards;
- a FIFO cross-process lock per employee;
- a short-lived RPC process per non-interactive operation;
- one session file per generation, with archived old generations;
- automatic safe-point generation transitions when compaction is enabled.

rteam does **not** provide:

- container or OS-level sandboxing;
- a preset organization chart or role hierarchy;
- an automatic planner that decides who should do what;
- multi-company switching or cross-workspace company sharing;
- credential isolation from employee processes;
- a resident RPC supervisor (each non-interactive call is a short-lived process).

---

## Directory layout

```text
.rteam/
  company.json
  employees/
    alice/
      AGENTS.md              # operator-written instructions
      settings.json          # pi settings, model, tools, compaction
      employee.json          # authoritative metadata and generation pointer
      auth.json -> ~/.pi/agent/auth.json
      models.json -> ~/.pi/agent/models.json
      skills/
      extensions/
        rteam-agent.ts       # generated thin rteam wrapper
                          # optional custom *.ts extensions
      sessions/
        gen-0001.jsonl
        gen-0002.jsonl
        handoff.json         # transient chat handoff
        compact-request.json # transient RPC compact_self request
  locks/
    alice/
      queue/
      held/
  runtime/
    chat/
      alice/
        v1-<hash8>/        # stable shadow agentDir for `rteam chat`
```

The employee directory is a normal pi `agentDir` profile. It can be opened
directly with:

```bash
pi --agent-dir .rteam/employees/alice --session .rteam/employees/alice/sessions/gen-0001.jsonl
```

rteam-managed commands add `-na`, the current generation, and the computed strict
tool allowlist. Directly opening the profile bypasses rteam locking and
generation management; use that only for inspection.

`employee.json` is authoritative. Do not copy an `employee.json` template over a
generated profile. `rteam show`, `rteam update`, and the core data layer keep its
generation pointer consistent.

`.rteam/runtime/chat/<employee>/v1-<hash8>/` is a generated, per-operator shadow
`agentDir` used only by `rteam chat` when the operator has display preferences to
inherit (see [Chat presentation inheritance](#chat-presentation-inheritance)). It
is not part of the employee profile: do not commit it, edit it, or copy it into
`employees/`. The path is stable because pi's resume hint points at it; delete it
only when you no longer need old resume commands (`rteam fire --purge` removes it).

---

## CLI reference

All commands accept `--json` where shown. Exit codes are `0` for success, `1` for
a runtime/task error, and `2` for command-line usage errors. `rteam chat` maps a
child signal to `128 + signal number`.

### Company and employee administration

```text
rteam init [--json]
rteam list [--all] [--json]
rteam show <name> [--json]
rteam history <name> [--json]
rteam recruit <name> [options]
rteam update <name> [options]
rteam rename <old> <new> [--lock-timeout <seconds>] [--json]
rteam clone <source> <new> [options]
rteam fire <name> [--purge --yes] [--json]
rteam doctor [--global-agent-dir <dir>] [--json]
```

`init` creates `.rteam/company.json` and `employees/` atomically. It refuses to
overwrite an initialized company. Empty `.rteam/` directories can be initialized.

`list` shows active employees by default; `--all` includes inactive employees.
`show` prints metadata, effective permissions and tools, configured
model/thinking, and credential/resource status. `history` inspects every
generation file and its compaction count.

`recruit` options:

```text
--description <text>
--model <provider/model>
--thinking <off|minimal|low|medium|high|xhigh|max>
--permission <name=true|false>     repeatable
--tool-allow <name>                repeatable
--tool-deny <name>                 repeatable
--tool-extension <name>            repeatable
--skill <dir>                      directory containing SKILL.md
--agents <file>                    replace the neutral AGENTS.md
--global-agent-dir <dir>           credential source (default: ~/.pi/agent)
--json
```

New employees are recruited with `settings.defaultTools` =
`read,bash,edit,write,codemode`; see [Codemode](#codemode) for the mode, how to
turn it off, and how to opt an older employee in.

`update` options:

```text
--description <text>
--model <provider/model>
--clear-model
--thinking <off|minimal|low|medium|high|xhigh|max>
--clear-thinking
--permission <name=true|false>     repeatable
--tool-allow <name>                replaces the allow list
--tool-deny <name>                 replaces the deny list
--tool-extension <name>            replaces the extension list
--setting <key=json>               deep-merges one settings key; repeatable
--agents <file>
--skill <dir>
--remove-skill <name>
--json
```

`update` never changes the generation pointer and never deletes sessions. It
prints a cache-invalidation note when a change can invalidate the system prompt,
tool prefix, or skill prompt. When `model`/`thinking` changed it also prints, on
stdout, `Model/thinking configuration changed; applies on the next chat/RPC
start (status keeps showing the session's actual value until then).`; see
[Model and thinking configuration](#model-and-thinking-configuration).

`fire` marks the employee inactive and preserves all sessions. Permanent deletion
requires both `--purge` and `--yes`:

```bash
rteam fire alice
rteam fire alice --purge --yes
```

`rename` is a **hard rename**: the old name is released (there is no alias or
redirect) and the new name is the only way to reach the employee.

```bash
rteam rename alice carol
rteam rename alice carol --json
```

- It only runs while the employee is **idle**. A running `delegate`/`chat`/`compact`
  or a queued waiter makes it fail immediately with `EMPLOYEE_BUSY`; it never
  queues behind a task and never interrupts one. Inactive employees can be
  renamed.
- It moves `.rteam/employees/<old>` to `.rteam/employees/<new>`, rewrites
  `employee.json.name`, regenerates `extensions/rteam-agent.ts`, and removes the
  old chat overlay (`.rteam/runtime/chat/<old>`).
- Sessions, generations, `AGENTS.md`, permissions, settings, and the active/fired
  state are preserved. Session files are **not** rewritten, so the
  `parentSession` paths inside archived generations keep pointing at the old
  directory (see [Known limitations](#known-limitations)).
- The old lock scope `.rteam/locks/<old>` stays behind as an empty tombstone.
  Moving or deleting it would strand processes that are already queued there, so
  rteam never touches it.
- A customised `extensions/rteam-agent.ts` aborts the rename
  (`EMPLOYEE_EXTENSION_CUSTOM`): the file embeds the employee name and directory,
  so it must be restored to the generated wrapper first.

The whole transaction is protected by the company mutation lock (`--lock-timeout`,
default 30 s) plus a non-blocking employee lock. If a write fails after the
directory was moved, rteam moves it back and restores the previous metadata; if
that rollback is impossible the command fails loudly with manual-repair
instructions instead of pretending to succeed.

`clone` creates a new employee from the **configuration** of an existing one:

```bash
rteam clone alice bob
rteam clone alice bob --with-extensions --json
```

```text
--description <text>      replace the copied description
--permission <name=true>  override a copied permission; repeatable
--tool-allow/--tool-deny/--tool-extension <name>   override the copied tool config
--setting <key=json>      deep-merge one settings key; repeatable
--agents <file>           replace the copied AGENTS.md
--with-extensions         copy source files from extensions/ (never the wrapper)
--global-agent-dir <dir>  credential source (default: ~/.pi/agent)
--lock-timeout <seconds>  maximum time to wait for the locks (default: 30)
--json
```

What a clone carries over:

| Copied | Regenerated or re-created | Never copied |
|---|---|---|
| `description`, `permissions` (including `manage`), `tools` | `employee.json` (new name, new timestamps, `active: true`) | `sessions/` and every generation — a clone starts at `gen-0001` |
| behaviour settings (`defaultTools`, `compaction`, `defaultModel`, `defaultProvider`, `defaultThinkingLevel`, custom keys) | `extensions/rteam-agent.ts` for the new identity | `auth.json`/`models.json` **bytes** (the clone links the configured global agent dir) |
| `AGENTS.md` (custom text verbatim; the neutral template is regenerated) | `sessions/gen-0001.jsonl` (new session id) | `trust.json`, `models-store.json`, `bin/`, plugin caches |
| `skills/**` (only directories with `SKILL.md`) | | unknown top-level entries |

- Host/runtime settings keys are filtered with a warning: `lastChangelogVersion`,
  `sessionDir`, `defaultProjectTrust`, `telemetry`, `packages`, `extensions`,
  `skills`, `prompts`, `themes`, `keybindings`. Override them with `--setting`
  when the clone really needs them.
- A custom `AGENTS.md` is copied verbatim, plus a warning when it still mentions
  the source name or the source directory. It is never rewritten automatically.
- Copied skills are checked for symlinks that resolve outside the skill
  directory; such a skill is skipped with a warning instead of importing an
  outside file. Non-generated `extensions/*` are opt-in (`--with-extensions`) and
  are also symlink-checked; the generated wrapper is always rewritten.
- A custom `extensions/rteam-agent.ts` aborts the clone
  (`EMPLOYEE_EXTENSION_CUSTOM`), because the wrapper embeds the source identity.
- The clone must be **idle** (company lock + non-blocking source lock): a running
  or queued employee fails immediately with `EMPLOYEE_BUSY`. Inactive employees
  can be cloned, and the clone is created active.
- Everything is written into a hidden staging directory inside
  `.rteam/employees/` and published with a single `rename`, so a failure leaves
  neither a partial employee nor a modified source. The source is only read;
  cloning never repairs or rewrites it.
- Copying `manage: true` produces a warning (the clone administers `.rteam/` like
  the source); pass `--permission manage=false` to drop it.

`doctor` checks Node.js, pi, the installed `dist/`, global auth/models, the
current workspace, and lock writability. It is read-only and can be run outside a
workspace. Errors return exit code 1; warnings do not.

### Collaboration

```text
rteam delegate <name...> --task <text> [options]
rteam consult <name...> --question <text> [options]
rteam compact <name> [options]
rteam chat <name> [options]
rteam status [name] [options]
```

`delegate` options:

```text
--task <text>                 required
--from <name>                 caller shown to the target (default: human)
--expected <text>             expected output / completion criteria
--timeout <seconds>           default 600
--lock-timeout <seconds>      wait limit for the employee lock
--max-generations <n>         automatic generation restart limit (default 8)
--json
```

`delegate`, `consult`, and `compact` also accept `--global-agent-dir <dir>` (where
the operator's `trust.json` lives) and `--no-trust-project` (force the isolated
`-na` launch). See [Project trust](#project-trust) for the rules and the security
implications.

Delegation is synchronous, and **different targets run in parallel with no
concurrency limit**: `rteam delegate a b c` starts three pi processes at once.
Results are printed in the order you named the targets, and a failure is reported
per target — it never cancels or hides the others (exit code is non-zero when at
least one target failed). Repeating a target is allowed; those calls queue on
that employee's FIFO lock, so the same employee still runs one task at a time.

The target gets a user message containing the caller, task, expected output, and a
request for a concise final report. The caller receives the final assistant text,
usage, generation, compaction count, restart count, and any RPC UI warnings.

Parallel delegation costs N pi processes and N model streams at the same time;
reduce the number of targets if the machine or the token budget cannot take it.
Delegation is also limited to **3 levels** (A → B → C) and cannot loop back to an
employee already in the chain: see [Delegation chains](#delegation-chains).

`consult` options:

```text
--question <text>             required
--from <name>
--generation <n>              1-based generation to read (default: current)
--concurrency <n>             parallel targets (default 4)
--timeout <seconds>
--json
```

Consultation copies a trimmed snapshot of the selected session to a temporary
file, runs a short-lived RPC process, and deletes the temporary directory. It
never writes the target's session and takes no target write lock. The question
asks for a one-shot answer without tool exploration. If the model chooses to use
a tool anyway, the snapshot still protects the target session.

`--generation` selects which generation the snapshot is taken from; the result
always reports the generation that was actually consulted (`generation` in
`--json`, and `--- <name> (generation N) ---` in human output).

- Omitting it keeps the previous behaviour: the target's **current** generation.
- The selector is a **1-based index only** — the same numbers `rteam history`
  prints. There is no `--session`, path, or `file:` form; only generations
  recorded in `employee.json` are readable.
- A generation that is not recorded, whose file is missing, or whose file is not
  a valid JSONL session is a **hard error**. rteam never silently falls back to
  the current generation.
- `--generation N` with several targets applies N to **each** target
  independently: targets that have generation N answer, the others fail
  (per-target isolation, exit code 1). It is not all-or-nothing.
- Only the **messages** of the old generation are consulted. The employee's
  current model, thinking level, tools, and system prompt still apply — an old
  generation does not restore its historical configuration, and pi does not load
  the `parentSession` chain.
- Ancestors are never merged automatically. Reading generation 1 gives exactly
  generation 1; reading generation 2 gives whatever that file contains
  (typically the compaction summary plus retained messages).
- Self-consult is allowed: `rteam consult <self> --generation 1` reads your own
  earlier generation without switching the current pointer.
- **Privacy/capability note:** `--generation` can read context that compaction
  removed, so the existing `consult` permission is the only boundary. Grant it
  accordingly. Batch-generation runs still require `--generation`; there is no
  "consult everything" mode.

`compact` options:

```text
--timeout <seconds>
--lock-timeout <seconds>
--json
```

It takes the employee write lock, runs RPC `compact`, closes the RPC process, and
uses the B2 constructor to create the next generation. A tiny session or an
already-compacted session is a pi no-op/error and does not create an empty
generation. In particular, `Nothing to compact (session too small)` can happen
when the recent-history setting is larger than the session; adjust
`compaction.keepRecentTokens` if you deliberately want manual compaction.

`chat` options:

```text
--max-restarts <n>            default 8
--global-agent-dir <dir>      operator profile: presentation, credentials, trust
                              (default: ~/.pi/agent)
--no-user-settings            disable operator presentation inheritance
--no-trust-project            never load the workspace .pi resources, even if trusted
--json                        print a summary after the TUI exits
```

`chat` requires interactive stdin/stdout and inherits the terminal. It takes the
employee lock for the whole TUI lifecycle, including all generation restarts. The
TUI writes `sessions/handoff.json` after a successful compaction; `rteam chat`
builds the next generation, removes the handoff, and restarts. Set
`RTEAM_ALLOW_NON_TTY=1` only for test harnesses; a normal non-TTY invocation
fails clearly.

By default `chat` inherits the operator's display/interaction settings through a
stable shadow `agentDir` (see [Chat presentation inheritance](#chat-presentation-inheritance)).
`--no-user-settings` restores the pre-Phase-3 behavior: chat runs directly on the
employee profile, with no overlay.

`status` options:

```text
--all
--json
```

`status` is read-only: it does not take the employee write lock and it never
applies the employee model/thinking configuration. It combines the lock owner
with short-lived RPC `get_state` / `get_session_stats` calls and reports busy
state, current generation, the **actual** session model and thinking level, a
`CONFIG` marker when the configured values differ from those actual values,
context usage, tokens, cost, and recent errors. `--json` additionally reports the
configured values (`configuredModel`, `configuredThinking`). A failure for one
employee does not prevent other statuses from being reported. See
[Model and thinking configuration](#model-and-thinking-configuration) for the
actual-vs-configured distinction.

---

## Permissions

Permissions are per employee and live in `employee.json`. They are independent
of any role name.

| Permission | Default | Allows |
|---|---|---|
| `delegate` | on | Hand work to another employee |
| `consult` | on | Ask a snapshot consultation |
| `compactSelf` | on | Request compaction of the caller |
| `compactOthers` | off | Compact another employee |
| `manage` | off | `recruit` / `update` / `fire` through the employee tool, and direct `write`/`edit` access inside `.rteam/` |

The human CLI has full administrative authority. Dangerous CLI operations such as
`fire --purge` require explicit confirmation flags.

```bash
rteam recruit alice --permission compact-others=true
rteam update alice --permission manage=true
rteam update alice --permission manage=false
```

The employee-side `compact` action always resolves `target: "self"` through
`compactSelf`; setting `compactOthers=true` cannot bypass the self permission.
Delegating to oneself is rejected to avoid re-entering the same employee lock.

### Writing inside the company directory requires `manage`

Every employee session runs with a tool-call guard that protects the rteam
company directory (`.rteam/`):

| Tool | Without `manage` | With `manage` |
|---|---|---|
| `write`, `edit` | blocked anywhere inside the company directory, including new files and new directories | allowed anywhere inside the company directory |
| `bash` | best-effort heuristic: obvious writes that mention the company directory are blocked | heuristic skipped |
| `read`, `grep`, `find`, `ls`, and anything outside the company directory | unaffected | unaffected |

The block message is unchanged from earlier releases:
`BLOCKED: <tool> may not write inside .rteam (<path>)`. Nested codemode tool calls
run through the same pi tool pipeline, so the guard applies there too.

The permission is read from `employee.json` of the calling employee on **every**
tool call, so it can be changed without restarting a session:

```bash
rteam update alice --permission manage=true    # alice may repair company files
rteam update alice --permission manage=false   # back to the default
```

What the guard is and is not:

- It is a **cooperative guard, not a sandbox.** The employee process runs as your
  user, so `bash` can still reach the company directory through a script, base64,
  `python -c`, a symlink or a child process. The heuristic only catches obvious
  direct writes and deliberately under-blocks rather than misfire on reads.
- Identity is never taken from the environment or from tool arguments: the
  employee name and workspace root are baked into the generated
  `extensions/rteam-agent.ts` wrapper, and the permission is looked up from that
  employee's own `employee.json`.
- A path is classified by its **real** target: `..` back out of the company
  directory and a symlink pointing outside it are outside (the guard never
  restricted those paths for anyone), while a symlink pointing *into* it is still
  protected for employees without `manage`.
- If `employee.json` is missing, unreadable or has an invalid `permissions`
  block, the guard falls back to the defaults, where `manage` is **off** - it
  fails closed.
- `manage` also covers the company directory only. Writing elsewhere in the
  workspace was never restricted by this guard.


---

## Tool allowlists

The effective tool list is computed from two sources:

1. `settings.json` `defaultTools`, using pi's selection semantics:
   - absent: pi's default `read,bash,edit,write`;
   - `rteam recruit` writes `read,bash,edit,write,codemode` (see
     [Codemode](#codemode));
   - plain names: replace the base set;
   - `+name` / `-name`: add or remove from the base set;
   - mixed plain and modifiers: plain names are the base, then modifiers apply.
2. `employee.json` `tools`:
   - `extensions`: add tools registered by this profile's extensions;
   - `allow`: add plain names or `+name`; remove with `-name`;
   - `deny`: remove names; deny wins over allow/extensions.

The final list is passed verbatim as pi's strict `--tools` allowlist. `rteam` is
always forced into the list with a diagnostic. This is stricter than relying on
`settings.defaultTools` alone, because pi can auto-activate extension tools that
are not in `defaultTools`.

```bash
# Use only read/edit/write, no shell, and keep the collaboration tool.
rteam update alice \
  --tool-deny bash \
  --tool-extension rteam

# Add a tool registered by a custom extension in this employee profile.
rteam update alice \
  --tool-extension rteam \
  --tool-extension my_extension_tool

# Inspect the computed result and diagnostics.
rteam show alice
rteam show alice --json
```

`--tool-allow`, `--tool-deny`, and `--tool-extension` replace their respective
list; repeat the flag to provide every entry. Unknown tools are kept but warned
about. A declared extension tool is treated as known even before the extension
loads.

Recommended starting point for a read-only employee:

```bash
rteam recruit reviewer --model deepseek/deepseek-flash
rteam update reviewer --tool-deny bash --tool-deny edit --tool-deny write
```

### Codemode

New employees are recruited with `codemode` enabled:

```json
{ "defaultTools": ["read", "bash", "edit", "write", "codemode"] }
```

`codemode` is a **pi built-in extension tool**, not an rteam extension, so it is
*not* added to `employee.json.tools.extensions` (that list stays
`["rteam"]`) and it needs no rteam-specific launch flag: the plain name in
`defaultTools` activates pi's built-in extension, and the final `--tools`
allowlist simply contains `codemode` alongside the others.

- **Mode.** rteam never writes `codemode.mode`, so pi's default `on` applies:
  `read`/`bash`/`edit`/`write` stay directly declared and codemode is additionally
  available. rteam does not force `only`.
- **Turn it off:** `rteam update <name> --tool-deny codemode`. This only changes
  `employee.json.tools.deny`; `settings.defaultTools` still lists codemode, so
  the human `show` output lists the effective (denied) allowlist while
  `show --json` also includes the settings. Because denying a tool that the
  settings enable is a conflict, rteam prints a `tool-conflict` warning ("deny
  wins") — the same warning `--tool-deny bash` produces.
- **Existing employees are not backfilled.** Employees recruited before this
  change keep their 4-tool `defaultTools`. Opt in with
  `rteam update <name> --tool-allow codemode` (adds to `tools.allow`, leaves
  `settings.json` alone), or set `defaultTools` explicitly.
- **Explicit settings win.** Passing `rteam update <name> --setting
  defaultTools=[...]` (or a programmatic `recruitEmployee({ settings })`)
  replaces the default; rteam never silently injects `codemode`.
- **Capability note.** A codemode script can call every active tool, including
  the `rteam` collaboration tool. Task instructions such as "do not call rteam
  tools" remain prompt-level, not enforced by codemode; the permission system and
  the tool allowlist are the real boundary.

The exact tools available also depend on the employee's installed extensions.
Custom extensions are not a security boundary; review them before installing.

---

## Model and thinking configuration

An employee's explicit `settings.defaultProvider` / `settings.defaultModel` /
`settings.defaultThinkingLevel` is the **authoritative** behaviour configuration.
`rteam recruit --model/--thinking` and `rteam update --model/--thinking` write it,
`rteam update --clear-model/--clear-thinking` remove it.

```bash
rteam recruit reviewer --model deepseek/deepseek-flash --thinking high
rteam update reviewer --thinking medium      # next start uses medium
rteam update reviewer --clear-thinking       # remove the override
```

Valid thinking levels (pi 1.7.0): `off`, `minimal`, `low`, `medium`, `high`,
`xhigh`, `max`. rteam validates them itself and rejects invalid values with
`INVALID_INPUT`; it does not rely on pi's silent warning-and-ignore. The agent
`rteam` tool accepts the same values via `update`/`recruit` `thinking` and
`update` `clearThinking`.

### How it is applied

rteam never passes `--model` or `--thinking` to pi. Instead the generated
`extensions/rteam-agent.ts` does it, in `session_start`, for **every** launch that
can run a turn: `chat`, `delegate`, `consult`, and `compact`.

- The extension reads the employee `settings.json`, resolves the model with
  pi's model registry, and calls `pi.setModel()` / `pi.setThinkingLevel()`.
  When a value differs, these calls append `model_change` /
  `thinking_level_change` to the session, so an **existing session with history
  switches to the configured values** too, and `resume`/`status` afterwards see
  the new values.
- Values are compared first: when the session already matches the configuration
  nothing is written. An unchanged configuration therefore does not grow the
  session on every start.
- `pi.setThinkingLevel()` is clamped by pi to what the current model supports
  (e.g. `xhigh` on a model that only maps `low/medium/high` becomes `max`).
- If the configured model is not in the model catalogue, or no credentials are
  configured for it, rteam prints a warning and **keeps the current session
  model**. It never invents a custom/fallback model, and it does not apply the
  thinking level against the wrong model. A thinking-only configuration applies
  on its own.
- `settings.modelThinkingLevels` keeps working. An explicit
  `defaultThinkingLevel` wins over per-model levels; when it is unset, pi's
  per-model behaviour is untouched.

### Existing sessions and in-chat changes

Because the extension runs on every start, model/thinking changes apply to
sessions that already have history — this is the point of the feature, and it is
why the session gains one `model_change` (+ `thinking_level_change`) entry the
first time a new configuration is used.

`/model` and `/thinking` inside a chat TUI still work, but they are per-process:
they affect the current session only, and the next `rteam chat` re-applies the
employee configuration. Chat-side changes are not written back to the employee
`settings.json` or to the operator's global configuration.

`--no-user-settings` is unrelated to this: it only disables the Phase 3
display-inheritance overlay. Model/thinking behaviour is always the employee's.

### `status` vs `show`

- `status` shows the **actual** session values (`model`, `thinking`) and is
  read-only. It also reports two different cost numbers (see
  [Cost accounting](#cost-accounting)): `COST` (all generations, deduplicated)
  and, in `--json`, `cost` (pi's current session). It runs pi with `RTEAM_APPLY_BEHAVIOR=0`, an internal switch that
  makes the extension skip applying anything, so status itself never adds
  `model_change`/`thinking_level_change` entries and never passes behaviour
  flags. pi may still backfill a missing `thinking_level_change` for an old
  session (pre-existing pi behaviour, unrelated to rteam). `status --json` also
  reports the configured values (`configuredModel`, `configuredThinking`,
  omitted when unset).
- `show` shows the **configured** values (`Configured model`,
  `Configured thinking`; `configured` in `--json`).

After `rteam update --model X`, `show` reports `X` immediately while `status`
keeps reporting the previous session value until the next chat/RPC start applies
it. That lag is intentional: `status` must not mutate the session.

To make that visible at a glance, the `status` table has a **`CONFIG`** column
between `THINKING` and `CONTEXT`:

```text
NAME   ACTIVE BUSY GEN MODEL           THINKING CONFIG                        CONTEXT ACTIVITY
alice  yes    no   1   deepseek/...    high     model=deepseek/v4-pro, thinking=low  12%  ...
bob    yes    no   1   deepseek/...    high     -                                     12%  ...
```

`CONFIG` lists the configured values that differ from the session's actual
values, or `-` when they match. It is deliberately **not** a "pending" flag:
a difference can also mean the model cannot represent the configured thinking
level (pi clamps it, e.g. configured `high` → actual `max`), or that someone
changed the model inside a chat. Treat it as "configured ≠ actual", not as
"the change has not been applied".

### Context usage (`CONTEXT`)

`CONTEXT` is the share of the active model's context window that the current
session occupies, exactly as pi reports it (`getContextUsage()`). The column is
honest about what is unknown:

| pi reports | `CONTEXT` | `--json` |
| --- | --- | --- |
| `{tokens: N, contextWindow: W, percent: P}` | `P%` | `contextUsage` with `percent: P` |
| a real zero (`percent: 0`) | `0%` | `percent: 0` |
| `{tokens: null, percent: null}` — after a compaction, before the next assistant turn | `-` | `percent: null` |
| no `contextUsage` at all — the model has no usable `contextWindow` | `-` | field omitted (or `{contextWindow: W}` when only `get_state` knows the window) |

- `null` is **not** `0%`. rteam never converts an unknown context into a
  percentage, and never shows `null%`.
- When pi omits `contextUsage` because the active model does not declare a
  `contextWindow`, rteam adds a non-fatal warning
  (`model-context-window-missing`) that names the model and the fix. `status`
  still exits 0 and every other column keeps working; `--json` carries it in
  `contextWarnings`.
- Plugin providers registered through `pi.registerProvider(...)` must declare
  `contextWindow` (and `maxTokens`) on each model. Unlike `models.json`, pi does
  not apply a default there, so the window stays unknown until the plugin
  declares it. rteam never fills that gap itself: it does **not** substitute pi's
  `models.json` default (128000), does **not** take a window from another model,
  and does **not** derive a percentage from `tokens.total` (that is cumulative
  billed usage for the session, not the current context size). Without a
  declared window the cell stays `-`; a real percentage requires the plugin to
  provide the model's real window.
- If `get_session_stats` omits `contextUsage` but `get_state` still reports a
  positive `contextWindow` (routed/virtual models), rteam keeps the window as
  metadata — `contextUsage: {contextWindow: W}` — and still shows `-`, because
  the token estimate is what is missing.

### Clearing overrides

`--clear-model` / `--clear-thinking` delete the employee override. The extension
then stops applying that field, but **existing sessions are not rewritten** — they
keep the values recorded in them, and a new session starts from pi's defaults.
`--setting defaultThinkingLevel=<level>` is also validated; `--setting
defaultThinkingLevel=null` keeps the key with an explicit `null` (pi treats it as
unset), which differs from `--clear-thinking`, which deletes the key.

### Custom `rteam-agent.ts`

If an employee ships its own `extensions/rteam-agent.ts`, rteam leaves it
untouched (`skippedCustom`) and warns. Behaviour application then depends on that
custom extension: rteam's configured model/thinking is **not** applied
automatically. Restore the generated extension (`rteam update <name>` rewrites it
when the file is not custom, or delete the custom file) or clear the overrides.

---

## Cost accounting

`status` and `show` report a **total cost for the employee** across every
generation. It answers the same question as pi's own session cost, but for the
whole history instead of one session file:

- Sources, mirroring pi's `getSessionStats()`: assistant messages, tool results
  that carry usage, `compaction`/`branch_summary` entries, and `usage` entries
  such as cache warming. `usage.cost.total` is preferred; a bare numeric
  `usage.cost` from older sessions is accepted.
- Entries are deduplicated by session entry id. Each new generation copies the
  retained entries verbatim (same ids), so summing files without deduplication
  over-counted by 20–27% on real employees.
- Only the employee's own generations are scanned. Delegated work is billed to
  the employee that ran it, not to the caller.
- The scan is local and cheap (a few milliseconds for a 1 MB generation; the
  whole company is well under a second) and never mutates a session.

Two fields, two meanings:

| Field | Where | Meaning |
| --- | --- | --- |
| `cost` | `status --json` | pi's cost for the **current** session file |
| `totalCost` | `status --json`, `show --json` | deduplicated cost of **all** generations |
| `COST` | `status` table | `totalCost`, formatted `$0.0000` |
| `Total cost` | `show` | `totalCost` |

Missing generations, malformed lines, entries without an `id` (counted once
each), and usage without a numeric cost are reported as warnings — they never
make `status` fail, and `COST` stays visible. Costs are catalog/provider
estimates: they are not a bill.

## Isolation and context

Every rteam-managed pi launch uses:

```text
pi --mode rpc \
  <-a | -na> \
  --agent-dir <employeeDir> \
  --session <current-generation-file> \
  --tools <computed-allowlist>     # non-trusted runs only
  --exclude-tools <deny list>      # trusted runs only
```

The TUI uses the same arguments without `--mode rpc`. The process cwd is the
workspace root. See [Project trust](#project-trust) for when `-a` versus `-na`
is used and why trusted runs switch from `--tools` to `--exclude-tools`.

There is one Phase 3 exception: when the operator has display preferences to
inherit, `rteam chat` replaces `--agent-dir <employeeDir>` with a stable shadow
`agentDir` (`.rteam/runtime/chat/<employee>/v1-<hash8>/`). RPC commands
(`delegate`, `consult`, `compact`, `status`) always keep
`--agent-dir <employeeDir>`.

- `-na` / `--no-approve` prevents workspace `.pi` extensions, settings, and
  skills from being trusted or loaded. It is used for every RPC run unless the
  operator trusted the workspace, for `rteam status` always, and for `rteam chat
  --no-trust-project`.
- The employee's own `extensions/`, `skills/`, `settings.json`, and `AGENTS.md`
  load from its `agentDir` (directly for RPC, through links for chat).
- The workspace root `AGENTS.md` **is still loaded** as project context. This is
  intentional in v1. `.pi/AGENTS.md` is not a project context file; the root
  `AGENTS.md` is.
- rteam does not use `--no-context-files` or rewrite the system prompt. Avoiding
  those preserves pi's normal prompt/cache behavior, at the cost of exposing
  workspace-level instructions to employees.
- `auth.json` and `models.json` are symlinked to the global pi agent directory by
  default. Use `--global-agent-dir` to change the source. If symlinks are not
  available, the scaffold may copy the file and prints a plaintext-credential
  warning.
- The employee's generated `extensions/rteam-agent.ts` is a thin wrapper carrying
  static identity constants. The model cannot supply its own caller identity.

### Project trust

The **operator's global trust store is authoritative**, and every employee
inherits it. rteam reads `<global-agent-dir>/trust.json` (the same file pi writes
when you answer `/trust`) and matches the workspace path or one of its ancestors,
exactly like pi's own lookup. `--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` >
`~/.pi/agent`.

| Operator trust for this workspace | `rteam chat` | RPC (`delegate`/`consult`/`compact`) | `rteam status` |
|---|---|---|---|
| trusted (`true`) | `-a` — project `.pi` settings/packages/extensions load | `-a` | `-na` (always isolated) |
| untrusted (`false`) | no trust flag, so pi shows its native `/trust` prompt | `-na` | `-na` |
| no entry / broken store | no trust flag (same as untrusted) | `-na` | `-na` |
| `--no-trust-project` | `-na` | `-na` | `-na` |

`rteam chat --no-user-settings` (and any overlay fallback) has no overlay
`trust.json` bridge, so it cannot persist a new `/trust` answer into the employee
profile. Trusted projects still pass `-a`; untrusted/unknown runs pass `-na`.

**`/trust` bridges to the operator's store.** Each chat overlay gets
`trust.json` as a symlink to `<global-agent-dir>/trust.json`. pi's `/trust` writes
that file with a plain write (it does not rename), so the link survives and the
decision lands in the operator's store — the next chat and every other employee
inherit it. A `trust.json` inside an employee profile is ignored (the global store
wins) and a legacy overlay-local file is replaced with a warning.

Two consequences worth knowing:

- **Trust means arbitrary project code.** With `-a`, pi loads the workspace
  `.pi/settings.json` `packages`, `extensions`, `skills`, `prompts`, `themes`, and
  system-prompt files inside the employee's pi process. A project extension is
  ordinary TypeScript that can read credentials, sessions, and the filesystem and
  can run commands. Only trust workspaces you would run with `pi` directly;
  `--no-trust-project` is the per-invocation escape hatch.
- **`rteam status` never trusts the project**, even when you do: a read-only
  status check must not execute project extension code.

Trust inheritance requires the overlay, so `rteam chat --no-user-settings` (and
the fallback when the overlay cannot be built) keeps the isolated `-na` launch —
the employee profile is never written with trust state.

#### Trusted runs use dynamic tools

When a run is trusted, rteam does **not** pass `--tools`. A static allowlist is a
registry-level filter in pi: tools that a project extension registers at runtime
(an arbitrary plugin's `web_search`, `deploy`, ...) would be invisible and could
never be activated. Instead:

- `employee.tools.deny` is forwarded as `--exclude-tools`, which accepts exact
  names **and** `*` globs (`probe_*`, `web_*`). Deny is the only tool boundary in
  trusted mode.
- `employee.tools.allow` cannot act as a whitelist there. rteam prints a
  `trusted-allow-ignored` warning and uses deny-only semantics; use
  `--tool-deny <name-or-glob>` instead.
- The `rteam` tool is mandatory: deny entries that would remove it (including
  `*`) are dropped with a `tool-rteam-protected` warning.
- The employee's `settings.defaultTools` still applies, so a new employee keeps
  `read,bash,edit,write,codemode` while project tools are added on top.

Non-trusted runs are unchanged: the strict `--tools` allowlist is the whole tool
set, and unknown project tools are unreachable.

#### fd / ripgrep cache

pi downloads `fd` and `ripgrep` into `<agentDir>/bin`. Chat overlays are rebuilt on
every launch, so rteam preserves `<overlay>/bin` instead of deleting it: the first
chat in an overlay downloads the binaries, later chats reuse them. If an employee
profile ships its own `bin/`, the overlay links to it (and the link is dropped when
the employee directory disappears). `fire --purge` removes the overlay, so the next
recruited employee downloads once again; delete `<overlay>/bin` to force a refresh.

### Chat presentation inheritance

`rteam chat` lets each operator keep their own pi display setup without touching
the employee profile. RPC keeps using the employee profile, so delegated work
stays reproducible.

**Source precedence** (`--global-agent-dir` flag > `RTEAM_GLOBAL_AGENT_DIR` >
`~/.pi/agent`). rteam never uses `PI_CODING_AGENT_DIR` as the operator source:
when rteam runs inside pi, that variable points at the employee profile. Passing
another employee profile as the source is rejected.

Inherited (display/interaction only):

```text
theme, tuiMode, fullscreenExitOutput, fullscreenScrollbar, fullscreenCopyOnSelect,
fullscreenWheelScrollLines, quietStartup, collapseChangelog, editorPaddingX,
outputPad, autocompleteMaxVisible, showHardwareCursor, externalEditor,
doubleEscapeAction, treeFilterMode, steeringMode, followUpMode, hideThinkingBlock,
enableSkillCommands, sessionShareDestination, terminal, images, markdown,
warnings, notices
```

plus `<global-agent-dir>/keybindings.json`, `<global-agent-dir>/themes/*.json`,
and `settings.themes` (paths resolved against the global directory).

Not inherited (stays the employee's): model/provider/thinking, tools/codemode,
compaction/branchSummary/retry/transport/http\*, shell/npm/selfUpdate, `sessionDir`,
`defaultProjectTrust`, packages/extensions/skills/prompts, telemetry. Global
extensions, packages, skills, prompts, MCP servers, and `AGENTS.md` are **not**
loaded into an employee.

Merge order (low to high): pi defaults, operator display values, employee
`settings.json`. An employee value for a display key wins over the operator's.

Overlay contents:

- every employee top-level entry is linked in (symlink; Windows directories use
  junctions; files fall back to hardlink, then copy with a plaintext warning);
  directories are never copied, so `sessions/` stays the employee's;
- `settings.json` and `keybindings.json` are generated (operator display values +
  employee settings/keybindings);
- `themes/` is a **real directory** with one link/generated file per theme. An
  employee theme with the same file name overrides the operator's. Never symlink
  the whole directory: generated themes would land in the employee profile.

`chat` uses the overlay only when there is something to inherit. Otherwise, and
with `--no-user-settings`, it runs directly on the employee profile (pre-Phase-3
behavior). If the overlay cannot be built, chat falls back to the employee
profile and passes best-effort `--tui-mode`, `--use-theme`, and `--theme <global>/themes`,
with a `rteam: warning:` on stderr.

**Resume.** pi prints a command like:

```text
pi --agent-dir .rteam/runtime/chat/alice/v1-<hash8> \
   --session-dir .rteam/runtime/chat/alice/v1-<hash8>/sessions \
   --session <id>
```

Keep the overlay while you may want that command: deleting it makes resume fail
with `No session found matching ...`. Normal chat exit, generation restarts, and
ordinary `rteam fire` keep it; `rteam fire --purge` removes it. The printed
command contains only `--agent-dir`, `--session-dir`, and `--session` — not the
rteam `--tools` allowlist or `RTEAM_*` variables — so it restores the session,
not rteam's session policy.

**Changes made inside chat are not persisted.** Display keys and behavior keys
(`model`, `thinking`) are written to the overlay, and model/thinking also go to
the session. The next `rteam chat` regenerates the overlay from the operator and
employee settings. Nothing is written back to the global profile or the employee
profile. `--no-user-settings` is the exception: TUI settings then write the
employee `settings.json`, as before Phase 3.

`PI_CODING_AGENT_DIR` is exported to the TUI, so subprocesses and a nested `pi`
launched from chat see the overlay too. To get the employee profile instead, run
`rteam delegate`/`consult` (they reset it) or `--no-user-settings`.

Known difference: when an employee has skills, the system prompt's skill
`<location>` points at the overlay path rather than the employee path. This only
changes the chat prompt prefix (and prompt-cache identity) versus RPC; skill
contents are the same files. It does not change behavior.

Windows: directory junctions and file hardlink/copy fallbacks are implemented but
were not verified on a real Windows machine in this phase.

---

## Execution, locking, and cancellation

`delegate`, `compact`, and `chat` take a per-employee cross-process FIFO lock
(`.rteam/locks/<employee>/`). The queue is ticket-based; a stale owner is
recovered only when its process is gone. Live processes are never preempted.
`consult`, `status`, `list`, `show`, and `history` take no lock at all.

There are two lock scopes:

| Scope | Directory | Taken by | Held for |
| --- | --- | --- | --- |
| employee | `.rteam/locks/<employee>/` | `delegate`, `compact`, `chat`, `update`, `fire` | the whole run |
| company mutation | `.rteam/locks/.company/` | `recruit`, `update`, `fire` | the whole call |

`recruit`/`update`/`fire` are **management** operations and stay globally
serialized: they take the company mutation lock, and `update`/`fire` also take the
employee lock in the fixed order **company -> employee**. Different employees still
run delegated tasks in parallel, because `delegate` never takes the company lock.

Management operations wait at most **30 s** for their locks by default
(`--lock-timeout <seconds>`, or the tool's `lockTimeoutSeconds`) and then fail
with `LOCK_TIMEOUT` instead of queueing forever behind a long task. For
`fire --purge` the timeout fires before anything is deleted.

`fire --purge` order: company lock -> employee lock -> mark the employee inactive ->
release the employee lock -> delete the directory -> release the company lock. A
delegate that was queued behind the run reloads the employee after it gets the
lock, so it either sees `EMPLOYEE_INACTIVE` or (after the purge) `EMPLOYEE_NOT_FOUND`;
it never hangs and never loses an in-flight transcript. Employee lock directories
survive a purge.

Non-interactive work is always `pi --mode rpc`; rteam does not use JSON/print mode
for delegation. The RPC runner:

- frames JSONL by LF only, with id-associated responses and event collection;
- auto-cancels extension dialogs (`select`/`confirm`/`input`/`editor`) so a task
  cannot wait forever for a human;
- uses RPC `abort` for cancellation and graceful process shutdown;
- closes stdin first, then escalates to SIGTERM/SIGKILL if required (never uses
  SIGINT for timeout cancellation);
- extracts final assistant text and usage from events, not from exit codes;
- treats provider `error`, `length`, aborted runs, and missing final text as task
  failures.

RPC UI warnings are returned in JSON results and printed by the CLI. The employee
can still see a warning that a dialog was denied.

Consultation snapshots are append-only session reads. The reader trims a torn
trailing JSONL line before copying. Normal and failure paths remove the temporary
directory; a hard SIGKILL can leave one behind.

### Live delegate progress (TUI only)

While `delegate` runs, the **interactive TUI** shows a panel above the editor with
a rich per-target summary, the child's context size, what it is doing right now,
and a footer overview:

```text
rteam delegate · 1 target · 02:14
  bob · running · gen 1 · 02:14 · ctx 12.3k/200k 6.2% · step 7 · tools 6
  > read src/parser.ts (00:42)
  "I traced the failure to the re-entrancy guard in parseExpression(): the operator loop resets this.pos before the nested group consumes the closing paren twice. Fix: snapshot pos, restore it on failure. Regression test added and the suite is green."
rteam: 1 delegate · 02:14 · bob running
```

```text
rteam delegate · 3 targets · 02:14
  bob · running · gen 1 · 02:14 · ctx 12.3k/200k 6.2% · step 7 · tools 6
  > read src/parser.ts (00:42)
  latest: "…operator loop resets this.pos before the nested group consumes the paren twice."
  carol · running · gen 1 · 00:11 · ctx 4.3k/200k 2.2% · step 2 · tools 1
  latest: > edit src/tokenizer.ts (00:08)
  dave · queued · gen 1 · 00:00 · ctx ?/200k
  latest: waiting for the employee lock
rteam: 3 delegates · 02:14 · bob running, carol running, dave queued
```

```text
rteam delegate · 5 targets · 02:14
  bob    running · 02:14 · s7 t6 · ctx 12.3k/200k 6.2% · > read src/parser.ts (00:42)
  carol  running · 00:11 · s2 t1 · ctx 4.3k/200k 2.2% · > edit src/tokenizer.ts (00:08)
  dave   running · 00:04 · s1 t0 · ctx 51.2k/200k 26% · > bash (00:03)
  erin   queued · 00:00 · ctx ?/200k · waiting for the employee lock
  frank  queued · 00:00 · ctx ? · launching pi
rteam: 5 delegates · 02:14 · bob running, carol running, dave running, +2 more
```

What each part means:

| Column | Meaning |
|---|---|
| `running` / `queued` / `thinking` / `compacting` / `restarting` / `settling` / `done` / `failed [CODE]` / `aborted` | current phase of that target |
| `gen N` | employee generation (bumped by compaction/handoff restarts) |
| `02:14` | elapsed time for this target (`MM:SS`, or `H:MM:SS`); frozen once it settles |
| `ctx 12.3k/200k 6.2%` | the **child's** context size, out of its model's window |
| `ctx 12.3k` | context size known, window unknown (plugin provider without `contextWindow`) |
| `ctx ~12.3k` | `~` marks an **estimate** derived from the last assistant message's usage |
| `ctx ?` / `ctx ?/200k` | tokens (and/or window) not known yet — never a made-up number |
| `step N` | assistant messages started so far (one per assistant turn segment) |
| `tools N` | `tool_execution_start` events so far (`s7 t6` in the compact row) |
| `idle 00:02` | time since the last child event, shown when a target has been quiet ≥1s |
| `> read src/parser.ts (00:42)` | the tool running right now plus how long it has been running |
| `· bash ok (00:12)` | the last finished tool (when nothing is running) |
| `latest: "…"` | short excerpt of the newest assistant text (≤80 chars, tail kept) |
| `latest: > read src/parser.ts (00:42)` | no text yet: the excerpt falls back to the tool |
| `"…"` (own row, 1 target only) | the **complete** latest assistant text |

Where the context numbers come from (and why they can lag):

- rteam polls the child over RPC with `get_session_stats()` — once when the run
  starts, after every completed turn, and once more before the target settles.
  That is pi's own projection, so the number matches what `rteam status` shows for
  the same session.
- If pi cannot answer (a plugin provider that omits `contextWindow`, or the
  command fails), rteam falls back to `get_state().model.contextWindow` for the
  window and to the last assistant message's usage for the tokens
  (`totalTokens`, or `input + output + cacheRead + cacheWrite` — the same formula
  pi uses). That number is marked with `~` because it omits pi's estimate of the
  messages after the last assistant turn.
- rteam **never** invents a window (no 128000 default) and never borrows one from
  another model. A model without a window shows `ctx 12.3k` or `ctx ?`.
- Tokens only change when a turn completes, so expect the value to step per turn.
  After a compaction the number is briefly unknown (`ctx ?/200k`) until the next
  assistant message; the last known value is never shown as if it were current.

Layout and limits:

- **1 target**: summary + tool + the **complete** latest assistant text. The text is
  not cut by rteam — only flattened to one line, stripped of ANSI/control
  characters and best-effort redacted. pi word-wraps that row to the terminal
  width, so a long message occupies several screen lines.
- **2–3 targets**: three rows each — summary (with `ctx`), the running tool with its
  duration, and a `latest:` excerpt. When the tool *is* the newest content, the
  tool and the excerpt share one row so nothing is repeated.
- **4–5 targets**: one compact row each, always containing the context, what the
  target is doing and the `latest:` excerpt; `gen`/`s t`/`idle` are dropped first
  when the row gets tight.
- **More than 5**: the first five rows plus `+N more`.
- The widget never exceeds **10 array entries** (pi's `MAX_WIDGET_LINES`); rteam
  trims rather than letting pi drop rows.
- The only bound on the single-target text is an internal 16 KiB assistant buffer.

Behavior:

- **Display-only.** Progress never enters the parent conversation, the tool result,
  `details`, or the model context. It is not persisted and cannot be replayed.
- **TUI only.** `rteam` keys off `ctx.mode === "tui"`, not `hasUI` (which is also
  true under RPC). RPC, `--json`, `--print` and the `rteam delegate` CLI produce
  **no** progress UI and no `extension_ui_request`.
- **Live without events.** A 1 s ticker repaints elapsed / tool duration / idle so
  the panel never looks frozen (a long `bash` run emits nothing for minutes). The
  ticker stops once every target has settled and is cancelled on cleanup.
- **Cheap context polling.** `get_session_stats` is safe while a child runs: pi
  starts the prompt without blocking its RPC loop, and the handler is a
  synchronous projection over the session (no agent lock, no model call). Polls
  are coalesced, so a burst of turns cannot queue them up.
- **Only safe content.** Rows are stripped of ANSI/control characters, collapsed to
  one line and scanned for common token shapes. `bash` command lines, tool
  arguments, tool results, stderr and reasoning are never shown; `read`/`edit` show
  at most the last two path segments.
- **Throttled.** Token-level text updates are coalesced to ~150 ms; phase changes
  (tool start/end, queued -> running, done/failed/aborted, compaction, restart)
  repaint immediately, and identical content is not repainted.
- **Always cleaned up.** The panel is cleared in a `finally`, so success, partial
  failure, abort, timeout and compaction all leave nothing behind. The widget key
  includes the tool call id, so concurrent `rteam` calls (codemode, two targets)
  never overwrite each other, and a TUI error silently disables progress instead of
  breaking the delegation.
- The final answer is still only in the tool result; the panel is not a completion
  notification and is gone by the time you read it.

---

## Compaction, generations, and cache behavior

Automatic compaction is **off by default** in newly generated employees. Enable
it per employee when long sessions should transition automatically:

```bash
rteam update alice --setting compaction.enabled=true
rteam update alice --setting compaction.reserveTokens=100000
rteam update alice --setting compaction.keepRecentTokens=20000
```

When pi performs a successful compaction, rteam creates a new generation:

- **RPC supervisor**: a mid-run `compaction_end` is treated as a safe point.
  rteam aborts the current run, builds the next generation, and restarts with a
  continuation prompt. A post-run compaction captures the already completed final
  answer, aborts at the safe point, creates the generation, and returns that
  answer once without continuing.
- **TUI**: any successful `session_compact` (manual threshold or overflow) writes
  `sessions/handoff.json` with the compaction id and, for mid-task compactions, a
  `continueWith` prompt. The extension aborts at the safe point; `rteam chat`
  builds the generation and restarts the TUI.
- Every observed compaction event creates one generation file. Old files remain
  archived. Multiple compactions can therefore cause multiple restarts; the
  default limits are 8 for `delegate --max-generations` and 8 for
  `chat --max-restarts`.
- Usage is aggregated across restarted RPC runs. The caller receives only one
  final answer.
- `overflow` recovery with `willRetry:true` follows the mid-task path. With
  automatic compaction disabled, length/provider overflow is reported as a task
  failure instead of being silently treated as success.

The B2 constructor writes a new session containing the session header, the
retained messages, and the compaction entry, with the old `systemMessage`
removed so the current employee configuration regenerates the prompt. The current
pointer is updated only after the new file is written and validated. If the
current file is missing, `loadEmployee` falls back to the newest valid archived
generation, repairs `employee.json` atomically, and records a warning.

Generation reasons are `initial`, `compact`, `import`, and `repair`; old records
are marked `archived`. `rteam history` shows file existence, validity, entry
counts, and compaction counts.

### Cache notes

Provider prompt caching is best-effort and provider-specific. rteam does not
manage provider cache TTLs or retention tiers. Changes to `AGENTS.md`, system
prompt settings, skill selection, tool allowlists, or the active model can
invalidate the cached prefix. `rteam update` prints a cache-invalidation note for
these changes. A generation transition also changes the session file and current
prompt. Do not assume a cache hit after an update; this is a performance and cost
consideration, not a generation or permission change.

### `compact_self`

The employee-side `rteam` tool supports `action=compact` with `target: "self"`:

- TUI: records a request and calls `ctx.compact()` at the next safe point; the
  resulting `session_compact` writes the handoff and exits for restart.
- RPC/delegate: the tool writes `sessions/compact-request.json`; the delegate
  supervisor consumes it after the task settles, runs RPC `compact` while the
  process is still alive, and commits the new generation. This is a task-boundary
  safe point, not a synchronous compact inside the tool call.
- JSON/print mode is not supported for `compact_self`; run the employee through
  rteam instead.

This is the recommended D2 path from the probe report. It does not silently
downgrade the RPC behavior: the request/consumption protocol is explicit and
visible in the response.

### Handoff and request files

`handoff.json` is transient and written by the TUI extension:

```json
{
  "ok": true,
  "reason": "threshold",
  "compactionId": "...",
  "continueWith": "...",
  "at": 0
}
```

`continueWith` is injected as the first message of the restarted TUI for a
mid-task compaction. A post-run compaction does not inject a duplicate task. A
handoff with `ok:false` is preserved for diagnosis and causes `rteam chat` to
fail clearly.

`compact-request.json` is transient and written by the RPC `compact_self` tool:

```json
{
  "schemaVersion": 1,
  "employee": "alice",
  "requestedAt": "2026-11-28T00:00:00.000Z",
  "reason": "self",
  "mode": "rpc"
}
```

A stale request from a crashed prior task is removed before a new delegate starts.

---

## Employee-side `rteam` tool

`rteam recruit` installs a generated wrapper at
`.rteam/employees/<name>/extensions/rteam-agent.ts`. The wrapper imports the
installed rteam extension and carries the employee name, workspace, company, and
profile directory as constants. `rteam recruit`, `rteam update`, `rteam chat`, and
the RPC commands refresh the wrapper when it is stale or points at a moved
installation. A custom file without the `@rteam-generated` marker is left
untouched.

The extension registers one `rteam` tool:

| Action | Permission | Behavior |
|---|---|---|
| `list`, `show`, `history`, `status` | none | Read company/profile/generation data; `status` is a read-only live probe of one employee |
| `delegate` | `delegate` | Run one or more other active employees; different targets run in parallel, the same target queues |
| `consult` | `consult` | Snapshot consultation of the current or a given generation; never writes the target session |
| `compact` self | `compactSelf` | Safe-point self-compaction |
| `compact` other | `compactOthers` | Compact another employee with its lock |
| `rename` | `manage` | Hard-rename an idle employee (never the caller itself) |
| `clone` | `manage` | Copy an idle employee's configuration into a new employee (never the caller itself) |
| `recruit`, `update`, `fire` | `manage` | Administrative operations |

`status` takes a required `target` (exactly one employee, itself included) and
returns the same data as `rteam status <name> --json` as **stable JSON text**, so
an agent can parse it instead of scraping a percentage:

```json
{
  "target": "bob",
  "active": true,
  "busy": false,
  "generation": 1,
  "sessionFile": "/workspace/.rteam/employees/bob/sessions/gen-0001.jsonl",
  "model": "deepseek/deepseek-v4-pro",
  "thinking": "high",
  "configuredModel": "deepseek/deepseek-v4-pro",
  "configuredThinking": "high",
  "contextUsage": { "tokens": 12300, "contextWindow": 200000, "percent": 6.15 },
  "tokens": { "input": 10, "output": 20, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 30, "cost": 0.002 },
  "cost": 0.002,
  "totalCost": 0.004,
  "uiWarnings": []
}
```

- It requires **no permission** and takes **no lock**: like `list`/`show`/`history`
  any employee may inspect any other employee.
- The probe is read-only on rteam's side. It reuses `getEmployeeStatus()` (the
  same RPC path as `rteam status`), which starts pi with `RTEAM_APPLY_BEHAVIOR=0`
  and read-only trust resolution, never applies the employee's configured
  model/thinking, never starts a task, and never creates a generation.
- Known boundary, shared with `rteam status`: **pi itself** appends one
  `thinking_level_change` entry to the target session file whenever an RPC
  session starts (verified against raw `pi --mode rpc` with no rteam extension at
  all). Reading the session is what makes token/context numbers possible; pi's
  `--no-session` suppresses the entry but also reports zero tokens, so rteam does
  not use it. `rteam show` stays completely file-only, and repeated `status`
  calls therefore add one small entry each.
- `contextUsage` may be `{ "tokens": null, "percent": null }` after a compaction,
  may contain only `contextWindow` when pi reports no usage, and may be absent
  when the active model declares no `contextWindow`; `contextWarnings` then
  explains it. A missing number is never replaced by `0`.
- `error` is set when the RPC probe itself failed; the rest of the object (lock
  state, generation, configured model/thinking, cost scan) is still returned.
- Omitting `target`, passing several names, or a non-string target is rejected
  with `INVALID_INPUT`; an unknown name fails with `EMPLOYEE_NOT_FOUND`.

`consult` accepts `question`, `target` (one or an array), `concurrency`,
`timeoutSeconds`, and `generation` (1-based integer; omitted = current). A
non-integer, `0`, or negative `generation` is rejected with `INVALID_INPUT`; a
generation that is not recorded or is broken is reported per target as
`GENERATION_MISSING` / `GENERATION_INVALID`. Results include the consulted
generation in the text (`[generation N; usage]`) and in
`details.result[].result.generation`.

`delegate` accepts `task`, `expectedOutput`, `target` (one name or an array), `timeoutSeconds`, `lockTimeoutSeconds`, and `maxGenerations`. All targets start at once; results keep the requested order and a failed target does not cancel the others (the tool result is `isError: true` but still contains the successful targets' answers). Repeating a target is allowed and serialized by the employee lock, and independent `rteam` calls — several in one message, or `Promise.all` in a codemode script — really do run in parallel.

When one target fails, `details.result` still holds every target (in input order) with `error`/`code` on the failures, and `details.errors` lists just those. Nothing is retried.

`rename` takes `target` (current name) and `name` (new name). It refuses to rename
the caller itself: the running extension embeds the caller's identity, so a
self-rename would leave the process pointing at a directory that no longer exists.

`clone` takes `target` (source name) and `name` (new name), plus the optional
`description`, `permissions`, `tools`, `settings`, `agentsMd`, and
`withExtensions` overrides. It refuses to clone the caller itself, which holds
its own employee lock and could only fail with `EMPLOYEE_BUSY`. Session history
is never copied and the clone starts at generation 1; see the CLI `clone`
section above for the exact copy/exclude rules.

`recruit` accepts `model` and `thinking`; `update` accepts `model`, `thinking`,
and `clearThinking` (deletes `settings.defaultThinkingLevel`). Passing `thinking`
and `clearThinking` together is an error. These parameters write the same
employee settings as the CLI; they are applied by the extension on the next
start, not by the running process.

`recruit`/`update`/`fire` take the management locks (company, plus employee for
`update`/`fire`) and honor `lockTimeoutSeconds`; the default is 30 s, so a
management call fails with `LOCK_TIMEOUT` instead of blocking behind a long task.

The tool is registered **without** pi's `executionMode: "sequential"` hint. pi is
therefore free to schedule independent `rteam` calls concurrently, and the
employee/company locks are what keep state-changing work correct. Note that this
applies to the whole assistant message: `bash`/`edit`/`write` calls in the same
message can now really execute at the same time as an `rteam` call, so avoid
pairing an `rteam` write operation with an unrelated file edit in one message.

#### Delegation chains

Delegations are limited to **3 employee levels** and must not loop:

- Every delegated run receives `RTEAM_DELEGATION_CHAIN` (comma-separated
  ancestors, no current employee) from the rteam wrapper. `rpc.ts` and `chat.ts`
  always write it explicitly — an empty string when the run starts a fresh chain —
  so a `status`/`consult`/`chat` launch can never inherit an unrelated chain.
- Before delegating, the extension builds `currentPath = [...ancestors, self]`.
  A target already in `currentPath` is rejected with `DELEGATION_CYCLE`; a
  `currentPath` of 3 employees cannot delegate further
  (`DELEGATION_DEPTH_EXCEEDED`). On success the unchanged `currentPath` is passed
  to the children.
- Only valid employee names are accepted. A damaged or unknown entry makes the
  chain unusable and the delegation fails with `DELEGATION_CHAIN_INVALID`; entries
  are never silently dropped, because dropping would shorten the path and loosen
  the checks.
- `consult` and `compact` children receive the same chain, so a delegation started
  from inside a consulted session still counts as a hop.

Known gap: a shell command such as `rteam delegate ...` (the CLI) is a fresh
process with no ancestors, so its depth counter always restarts at 1. The chain
limit protects rteam's own delegation path, not shell-based recursion.

The tool enforces permissions from the wrapper identity, not from tool arguments.
Errors are returned as tool results with an `isError` flag and a structured error
code, so the model can report or adjust instead of crashing the process.

The extension also installs a `tool_call` guard:

- `write` and `edit` are blocked when the realpath-resolved target is inside
  `.rteam` (including nested `ctx.executeTool` calls and symlinked aliases).
- A best-effort `bash` heuristic blocks obvious `.rteam` write commands
  (redirection, `rm`, `cp`, `mv`, `tee`, `sed -i`, `ln`, ...).
- The `bash` check is **not** a security boundary. Shell scripts, child
  processes, encoded payloads, and symlink tricks can bypass it. Use OS/container
  isolation when you need a real sandbox.

---

## Examples

The [`examples/`](examples/) directory contains a neutral employee walkthrough:

- `AGENTS.md` with no role or reporting assumptions;
- `settings.json` showing model, tools, and compaction configuration;
- a placeholder `skills/example-skill/SKILL.md`;
- instructions for permissions, tools, skills, and models.

None of the examples imply a fixed job title or hierarchy.

---

## Acceptance and residual verification

The acceptance checklist is [`docs/acceptance.md`](docs/acceptance.md). It covers:

- init, recruit, list/show/history, update, fire;
- delegate, consult, compact, chat, status;
- manual compact and automatic compaction generation transitions;
- employee self-compaction and compact-other permissions;
- each-compaction-one-generation behavior;
- FIFO serialization for concurrent delegate/chat;
- consult snapshot isolation;
- strict tool allowlist behavior;
- build, test, and PATH/executable checks;
- Phase 3 chat presentation inheritance;
- Phase 4 employee model/thinking configuration (see §9 of the checklist and
  [`plan/rteam-phase-4-report.md`](plan/rteam-phase-4-report.md));
- consult by generation (§11), codemode defaults (§10), project trust /
  dynamic tools / fd-rg cache (§12 + `plan/rteam-project-trust-tools-cache-report.md`);
- parallel delegation, the lock scopes, and delegation chains (§13 +
  `plan/rteam-parallel-employees-report.md`);
- employee rename and the cross-generation total cost (§14 +
  `plan/rteam-rename-total-cost-report.md`).

The deterministic command is:

```bash
npm run acceptance
```

The task-group 1 residual checks were re-run and recorded there:

| Residual | Result |
|---|---|
| RPC/TUI safe-point compaction and handoff | Pass: real TUI auto-compaction gen3→4→5; real RPC self-compaction gen1→2; supervisor auto-compaction gen1→3 |
| Strict `--tools` plus generated extension | Pass: real pi 1.7.0 employee extension loaded under the computed allowlist |
| Real TUI multiple compaction restarts | Pass: one chat produced gen3→4→5 and continued the task |
| RPC consult final extraction, UI auto-reject, temp cleanup | Pass: real flash consult returned the expected text; a real UI probe was auto-cancelled; target hash unchanged; temp directories cleaned |

Real-model final checks use `deepseek/deepseek-flash`. The tests themselves use a
fake pi and do not require provider credentials or network access.

---

## Known limitations

These are Phase 1 boundaries, not silent fallbacks. The plan and probe report
contain the design rationale.

- **No OS/container sandbox.** The `.rteam` guard covers `write`/`edit` and only
  heuristically checks `bash`. Employees can read `.rteam` files and can use
  shell tricks to write it. Do not treat rteam as a security boundary.
- **Credentials are visible to employees.** `auth.json` is a symlink to the
  global credential file (or a plaintext copy fallback). An employee with
  `read`/`bash` can read it.
- **OAuth refresh locks do not span employee symlink paths.** Concurrent token
  refreshes by different employees can race. v1 accepts this.
- **Windows symlinks may require elevated privileges.** If symlink creation
  fails, rteam may copy `auth.json`/`models.json` and prints a plaintext-copy
  warning.
- **Automatic compaction is off by default.** Enable it per employee. When it is
  disabled, length/overflow compaction is not available and the task fails rather
  than silently truncating.
- **Provider prompt-cache TTL is not controlled by rteam.** Caches are
  best-effort; updates to prompts, tools, skills, or models can invalidate the
  prefix and increase cost. There is no rteam-level cache guarantee.
- **Continuous compaction causes restarts.** A long task/chat can create many
  generations. Limits are enforced (`--max-generations`/`--max-restarts`, default
  8) and an over-limit task fails explicitly. TUI users may briefly see an
  aborted turn at the safe point before the continuation run.
- **One RPC stdout chunk with multiple already-queued post-run compaction events**
  commits one generation from the latest event; normal pi serial compaction does
  not trigger this race. Mid-run events are handled one per restart.
- **`compact_self` in RPC is task-boundary compact.** It records a request and the
  delegate supervisor consumes it after settle. It is not a synchronous
  `ctx.compact()` inside the tool call. JSON/print mode rejects it explicitly.
- **Manual `compact` can be a no-op.** pi can return
  `Nothing to compact (session too small)` or `Already compacted`; rteam does not
  fabricate an empty generation. Adjust `compaction.keepRecentTokens` if you
  intentionally want a small-session manual compact.
- **Consult temporary directories may survive SIGKILL.** Normal and error paths
  clean up, but a killed process can leave `rteam-consult-*` under the OS temp
  directory. Consult does not take the target write lock, so a snapshot reflects
  the session at read time.
- **External pi processes are not locked.** Locking covers rteam commands only.
  Do not run a separate pi process against the same employee generation while a
  delegate/chat is active.
- **Workspace root `AGENTS.md` is visible.** `-na` blocks workspace `.pi`
  resources, but context-file discovery still loads the workspace root
  `AGENTS.md`. Project-level instructions can therefore affect employees.
- **TTY requirement for chat.** `rteam chat` needs interactive stdin/stdout;
  `RTEAM_ALLOW_NON_TTY=1` is only for tests.
- **Chat overlays must stay for resume.** `.rteam/runtime/chat/<employee>/v1-<hash8>/`
  is stable so pi's printed resume command keeps working. Deleting it (or
  `rteam fire --purge`) makes old resume commands fail. Normal chat exit,
  restart, and ordinary `fire` keep it.
- **Chat settings changes do not persist.** Display keys and model/thinking
  changes made in a chat TUI live in the overlay (and the session) and are
  regenerated from the operator/employee settings on the next chat. Only
  `--no-user-settings` writes the employee `settings.json`.
- **`rename` leaves stale session lineage.** Session files are never rewritten, so
  archived generations keep a `parentSession` pointing at the old employee
  directory. pi only uses that field for the TUI `/resume` tree, and a missing
  parent simply becomes a root, so resumes still work — but the generations of a
  renamed employee are listed flat instead of nested.
- **`rename` has a sub-millisecond unusable window.** Between `renameSync` and the
  metadata write the employee is loadable under neither name. The locks hide that
  from every writing command, but lock-free readers (`list`, `show`, `status`,
  `history`) can observe one error row if they run at exactly that moment.
- **`rename` leaves one empty lock directory per historical name.** `.rteam/locks/`
  keeps growing by one empty `queue/`+`held/` tree per rename; rteam never
  deletes them because removing a scope with a queued waiter would hang that
  waiter forever.
- **`rename` does not rewrite text.** `AGENTS.md`, past messages, delegation
  `from` fields, and anything a human wrote still mention the old name.
- **Total cost is a scan, not a bill.** `COST`/`totalCost` come from
  `usage.cost.total` in the session files (catalog/provider estimates); caching,
  discounts, failed requests, and provider billing rules can differ. Sessions
  written by pi versions or providers without cost data contribute 0 and add a
  warning.
- **Parallel delegation has no concurrency limit.** `rteam delegate a b c d` starts
  four pi processes and four model streams at once; memory, CPU, tokens, and
  provider rate limits scale with the number of targets. rteam does not throttle
  or deduplicate targets.
- **Removing the sequential hint widens concurrency inside one message.** Because
  the `rteam` tool no longer declares `executionMode: "sequential"`, pi may run an
  `rteam` call at the same time as `bash`/`edit`/`write` from the same assistant
  message. Locks only protect employees, generations, and management state — not
  arbitrary file edits.
- **Delegation depth is a product limit, not a deadlock proof.** Depth 3 plus cycle
  rejection covers rteam-to-rteam recursion; a `rteam delegate` executed through
  `bash` starts a fresh process and always counts as depth 1, and non-rteam lock
  waits still rely on the lock timeout.
- **Management operations can fail instead of waiting.** `recruit`/`update`/`fire`
  give up after 30 s (`--lock-timeout`/`lockTimeoutSeconds`) with `LOCK_TIMEOUT`
  when a long task holds the employee lock. Raise the timeout when that is
  expected; `fire --purge` never deletes anything after a timeout.
- **Project trust is inherited, and it is powerful.** With the operator's trust
  entry set, every employee's chat/RPC loads the workspace `.pi` packages and
  extensions, which run arbitrary code inside the employee's pi process. Status
  stays isolated; `--no-trust-project` opts a single run out. A broken operator
  `trust.json` is treated as "unknown" (isolated), never as trusted.
- **Concurrent `/trust` writes can lose an update.** pi locks `<agentDir>/trust.json.lock`;
  different chat overlays symlink to the same global file but use different lock
  paths, so two simultaneous `/trust` answers can overwrite each other
  (last-file-write wins). rteam does not serialize `/trust`; re-check the store
  after answering trust in parallel chats.
- **Trusted runs lose the static tool whitelist.** `--tools` is replaced by
  `--exclude-tools`, so project-registered tools are available and `tools.allow`
  becomes advisory (warning). Deny — exact or `*` glob — is the only tool
  boundary there.
- **fd/rg cache is per overlay and never version-checked.** `<overlay>/bin` is
  preserved across rebuilds; delete it to force a fresh download. `fire --purge`
  removes it with the overlay.
- **Codemode is on for new employees only.** Employees recruited earlier keep
  their 4-tool `defaultTools`; there is no migration. `--tool-deny codemode`
  hides it but leaves `settings.defaultTools` unchanged, so `show` prints a
  `tool-conflict` warning ("deny wins"), like denying any other default tool.
- **Codemode widens the employee's reach.** Scripts can call every active tool,
  including `rteam`. "Do not use rteam tools" stays an instruction, not a
  sandbox; permissions and the allowlist are the boundary.
- **Model/thinking changes are recorded in the session by design.** The
  `rteam-agent` extension calls `pi.setModel()`/`pi.setThinkingLevel()` on every
  start, so the first start after a configuration change appends one
  `model_change` (and `thinking_level_change`) entry. This is what makes an
  existing session honour the employee configuration and keeps `resume`/`status`
  consistent. Unchanged configurations write nothing.
- **`status` shows the actual session values, not the configured ones.** Right
  after `rteam update --model/--thinking`, `status` still reports the old session
  value until the next chat/RPC start applies it; use `show` (or
  `status --json`'s `configuredModel`/`configuredThinking`) for the configured
  values. `status` runs pi with `RTEAM_APPLY_BEHAVIOR=0` so it never writes.
- **`status` gained `THINKING`, `CONFIG` and `COST` columns.** The text table is
  now `NAME ACTIVE BUSY GEN MODEL THINKING CONFIG COST CONTEXT ACTIVITY`; scripts
  that parse the human table need these columns. `--json` only gained fields
  (`thinking`, `configuredModel`, `configuredThinking`, `totalCost`,
  `contextUsage`, `contextWarnings`) — there is no `CONFIG` or `pending` field.
- **`CONTEXT` can stay `-` for plugin models.** A provider registered through
  `pi.registerProvider(...)` that omits `contextWindow` makes pi skip context
  usage entirely; rteam then shows `-` plus the `model-context-window-missing`
  warning instead of guessing a window (pi's 128000 default applies only to
  `models.json`). After a compaction, `percent: null` also renders as `-` until
  the next assistant turn. Both are "unknown", never `0%`.
- **`--clear-model`/`--clear-thinking` do not reset existing sessions.** They
  delete the employee override; sessions keep the values already recorded in
  them, and only a new session starts from pi's defaults.
- **Custom `rteam-agent.ts` disables behaviour application.** rteam leaves a
  custom extension in place and warns; the configured model/thinking is then not
  applied automatically. Restore the generated extension or clear the overrides.
- **Unknown models / missing credentials keep the current model.** rteam warns
  instead of switching, so a typo does not silently degrade a session to a
  custom model. The run continues on the session's current model.
- **The resume hint is not an rteam launch.** pi prints only `--agent-dir`,
  `--session-dir`, and `--session`; it omits rteam's `--tools` allowlist and
  `RTEAM_*` variables. Resuming restores the session, not the rteam tool policy.
- **Theme changes apply on the next chat.** The overlay's `themes/` is generated;
  editing the global theme files does not hot-reload a running chat.
- **One overlay per operator, shared employee data.** Different operators get
  different overlay directories (hash of the source profile), but `auth.json`,
  `models.json`, and `sessions/` still point at the same employee profile.
- **Chat-only prompt difference with skills.** With skills present, the skill
  `<location>` in the system prompt is the overlay path, so chat and RPC may have
  different prompt prefixes/cache identity. Contents are identical; behavior is
  not affected. Use explicit `--skill` paths (not implemented in this phase) if
  exact prompt identity matters.
- **Windows chat overlay fallbacks are unverified on real hardware.** Directory
  junctions and file hardlink/copy fallbacks are implemented but were exercised
  on Linux only.
- **No multi-company support.** The company is discovered from the workspace; a
  second company requires a separate workspace.
- **No credential proxy or OS isolation.** These are deferred beyond Phase 1.

---

## Development

```bash
npm install
npm run typecheck
npm test
npm run compile
npm run acceptance
npm run test:install
```

- Production TypeScript is in `src/`; tests are in `test/`.
- Build output is `dist/cli.js` and the library modules.
- `dist/` is committed so a clean Git install is runnable without a build. Never
  edit `dist/` by hand; run `npm run compile` and commit the result with the
  source change. See [`docs/release.md`](docs/release.md).
- `npm run check-dist` rebuilds in a temporary directory and fails if the
  committed `dist/` has drifted. `npm run release:check` combines typecheck,
  dist verification, tests, compile, and `npm pack --dry-run`.
- `npm run test:install` packs a tarball and performs both tarball and clean-clone
  Git install smoke checks, including `rteam doctor`.
- `npm test` uses `test/fixtures/fake-pi.mjs`; it does not call a model provider.
- `npm run acceptance` adds deterministic CLI end-to-end checks on top of the
  test suite.
- Real-model checks require pi auth and are documented in
  [`docs/acceptance.md`](docs/acceptance.md).

The Phase 1 task-group reports:

- [`plan/rteam-phase-1-probe-report.md`](plan/rteam-phase-1-probe-report.md)
- [`plan/rteam-phase-1-task-groups-2-3-report.md`](plan/rteam-phase-1-task-groups-2-3-report.md)
- [`plan/rteam-phase-1-task-group-4-report.md`](plan/rteam-phase-1-task-group-4-report.md)
- [`plan/rteam-phase-1-task-group-5-report.md`](plan/rteam-phase-1-task-group-5-report.md)
- [`plan/rteam-phase-1-task-group-6-report.md`](plan/rteam-phase-1-task-group-6-report.md)
- [`plan/rteam-phase-1.md`](plan/rteam-phase-1.md)

---

## License

MIT. See [`LICENSE`](LICENSE).
