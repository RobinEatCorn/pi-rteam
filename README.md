# rteam

Persistent multi-agent team harness for the pi coding agent.

This repository currently contains **Phase 1, task groups 2 and 3**: the core
data model, `.rteam` scaffolding, employee profiles, permissions, generation
metadata, strict tool allowlists, the administrative CLI, the cross-process
employee lock, the RPC runner, and `delegate`/`consult`/`compact`/`chat`/`status`.

The employee-side `rteam-agent` extension and the remaining generation
supervisor work are the next implementation stages.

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
rteam delegate <name...> --task <text>
rteam consult <name...> --question <text>
rteam compact <name>
rteam chat <name>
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
{"ok": true, "reason": "compact", "compactionId": "...", "at": 0}
```

The wrapper sets `RTEAM_EMPLOYEE`, `RTEAM_COMPANY_DIR`, `RTEAM_WORKSPACE`, and
`RTEAM_HANDOFF_PATH` for the employee extension. `RTEAM_ALLOW_NON_TTY=1` is
reserved for test harnesses.

For tests or custom installations, set `RTEAM_PI_BIN` to the pi executable
(or pass `piCommand` to the core runtime).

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
`pi` process; it does not call a model provider. The RPC/lock/chat tests exercise
the same process boundaries as production.

## Known limitations

Documented in the Phase 1 plan and probe report:

- `write`/`edit` are guarded against `.rteam`; `bash` cannot be reliably
  constrained.
- Employees can read shared credentials through the `auth.json` symlink.
- Concurrent OAuth refreshes from different symlink paths do not share a lock.
- Windows symlink creation may need elevated privileges; the scaffold falls
  back to a plaintext copy with a warning.
- Automatic compaction is disabled by default in generated employee settings.
