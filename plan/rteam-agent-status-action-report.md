# Employee-side `status` action — implementation report

> Date: 2026-12-03.
> Task: add a read-only `status` action to the employee-side `rteam` tool.
> Status: implemented, **not committed**, nothing pushed.
> Baseline HEAD: `13d3740` (`feat: clone employees`).

---

## 1. What was added

```jsonc
{ "action": "status", "target": "<employee>" }   // target required, exactly one employee
```

Tool text is stable JSON (the `EmployeeStatus` object), and the same object is in
`details.result`:

```json
{
  "target": "bob",
  "active": true,
  "busy": false,
  "generation": 1,
  "sessionFile": "/workspace/.rteam/employees/bob/sessions/gen-0001.jsonl",
  "recentActivity": "2026-12-05T01:14:47.981Z",
  "model": "deepseek/deepseek-v4-pro",
  "thinking": "high",
  "configuredModel": "deepseek/deepseek-v4-pro",
  "configuredThinking": "high",
  "isStreaming": false,
  "isCompacting": false,
  "autoCompactionEnabled": false,
  "contextUsage": { "tokens": 12300, "contextWindow": 200000, "percent": 6.15 },
  "tokens": { "input": 10, "output": 20, "cacheRead": 0, "cacheWrite": 0, "total": 30 },
  "cost": 0.002,
  "totalCost": 0.004,
  "contextWarnings": [],
  "uiWarnings": []
}
```

(Real `pi` without a usable provider returns `model: "unknown/unknown"`, no
`contextUsage`, and one `model-context-window-missing` warning instead — see
§5.)

## 2. Behavior

| Aspect | Implementation |
|---|---|
| Reuse | `operations.getEmployeeStatus()` — the exact function behind `rteam status`, no new RPC probing |
| Permission | none; dispatched before any `assertPermission`, like `list`/`show`/`history` |
| Lock | none taken; `busy`/`lockOwner` are read from the lock scope |
| Read-only | `getEmployeeStatus` builds `RpcProcess(rpcOptions(employee, tools, options, false, false, true))`: no extension rewrite (`ensureExtension=false`), `applyBehavior=false` → `RTEAM_APPLY_BEHAVIOR=0` in the child, and `readOnly=true` → read-only trust resolution (no project extension code) |
| `target` | required, single: `oneTargetOf(params, "")` + explicit `INVALID_INPUT` when empty; arrays → "target must name exactly one employee"; non-string → `INVALID_INPUT`; unknown name → `EMPLOYEE_NOT_FOUND` |
| Guards | the generic `requireActive(caller)` still applies (an inactive caller cannot use the tool at all, unchanged); the *target* may be inactive and is reported with `active: false` |
| Progress UI | untouched: no widget/status line/entry (the action is not a delegate action); it was added to the existing "read-only actions paint nothing" regression test |
| Options | `runnerOptions(params, signal)` forwards `timeoutSeconds`/`lockTimeoutSeconds`/`maxGenerations`/`signal` as before |

### Registry / description updates

- `ACTIONS`: `status` inserted after `history`.
- `RteamAgentOperations.getEmployeeStatus` + `DEFAULT_OPERATIONS` entry (test
  harness can stub it; the default path is the real function).
- Tool `description` now lists `status` — and, while touching it, the previously
  missing `clone` (it had been added to the enum but not to that string).
- `promptSnippet` mentions reading live status; a new `promptGuidelines` entry
  explains `status`, its required `target`, and that it is read-only.

## 3. Files changed

| File | Change |
|---|---|
| `src/agent-extension.ts` | +41/−3: runtime import, `RteamAgentOperations.getEmployeeStatus`, `DEFAULT_OPERATIONS`, `ACTIONS`, `status` branch, description/snippet/guideline |
| `test/agent-extension.test.ts` | +~210: harness `calls.status` + `getEmployeeStatus` stub, 4 new tests, `invokeDefaultOps`/`invokeWithStatusProbe` helpers, `status` added to the no-UI regression list |
| `README.md` | +42: action-table row, `status` contract section (JSON example, permissions, read-only boundary, parameter rules) |
| `docs/acceptance.md` | +~115: §19 (contract, automated matrix, real/fake evidence, manual ⏳, boundaries) incl. §19.5 finding |
| `dist/**` | rebuilt (`agent-extension.js/.d.ts/.map`) |
| `plan/rteam-agent-status-action-report.md` | this file |

No new source module: the action is thin by design (the requirement was to reuse
`getEmployeeStatus`).

## 4. Tests

`npx tsx --test test/*.test.ts` → **340 → 344 (+4)**, 344 pass / 0 fail.

New cases in `test/agent-extension.test.ts`:

1. **status action returns stable JSON…** — parses `content[0].text` (not a
   percentage string), asserts `contextUsage`/`tokens`/model/thinking/configured
   values/cost/totalCost/warnings, `details.result`, that the probe saw
   `target: "bob"`, `calls.status === ["bob"]`, and that no delegate/consult/
   compact call, transcript entry, widget, status line or notification happened;
   also covers `target: "<self>"`.
2. **status action needs no permission and validates the target** — a caller with
   `delegate`/`consult`/`compactSelf`/`compactOthers`/`manage` all `false` still
   succeeds; missing target → `target is required for status` **and no probe
   runs**; array → `exactly one employee`; numeric target → `INVALID_INPUT`.
3. **status action reports an unknown employee as an error** — default operations
   (real `loadEmployee`) → `EMPLOYEE_NOT_FOUND` + `does not exist`.
4. **status action surfaces real pi context usage read-only (normal, null, missing
   window)** — real `getEmployeeStatus` against `test/fixtures/fake-pi.mjs`:
   `{tokens: 12300, contextWindow: 200000, percent: 6.15}`; post-compaction
   `{tokens: null, contextWindow: 1000, percent: null}` (never `0%`); usage-missing
   → `{contextWindow: 200000}` only. Every child logged
   `applyBehavior: "0"` + `mode: "rpc"`, and the target session file stayed
   byte-identical.

Plus: `status` added to *"non-delegate actions never touch the TUI progress
panel"*.

## 5. Evidence

### 5.1 Gates

```text
npm run typecheck                ✅ no diagnostics
npx tsx --test test/*.test.ts    ✅ 344/344
npm run compile                  ✅
npm run check-dist               ✅ dist/ matches a clean build of src/
npm run acceptance               ✅ PASS
```

### 5.2 Real compiled artifact probe (`dist/agent-extension.js`, temp workspace)

The compiled extension module was imported exactly as pi loads it, with a fake
pi-API object, in a throwaway `rteam init` + `recruit alice/bob` workspace:

**Default operations against real `pi` 1.7.0** (no provider credentials here):

```json
{
  "target": "bob",
  "active": true,
  "busy": false,
  "generation": 1,
  "sessionFile": "/tmp/rteam-status-action-…/.rteam/employees/bob/sessions/gen-0001.jsonl",
  "recentActivity": "2026-12-05T01:14:47.981Z",
  "model": "unknown/unknown",
  "thinking": "off",
  "isStreaming": false,
  "isCompacting": false,
  "autoCompactionEnabled": false,
  "tokens": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0 },
  "cost": 0,
  "totalCost": 0,
  "contextWarnings": [
    { "severity": "warning", "code": "model-context-window-missing", "message": "The active model (unknown/unknown) does not declare contextWindow, …" }
  ],
  "uiWarnings": []
}
```

`isError: false` — a provider-less pi is honestly reported instead of failing.

**Fake pi through the same action** (`getEmployeeStatus` pointed at
`test/fixtures/fake-pi.mjs`):

| Variant | `contextUsage` |
|---|---|
| normal (`FAKE_PI_CONTEXT_TOKENS_STEPS=12300`, window 200000) | `{tokens: 12300, contextWindow: 200000, percent: 6.15}` |
| post-compaction (`FAKE_PI_CONTEXT_USAGE=null`) | `{tokens: null, contextWindow: 1000, percent: null}` |
| no usage (`FAKE_PI_CONTEXT_USAGE=missing`, window 200000) | `{contextWindow: 200000}` |

**Validation through the same tool:**

```text
{"action":"status"}                     -> rteam status failed [INVALID_INPUT]: target is required for status
{"action":"status","target":["bob","alice"]} -> rteam status failed [INVALID_INPUT]: target must name exactly one employee
{"action":"status","target":"nobody"}   -> rteam status failed [EMPLOYEE_NOT_FOUND]: Employee "nobody" does not exist
```

### 5.3 Finding: pi appends one entry to the target session per probe

The read-only verification failed at the file level for the **real** pi run, so
it was investigated with three raw probes (identical start files):

| Probe | Appended | `get_session_stats().tokens` |
|---|---|---|
| raw `pi --mode rpc --session <file>` — **no rteam code involved** | +1 `{"type":"thinking_level_change",…,"thinkingLevel":"off"}` | reported normally |
| `rteam status <name>` (existing CLI command) | +1 line **per run** | reported normally |
| raw `pi --mode rpc --no-session --session <file>` | 0 lines | all zeros (session not loaded) |

Conclusion: the write is pi 1.7.0 session bookkeeping, not rteam, and it already
affects the shipped `rteam status` command. pi's `--no-session` suppresses it but
loses the numbers status exists for, so rteam keeps loading the session. rteam's
own side writes nothing (no generation, no lock, no task, no metadata/settings
edit; `RTEAM_APPLY_BEHAVIOR=0` reaches every child — asserted with fake pi).

A strictly zero-write status is possible only by dropping the RPC probe and
deriving tokens/context from the session file locally. That changes existing
`rteam status` semantics, so it is **left to an explicit decision** rather than
smuggled into this action. Documented in `README.md` and
`docs/acceptance.md` §19.5.

## 6. Manual acceptance (⏳ pending)

| # | Scenario | Status |
|---|---|---|
| 1 | `manage`-less employee reads `status` of a running teammate in a real TUI (`busy: true` + lock owner, teammate unaffected) | ⏳ pending |
| 2 | `status` of an employee whose provider model has no `contextWindow` in a real TUI | ⏳ pending |
| 3 | `status` while the observer itself is delegating | ⏳ pending |

These need a model/API key plus a real TUI; not available in this environment.

## 7. Risks / notes

1. **The pi-level session append** (§5.3) is the only write in the path; it also
   shifts `recentActivity` and can surprise callers who poll status in a loop.
2. **Cost of a probe**: each call spawns a short-lived `pi` RPC child (same as
   `rteam status`). The tool does not cache, by design.
3. `contextUsage` may be missing entirely (provider without `contextWindow`) —
   agents must tolerate absence rather than assume `0`.
4. `status` reports both the *session* model/thinking and the *configured* ones;
   it never applies the configured values (that stays the extension's job at the
   next authoritative start).
5. Pre-existing test-suite timing flakiness (`lock-try-acquire`,
   `parallel-delegate`) was observed in earlier rounds; this round's runs were
   green.
