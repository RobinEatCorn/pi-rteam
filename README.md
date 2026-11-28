# rteam

Persistent multi-agent team harness for the pi coding agent.

This repository currently contains **Phase 1, task groups 2 through 5**: the core
data model, `.rteam` scaffolding, employee profiles, permissions, generation
metadata, strict tool allowlists, the administrative CLI, the cross-process
employee lock, the RPC runner, `delegate`/`consult`/`compact`/`chat`/`status`,
the employee-side `rteam-agent` tool with permission and path guards, and the
generation supervisor for automatic compaction and safe-point continuation.
Task group 6 (final documentation and acceptance checklist) remains.

## Requirements

- Node.js >= 20
- pi >= 1.7.0 for running employees (`--agent-dir` support)

## Quick start

```bash
npm install
npm run build
npm link   # optional: exposes the `rteam` command

mkdir my-team && cd my-team
rteam init
rteam recruit alice --description "neutral example employee"
rteam list
rteam show alice
```

The employee directory is a normal pi `agentDir` profile:

```text
.rteam/
  company.json
  employees/alice/
    AGENTS.md
    settings.json
    employee.json
    auth.json -> ~/.pi/agent/auth.json
    models.json -> ~/.pi/agent/models.json
    skills/
    extensions/
      rteam-agent.ts
    sessions/gen-0001.jsonl
```

`rteam recruit` links `auth.json`/`models.json` from `~/.pi/agent` by default; use
`--global-agent-dir <dir>` or `RTEAM_GLOBAL_AGENT_DIR` to point elsewhere.

`rteam recruit` does not assign an organizational role. The operator decides
the employee's model, instructions, tools, skills, permissions, and how work is
delegated.

## Administrative commands

```text
rteam init
rteam list [--all]
rteam show <name>
rteam history <name>
rteam recruit <name> [options]
rteam update <name> [options]
rteam fire <name> [--purge --yes]
rteam delegate <name...> --task <text> [--max-generations 8]
rteam consult <name...> --question <text>
rteam compact <name>
rteam chat <name> [--max-restarts 8]
rteam status [name]
```

Run `rteam <command> --help` for options.

## RPC execution model

Non-interactive work uses a short-lived `pi --mode rpc` subprocess per call:

```text
pi --mode rpc -na --agent-dir <employeeDir> --session <absolute-file> --tools <allowlist>
```

`delegate`, `compact`, and `chat` take the employee's cross-process FIFO lock.
`consult` copies a trimmed snapshot of the current session to a temporary file
and never writes back to the employee session. RPC extension dialogs are
automatically cancelled so a task cannot hang waiting for a human.

`rteam chat` requires an interactive TTY. It inherits the terminal, waits for
the extension handoff marker in `sessions/handoff.json`, builds the next
generation, and restarts the TUI. The handoff shape is:

```json
{"ok": true, "reason": "threshold", "compactionId": "...", "continueWith": "...", "at": 0}
```

`continueWith` is submitted as the first message of the restarted TUI when a
mid-run compaction interrupted the task. A post-run compaction captures the
completed final answer, restarts without injecting another user message, and
does not duplicate the answer.

The wrapper sets `RTEAM_EMPLOYEE`, `RTEAM_COMPANY_DIR`, `RTEAM_WORKSPACE`, and
`RTEAM_HANDOFF_PATH` for the employee extension. `RTEAM_ALLOW_NON_TTY=1` is reserved for test harnesses.

For tests or custom installations, set `RTEAM_PI_BIN` to the pi executable
(or pass `piCommand` to the core runtime).

## Employee-side `rteam` tool

`rteam recruit` installs a generated wrapper at
`.rteam/employees/<name>/extensions/rteam-agent.ts`. The wrapper carries the
employee identity as constants and imports the actual extension from the
installed rteam package. The model cannot select or spoof the caller identity
through tool arguments; `RTEAM_EMPLOYEE` and the other environment variables are
only auxiliary. `rteam recruit`, `rteam update`, `rteam chat`, and the
`delegate`/`consult`/`compact` RPC commands refresh the wrapper when it is missing, stale, or points
at a moved installation. A custom
file without the `@rteam-generated` marker is left untouched.

The extension registers one `rteam` tool with these actions:

| Action | Permission | Behavior |
|---|---|---|
| `list`, `show`, `history` | none | Read company/profile/generation data |
| `delegate` | `delegate` | Run another active employee synchronously |
| `consult` | `consult` | One-shot snapshot consultation; never writes the target session |
| `compact` with `target: "self"` | `compactSelf` | Request safe-point self-compaction |
| `compact` with another target | `compactOthers` | Run the target's compact flow with its lock |
| `recruit`, `update`, `fire` | `manage` | Administrative operations; `fire` defaults to inactive |

In TUI mode, `compact_self` records a request and calls `ctx.compact()` at
`turn_end`; any successful `session_compact` writes `sessions/handoff.json` and
requests shutdown, allowing `rteam chat` to build the next generation and
restart. Automatic threshold/overflow compactions take the same path. The
extension aborts the current run after the compaction safe point so the handoff
compaction is the latest entry; the wrapper then creates one generation per
event. In RPC/delegate mode, `compact_self` writes
`sessions/compact-request.json`; `rteam delegate` consumes it after the task
settles, runs RPC `compact` while the process is still alive, and commits the new
generation before returning when there is compactable history. JSON/print mode returns an explicit unsupported
error rather than silently downgrading.

The extension also installs a `tool_call` guard. `write`/`edit` (including
nested `ctx.executeTool` calls) are blocked when the realpath-resolved target is
inside `.rteam`. A best-effort `bash` heuristic blocks obvious commands that
mention `.rteam` together with redirection or write-like commands. It is not a
security boundary; scripts, child processes, and symlink tricks can bypass it.

## Compaction, generations, and continuation

Automatic compaction is **disabled by default** in generated employee settings.
Enable it per employee with:

```bash
rteam update alice --setting compaction.enabled=true
rteam update alice --setting compaction.reserveTokens=100000
rteam update alice --setting compaction.keepRecentTokens=20000
```

Non-interactive `delegate` resolves automatic compaction in the RPC supervisor:

- a mid-run `compaction_end` is a safe point; rteam aborts the current run,
  builds the next generation with the B2 constructor, and restarts with a
  continuation prompt;
- a post-run compaction captures the completed final answer at the safe point,
  commits one generation, and returns that answer without continuing;
- usage is aggregated across restarted runs and the caller receives only one
  final result;
- `--max-generations <n>` (default 8) bounds mid-task generation restarts.

`rteam chat` performs the same safe-point generation transition through
`sessions/handoff.json`; continuation prompts are passed to the restarted TUI.
Every actual compaction creates one generation file; old files remain archived.
If `employee.json` points at a missing current session file, `loadEmployee`
falls back to the newest valid archived generation, repairs the pointer
atomically, and records a warning in `runtime.lastError`.

## Tool allowlists

The effective allowlist is computed from `settings.json` (`defaultTools`) plus
`employee.json` (`tools.allow`, `tools.deny`, `tools.extensions`). Plain names
replace pi's default tool set; `+name` and `-name` modify it. The `rteam` tool is
always forced into the final allowlist, and the resulting names are intended to
be passed verbatim to `pi --tools`.

## Development

```bash
npm run typecheck
npm test
npm run build
```

The test suite uses a temporary workspace, fake global credentials, and a fake
`pi` process; it does not call a model provider. The RPC/lock/chat/auto-compaction
tests exercise the same process boundaries as production. The suite currently
contains 79 tests.

## Known limitations

Documented in the Phase 1 plan and probe report:

- `write`/`edit` are guarded against `.rteam`; `bash` is only protected by a
  best-effort heuristic and cannot be fully constrained.
- Employees can read shared credentials through the `auth.json` symlink.
- Concurrent OAuth refreshes from different symlink paths do not share a lock.
- Windows symlink creation may need elevated privileges; the scaffold falls
  back to a plaintext copy with a warning.
- Automatic compaction is disabled by default; enable it through employee
  settings. The generation supervisor handles threshold and overflow compaction
  events.
- TUI automatic compaction aborts the current run at the compaction safe point
  before restarting; this is intentional, but interactive users may briefly see
  an aborted turn before the continuation prompt.
- A single RPC run that emits multiple post-run compaction events before the
  supervisor observes the first one commits one generation from the latest
  event; mid-run events are handled one per restart.
