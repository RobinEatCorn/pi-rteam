import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import { fireEmployee } from "../src/operations.js";
import { createEmployeeLock } from "../src/lock.js";
import {
  chatEmployee,
} from "../src/chat.js";
import {
  consultEmployee,
  consultMany,
  delegateEmployee,
  getEmployeeStatus,
  resolveConsultGeneration,
  snapshotSession,
} from "../src/runtime.js";
import { loadEmployee } from "../src/employee.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function addSessionEntries(workspace: string, session: string): void {
  const header = { type: "session", version: 3, id: "runtime-session", timestamp: "2026-01-01T00:00:00.000Z", cwd: workspace };
  const entries = [
    { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "hello" }] } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "hi" }], stopReason: "stop" } },
    { type: "compaction", id: "c1", parentId: "a1", timestamp: "2026-01-01T00:00:03.000Z", summary: "summary", firstKeptEntryId: "u1", tokensBefore: 10, systemMessage: { role: "system", content: "old" }, details: {} },
  ];
  writeFileSync(session, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
}

function fakeEnv(log: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { FAKE_PI_LOG: log, ...extra };
}

function readLog(log: string): Array<Record<string, unknown>> {
  return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("delegate sends a caller-aware task and returns final text/usage", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const log = join(workspace.root, "delegate.log");
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "Inspect the parser", from: "bob", expectedOutput: "A short report" },
      { piCommand: [process.execPath, FAKE_PI], env: fakeEnv(log, { FAKE_PI_REPLY: "DELEGATE-OK" }), timeoutMs: 2_000 },
    );
    assert.equal(result.target, "alice");
    assert.equal(result.from, "bob");
    assert.equal(result.text, "DELEGATE-OK");
    assert.equal(result.generation, 1);
    assert.equal(result.sessionFile, recruited.sessionFile);
    assert.equal(result.usage.totalTokens, 18);
    const logEntries = readLog(log);
    const prompt = logEntries.find((entry) => entry.event === "prompt");
    assert.ok(prompt);
    assert.match(String(prompt.message), /delegated task from bob/);
    assert.match(String(prompt.message), /A short report/);
  } finally {
    workspace.cleanup();
  }
});

test("delegate consumes a compact_self request at the task boundary", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    addSessionEntries(workspace.root, recruited.sessionFile);
    const log = join(workspace.root, "self-compact.log");
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "Do the thing, then compact at the boundary." },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, {
          FAKE_PI_REPLY: "SELF-COMPACT-OK",
          FAKE_PI_WRITE_COMPACT_REQUEST: "1",
        }),
        timeoutMs: 3_000,
      },
    );
    assert.equal(result.text, "SELF-COMPACT-OK");
    assert.equal(result.compactSelf, true);
    assert.equal(result.compactError, undefined);
    assert.equal(result.generation, 2);
    assert.equal(result.compactions, 1);
    assert.match(result.sessionFile, /sessions[\\/]gen-0002\.jsonl$/);
    assert.equal(existsSync(join(recruited.employee.employeeDir, "sessions", "compact-request.json")), false);
    assert.match(readFileSync(result.sessionFile, "utf8"), /FAKE-COMPACTION-SUMMARY/);
    const entries = readLog(log);
    assert.ok(entries.some((entry) => entry.event === "compact-request"));
    assert.ok(entries.some((entry) => entry.event === "compaction"));
  } finally {
    workspace.cleanup();
  }
});

test("delegate creates a generation at a mid-run automatic compaction and continues", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const log = join(workspace.root, "auto-mid.log");
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "Finish the multi-step task" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_AUTO_COMPACT: "mid", FAKE_PI_REPLY: "MID-CONTINUE-OK" }),
        timeoutMs: 5_000,
      },
    );
    assert.equal(result.text, "MID-CONTINUE-OK");
    assert.equal(result.generation, 2);
    assert.equal(result.restarts, 1);
    assert.equal(result.compactions, 1);
    assert.match(result.sessionFile, /sessions[\/]gen-0002\.jsonl$/);
    assert.match(readFileSync(result.sessionFile, "utf8"), /FAKE-AUTO-COMPACTION-SUMMARY/);
    assert.equal(existsSync(recruited.sessionFile), true);
    const starts = readLog(log).filter((entry) => entry.event === "start");
    assert.equal(starts.length, 2);
    assert.notEqual(starts[0]?.session, starts[1]?.session);
    assert.match(String(starts[1]?.session), /gen-0002\.jsonl$/);
  } finally {
    workspace.cleanup();
  }
});

test("delegate creates a generation for a post-run automatic compaction", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const log = join(workspace.root, "auto-post.log");
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "Complete once" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_AUTO_COMPACT: "post", FAKE_PI_REPLY: "POST-DONE" }),
        timeoutMs: 5_000,
      },
    );
    assert.equal(result.text, "POST-DONE");
    assert.equal(result.generation, 2);
    assert.equal(result.restarts, 0);
    assert.equal(result.compactions, 1);
    assert.match(result.sessionFile, /gen-0002\.jsonl$/);
    assert.equal(existsSync(recruited.sessionFile), true);
    const starts = readLog(log).filter((entry) => entry.event === "start");
    assert.equal(starts.length, 1);
  } finally {
    workspace.cleanup();
  }
});

test("delegate treats overflow willRetry compaction as a safe-point restart", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);
    const log = join(workspace.root, "auto-overflow.log");
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "Recover from overflow" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_AUTO_COMPACT: "overflow", FAKE_PI_REPLY: "OVERFLOW-OK" }),
        timeoutMs: 5_000,
      },
    );
    assert.equal(result.text, "OVERFLOW-OK");
    assert.equal(result.generation, 2);
    assert.equal(result.restarts, 1);
    assert.equal(result.compactions, 1);
  } finally {
    workspace.cleanup();
  }
});

test("delegate stops at the configured generation restart limit", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);
    await assert.rejects(
      delegateEmployee(
        workspace.root,
        "alice",
        { task: "Keep compacting forever" },
        {
          piCommand: [process.execPath, FAKE_PI],
          env: fakeEnv(join(workspace.root, "auto-limit.log"), {
            FAKE_PI_AUTO_COMPACT: "mid",
            FAKE_PI_REPLY: "LIMIT-OK",
          }),
          timeoutMs: 5_000,
          maxRestarts: 0,
        },
      ),
      (error) => isRteamError(error) && error.code === "TASK_FAILED" && /maximum of 0 generation restarts/.test(error.message),
    );
    assert.equal(joinedCurrent(workspace.root).endsWith("gen-0002.jsonl"), true);
  } finally {
    workspace.cleanup();
  }
});

test("delegate rejects inactive employees and provider failures", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    fireEmployee(workspace.root, "alice");
    await assert.rejects(
      delegateEmployee(workspace.root, "alice", { task: "x" }, {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(join(workspace.root, "inactive.log")),
      }),
      (error) => isRteamError(error) && error.code === "EMPLOYEE_INACTIVE",
    );

    // Reactivate for the provider-failure path.
    const { readJsonFile, writeJsonAtomicSync } = await import("../src/fs-utils.js");
    const metadata = readJsonFile(recruited.employee.metadataPath) as Record<string, unknown>;
    metadata.active = true;
    delete metadata.firedAt;
    writeJsonAtomicSync(recruited.employee.metadataPath, metadata);
    await assert.rejects(
      delegateEmployee(workspace.root, "alice", { task: "x" }, {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(join(workspace.root, "error.log"), { FAKE_PI_PROMPT_MODE: "error" }),
        timeoutMs: 2_000,
      }),
      (error) => isRteamError(error) && error.code === "TASK_FAILED",
    );
  } finally {
    workspace.cleanup();
  }
});

test("two delegates to the same employee are serialized by the lock", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);
    const log = join(workspace.root, "serial.log");
    const env = fakeEnv(log, { FAKE_PI_REPLY: "SERIAL-OK", FAKE_PI_PROMPT_DELAY: "120" });
    const [a, b] = await Promise.all([
      delegateEmployee(workspace.root, "alice", { task: "first" }, {
        piCommand: [process.execPath, FAKE_PI], env, timeoutMs: 3_000,
      }),
      delegateEmployee(workspace.root, "alice", { task: "second" }, {
        piCommand: [process.execPath, FAKE_PI], env, timeoutMs: 3_000,
      }),
    ]);
    assert.equal(a.text, "SERIAL-OK");
    assert.equal(b.text, "SERIAL-OK");
    const entries = readLog(log);
    const starts = entries.filter((entry) => entry.event === "start");
    const exits = entries.filter((entry) => entry.event === "process-exit");
    assert.equal(starts.length, 2);
    assert.equal(exits.length, 2);
    assert.ok((starts[1] as { at: number }).at >= (exits[0] as { at: number }).at);
  } finally {
    workspace.cleanup();
  }
});

test("consult uses a snapshot and does not modify the target session", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    addSessionEntries(workspace.root, recruited.sessionFile);
    const before = readFileSync(recruited.sessionFile);
    const beforeHash = createHash("sha256").update(before).digest("hex");
    const beforeMtime = statSync(recruited.sessionFile).mtimeMs;
    const log = join(workspace.root, "consult.log");
    const result = await consultEmployee(
      workspace.root,
      "alice",
      { question: "What did we discuss?", from: "carol" },
      { piCommand: [process.execPath, FAKE_PI], env: fakeEnv(log, { FAKE_PI_REPLY: "CONSULT-OK" }), timeoutMs: 2_000 },
    );
    assert.equal(result.text, "CONSULT-OK");
    assert.equal(result.from, "carol");
    const after = readFileSync(recruited.sessionFile);
    assert.equal(createHash("sha256").update(after).digest("hex"), beforeHash);
    assert.equal(statSync(recruited.sessionFile).mtimeMs, beforeMtime);
    const entries = readLog(log);
    const prompt = entries.find((entry) => entry.event === "prompt");
    assert.match(String(prompt?.message), /one-shot consultation/);
    assert.match(String(prompt?.message), /Do not use tools/);
    const start = entries.find((entry) => entry.event === "start");
    assert.notEqual(start?.session, recruited.sessionFile);
    assert.match(String(start?.session), /rteam-consult-/);
  } finally {
    workspace.cleanup();
  }
});

test("snapshotSession trims a torn trailing JSONL line", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    addSessionEntries(workspace.root, recruited.sessionFile);
    writeFileSync(recruited.sessionFile, `${readFileSync(recruited.sessionFile, "utf8")}{"type":"message","id":"torn"`, "utf8");
    const snapshot = snapshotSession(recruited.sessionFile);
    try {
      const text = readFileSync(snapshot.file, "utf8");
      assert.equal(text.includes('"torn"'), false);
      assert.ok(text.endsWith("\n"));
    } finally {
      rmSync(snapshot.directory, { recursive: true, force: true });
    }
  } finally {
    workspace.cleanup();
  }
});

test("consultMany isolates failures and respects concurrency", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    fireEmployee(workspace.root, "bob");
    const results = await consultMany(
      workspace.root,
      ["alice", "bob"],
      { question: "status?" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(join(workspace.root, "many.log"), { FAKE_PI_REPLY: "MANY-OK" }),
        timeoutMs: 2_000,
        concurrency: 2,
      },
    );
    assert.equal(results.find((result) => result.target === "alice")?.result?.text, "MANY-OK");
    assert.match(results.find((result) => result.target === "bob")?.error ?? "", /inactive/);
  } finally {
    workspace.cleanup();
  }
});

test("status reads RPC state and lock ownership without taking the lock", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const status = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(join(workspace.root, "status.log")),
    });
    assert.equal(status.active, true);
    assert.equal(status.busy, false);
    assert.equal(status.model, "fake/fake-model");
    assert.equal(status.thinking, "off");
    assert.equal(status.configuredModel, undefined);
    assert.equal(status.configuredThinking, undefined);
    assert.equal(status.contextUsage?.percent, 1.8);
    assert.equal(status.generation, 1);

    const lock = createEmployeeLock(join(workspace.root, ".rteam"), "alice");
    const handle = await lock.acquire();
    try {
      const busy = await getEmployeeStatus(workspace.root, "alice", {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(join(workspace.root, "status-busy.log")),
      });
      assert.equal(busy.busy, true);
      assert.equal(busy.lockOwner?.pid, process.pid);
    } finally {
      await handle.release();
    }
    assert.equal(recruited.employee.metadata.generation.current, 1);
  } finally {
    workspace.cleanup();
  }
});

test("status reports null context usage and 0% without converting one into the other", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");

    // Compaction without post-compaction assistant usage: pi returns percent: null.
    const unknown = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(join(workspace.root, "status-null.log"), { FAKE_PI_CONTEXT_USAGE: "null" }),
    });
    assert.deepEqual(unknown.contextUsage, { tokens: null, contextWindow: 1000, percent: null });
    assert.equal(unknown.contextWarnings, undefined);

    // A real zero must survive as zero.
    const zero = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(join(workspace.root, "status-zero.log"), { FAKE_PI_CONTEXT_USAGE: "zero" }),
    });
    assert.equal(zero.contextUsage?.percent, 0);
    assert.equal(zero.contextUsage?.tokens, 0);
  } finally {
    workspace.cleanup();
  }
});

test("status falls back to the state context window when stats omit usage, without inventing a percent", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    // Plugin model declares a window, but pi's limits model reported no usage.
    const status = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(join(workspace.root, "status-fallback.log"), {
        FAKE_PI_CONTEXT_USAGE: "missing",
        FAKE_PI_CONTEXT_WINDOW: "200000",
      }),
    });
    assert.deepEqual(status.contextUsage, { contextWindow: 200000 });
    assert.equal(status.contextUsage?.percent, undefined, "no percent may be fabricated");
    assert.equal("percent" in (status.contextUsage ?? {}), false, "percent key must be absent, not 0");
    assert.equal("tokens" in (status.contextUsage ?? {}), false, "tokens key must be absent, not 0");
    assert.equal(status.contextWarnings, undefined);
  } finally {
    workspace.cleanup();
  }
});

test("status warns without failing when the active model declares no context window", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    const status = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(join(workspace.root, "status-nowindow.log"), {
        FAKE_PI_CONTEXT_USAGE: "missing",
        FAKE_PI_CONTEXT_WINDOW: "missing",
        FAKE_PI_PROVIDER: "litellm",
        FAKE_PI_MODEL: "litellm-no-window",
      }),
    });
    assert.equal(status.contextUsage, undefined);
    assert.equal(status.error, undefined);
    assert.equal(status.model, "litellm/litellm-no-window");
    assert.equal(status.contextWarnings?.length, 1);
    assert.equal(status.contextWarnings?.[0]?.code, "model-context-window-missing");
    assert.match(status.contextWarnings?.[0]?.message ?? "", /does not declare contextWindow/);
  } finally {
    workspace.cleanup();
  }
});

test("a failed RPC probe reports the error and never claims the model lacks a context window", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    for (const failMode of ["get_state", "get_session_stats", "both"] as const) {
      const status = await getEmployeeStatus(workspace.root, "alice", {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(join(workspace.root, `status-fail-${failMode}.log`), {
          FAKE_PI_RPC_FAIL: failMode,
          FAKE_PI_CONTEXT_USAGE: "missing",
          FAKE_PI_CONTEXT_WINDOW: "missing",
        }),
      });
      assert.ok(status.error, `${failMode}: an error must be reported`);
      assert.match(status.error ?? "", /pi RPC command ".+" failed/);
      assert.equal(status.contextUsage, undefined);
      assert.equal(status.contextWarnings, undefined, `${failMode}: must not blame the model metadata`);
    }
  } finally {
    workspace.cleanup();
  }
});

test("chat restarts the TUI after a handoff and advances one generation", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    addSessionEntries(workspace.root, recruited.sessionFile);
    const log = join(workspace.root, "chat.log");
    const marker = join(workspace.root, "tui-marker");
    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(log, {
        FAKE_PI_TUI_HANDOFF: "1",
        FAKE_PI_TUI_MARKER: marker,
        FAKE_PI_TUI_CONTINUE: "CONTINUE-AFTER-COMPACT",
      }),
      maxRestarts: 2,
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.restarts, 1);
    assert.equal(result.generation, 2);
    const entries = readLog(log);
    const tuiStarts = entries.filter((entry) => entry.event === "start" && entry.mode !== "rpc");
    assert.equal(tuiStarts.length, 2);
    assert.ok((tuiStarts[1]?.args as string[]).includes("CONTINUE-AFTER-COMPACT"));
    const current = joinedCurrent(workspace.root);
    assert.match(readFileSync(current, "utf8"), /"type":"compaction"/);
  } finally {
    workspace.cleanup();
  }
});

function joinedCurrent(workspaceRoot: string): string {
  const metadata = JSON.parse(readFileSync(join(workspaceRoot, ".rteam", "employees", "alice", "employee.json"), "utf8")) as {
    generation: { currentFile: string };
  };
  return join(workspaceRoot, ".rteam", "employees", "alice", metadata.generation.currentFile);
}

test("RTEAM_APPLY_BEHAVIOR gates the extension and no behaviour flags are passed", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_APPLY_BEHAVIOR;
  try {
    recruitTestEmployee(workspace, "alice", { model: { provider: "p", modelId: "m" }, thinking: "high" });
    const log = join(workspace.root, "behavior.log");
    delete process.env.RTEAM_APPLY_BEHAVIOR;

    await delegateEmployee(
      workspace.root,
      "alice",
      { task: "inspect", from: "bob" },
      { piCommand: [process.execPath, FAKE_PI], env: fakeEnv(log), timeoutMs: 5_000 },
    );
    // The parent env must not leak into headless runs: delegate is authoritative.
    process.env.RTEAM_APPLY_BEHAVIOR = "0";
    const status = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(log),
    });
    assert.equal(status.target, "alice");

    const starts = readLog(log).filter((entry) => entry.event === "start");
    assert.ok(starts.length >= 2);
    const rpcStarts = starts.filter((entry) => entry.mode === "rpc");
    assert.deepEqual(rpcStarts.map((entry) => entry.applyBehavior), ["1", "0"]);
    for (const entry of starts) {
      const args = (entry.args ?? []) as string[];
      assert.equal(args.includes("--model"), false, `unexpected --model in ${String(entry.mode)} args`);
      assert.equal(args.includes("--thinking"), false, `unexpected --thinking in ${String(entry.mode)} args`);
    }
  } finally {
    if (previous === undefined) delete process.env.RTEAM_APPLY_BEHAVIOR;
    else process.env.RTEAM_APPLY_BEHAVIOR = previous;
    workspace.cleanup();
  }
});

test("status reports configured model/thinking without applying them", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_APPLY_BEHAVIOR;
  try {
    // Configured values deliberately differ from what fake-pi reports as actual.
    recruitTestEmployee(workspace, "alice", { model: { provider: "p", modelId: "m" }, thinking: "high" });
    const log = join(workspace.root, "status-configured.log");
    delete process.env.RTEAM_APPLY_BEHAVIOR;
    const status = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(log),
    });

    assert.equal(status.model, "fake/fake-model");
    assert.equal(status.thinking, "off");
    assert.equal(status.configuredModel, "p/m");
    assert.equal(status.configuredThinking, "high");

    // status stays read-only: behaviour application disabled, no --model/--thinking.
    const start = readLog(log).find((entry) => entry.event === "start" && entry.mode === "rpc");
    assert.ok(start);
    assert.equal(start.applyBehavior, "0");
    const args = (start.args ?? []) as string[];
    assert.equal(args.includes("--model"), false);
    assert.equal(args.includes("--thinking"), false);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_APPLY_BEHAVIOR;
    else process.env.RTEAM_APPLY_BEHAVIOR = previous;
    workspace.cleanup();
  }
});

/** Read the value passed to `--tools` from a fake-pi start record. */
function launchedTools(entry: Record<string, unknown>): string[] {
  const args = (entry.args ?? []) as string[];
  const index = args.indexOf("--tools");
  assert.notEqual(index, -1, "every launch must pass --tools explicitly");
  return String(args[index + 1] ?? "").split(",").filter(Boolean);
}

test("new employees launch with codemode in --tools for delegate/consult/status", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    assert.deepEqual(
      (recruited.employee.settings.defaultTools as string[]).includes("codemode"),
      true,
    );
    const log = join(workspace.root, "codemode-tools.log");
    const env = fakeEnv(log);

    await delegateEmployee(workspace.root, "alice", { task: "inspect" }, { piCommand: [process.execPath, FAKE_PI], env, timeoutMs: 5_000 });
    await consultEmployee(workspace.root, "alice", { question: "why?" }, { piCommand: [process.execPath, FAKE_PI], env, timeoutMs: 5_000 });
    await getEmployeeStatus(workspace.root, "alice", { piCommand: [process.execPath, FAKE_PI], env });

    const starts = readLog(log).filter((entry) => entry.event === "start");
    assert.ok(starts.length >= 3);
    for (const entry of starts) {
      const tools = launchedTools(entry);
      assert.ok(tools.includes("codemode"), `missing codemode in ${String(entry.mode)} --tools: ${tools.join(",")}`);
      // The directly declared tools stay: codemode.mode stays "on", never "only".
      for (const tool of ["read", "bash", "edit", "write", "rteam"]) {
        assert.ok(tools.includes(tool), `missing ${tool} in ${tools.join(",")}`);
      }
      // codemode is activated via --tools, never via a bespoke CLI flag.
      const args = (entry.args ?? []) as string[];
      assert.equal(args.includes("--codemode"), false);
      assert.equal(args.includes("--no-codemode"), false);
    }
  } finally {
    workspace.cleanup();
  }
});

test("codemode stays out of the launch tools for legacy employees and after --tool-deny", async () => {
  const workspace = makeWorkspace();
  try {
    // A legacy employee whose settings.json predates the codemode default.
    const legacy = recruitTestEmployee(workspace, "legacy");
    const legacySettingsPath = join(loadEmployee(workspace.root, "legacy").employeeDir, "settings.json");
    const legacySettings = JSON.parse(readFileSync(legacySettingsPath, "utf8")) as Record<string, unknown>;
    legacySettings.defaultTools = ["read", "bash", "edit", "write"];
    writeFileSync(legacySettingsPath, `${JSON.stringify(legacySettings, null, 2)}\n`, "utf8");
    assert.deepEqual(legacy.employee.metadata.tools.allow, []);

    // A new employee that denies codemode explicitly.
    recruitTestEmployee(workspace, "denied", { tools: { allow: [], deny: ["codemode"], extensions: ["rteam"] } });

    const log = join(workspace.root, "codemode-legacy.log");
    const env = fakeEnv(log);
    await delegateEmployee(workspace.root, "legacy", { task: "inspect" }, { piCommand: [process.execPath, FAKE_PI], env, timeoutMs: 5_000 });
    await delegateEmployee(workspace.root, "denied", { task: "inspect" }, { piCommand: [process.execPath, FAKE_PI], env, timeoutMs: 5_000 });

    const starts = readLog(log).filter((entry) => entry.event === "start");
    assert.equal(starts.length, 2);
    for (const entry of starts) {
      assert.equal(launchedTools(entry).includes("codemode"), false);
    }
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Consult generation selection
// ---------------------------------------------------------------------------

function appendSessionEntry(file: string, id: string, text: string): void {
  const entry = {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date().toISOString(),
    message: { role: "user", content: [{ type: "text", text }] },
  };
  writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify(entry)}\n`, "utf8");
}

/** Build gen 1 -> gen 2 for `alice` using a real compact via delegate. */
async function compactAliceToGen2(workspace: ReturnType<typeof makeWorkspace>, marker = "GEN1-ONLY-MARKER") {
  const recruited = recruitTestEmployee(workspace);
  addSessionEntries(workspace.root, recruited.sessionFile);
  const userLine = {
    type: "message",
    id: "gen1-marker",
    parentId: "a1",
    timestamp: "2026-01-01T00:00:04.000Z",
    message: { role: "user", content: [{ type: "text", text: marker }] },
  };
  writeFileSync(recruited.sessionFile, `${readFileSync(recruited.sessionFile, "utf8")}${JSON.stringify(userLine)}\n`, "utf8");
  const log = join(workspace.root, "compact-for-generation.log");
  await delegateEmployee(
    workspace.root,
    "alice",
    { task: "compact please" },
    {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(log, { FAKE_PI_REPLY: "COMPACTED", FAKE_PI_WRITE_COMPACT_REQUEST: "1" }),
      timeoutMs: 5_000,
    },
  );
  const employee = loadEmployee(workspace.root, "alice");
  assert.equal(employee.metadata.generation.current, 2);
  // Post-compact markers: each exists in exactly one generation, so a snapshot
  // proves which file pi was pointed at.
  appendSessionEntry(join(employee.employeeDir, "sessions", "gen-0001.jsonl"), "gen1-archive-marker", "GEN1-ARCHIVED-AFTER-COMPACT");
  appendSessionEntry(employee.currentGenerationPath, "gen2-only-marker", "GEN2-ONLY-MARKER");
  assert.deepEqual(
    employee.metadata.generation.generations.map((entry) => [entry.index, entry.status]),
    [[1, "archived"], [2, "current"]],
  );
  return employee;
}

test("consult defaults to the current generation and reports it", async () => {
  const workspace = makeWorkspace();
  try {
    const employee = await compactAliceToGen2(workspace);
    const log = join(workspace.root, "consult-current.log");
    const result = await consultEmployee(
      workspace.root,
      "alice",
      { question: "what now?" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_REPLY: "CUR-OK", FAKE_PI_ECHO_SESSION: "1" }),
        timeoutMs: 5_000,
      },
    );
    assert.equal(result.generation, 2);
    const start = readLog(log).find((entry) => entry.event === "start");
    assert.match(String(start?.sessionText), /GEN2-ONLY-MARKER/);
    assert.equal(String(start?.sessionText).includes("GEN1-ARCHIVED-AFTER-COMPACT"), false);
    // The current generation file is untouched.
    assert.equal(employee.currentGenerationPath, join(employee.employeeDir, "sessions", "gen-0002.jsonl"));
  } finally {
    workspace.cleanup();
  }
});

test("consult reads an explicit archived generation, not the current one", async () => {
  const workspace = makeWorkspace();
  try {
    const employee = await compactAliceToGen2(workspace);
    const gen1 = join(employee.employeeDir, "sessions", "gen-0001.jsonl");
    const beforeHash = createHash("sha256").update(readFileSync(gen1)).digest("hex");
    const beforeMtime = statSync(gen1).mtimeMs;
    const currentHash = createHash("sha256").update(readFileSync(employee.currentGenerationPath)).digest("hex");

    const log = join(workspace.root, "consult-gen1.log");
    const result = await consultEmployee(
      workspace.root,
      "alice",
      { question: "what did we say?", from: "alice", generation: 1 },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_REPLY: "GEN1-OK", FAKE_PI_ECHO_SESSION: "1" }),
        timeoutMs: 5_000,
      },
    );
    assert.equal(result.generation, 1);
    assert.equal(result.from, "alice");
    assert.equal(result.text, "GEN1-OK");
    const start = readLog(log).find((entry) => entry.event === "start");
    const sessionText = String(start?.sessionText);
    assert.match(sessionText, /GEN1-ARCHIVED-AFTER-COMPACT/);
    // gen-0002's post-compact marker must not leak into the gen-1 snapshot.
    assert.equal(sessionText.includes("GEN2-ONLY-MARKER"), false);

    // Read-only: neither the archived source nor the current generation changed.
    assert.equal(createHash("sha256").update(readFileSync(gen1)).digest("hex"), beforeHash);
    assert.equal(statSync(gen1).mtimeMs, beforeMtime);
    assert.equal(createHash("sha256").update(readFileSync(employee.currentGenerationPath)).digest("hex"), currentHash);
    assert.match(String(start?.session), /rteam-consult-/);
  } finally {
    workspace.cleanup();
  }
});

test("consult generation 2 equals the default (current) snapshot", async () => {
  const workspace = makeWorkspace();
  try {
    await compactAliceToGen2(workspace);
    const log = join(workspace.root, "consult-gen2.log");
    const result = await consultEmployee(
      workspace.root,
      "alice",
      { question: "current state?", generation: 2 },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_REPLY: "GEN2-OK", FAKE_PI_ECHO_SESSION: "1" }),
        timeoutMs: 5_000,
      },
    );
    assert.equal(result.generation, 2);
    const start = readLog(log).find((entry) => entry.event === "start");
    assert.match(String(start?.sessionText), /GEN2-ONLY-MARKER/);
    assert.equal(String(start?.sessionText).includes("GEN1-ARCHIVED-AFTER-COMPACT"), false);
  } finally {
    workspace.cleanup();
  }
});

test("consult rejects invalid, missing, and broken generations without falling back", async () => {
  const workspace = makeWorkspace();
  try {
    const employee = await compactAliceToGen2(workspace);
    const options = {
      piCommand: [process.execPath, FAKE_PI],
      env: fakeEnv(join(workspace.root, "consult-errors.log"), { FAKE_PI_REPLY: "NOPE" }),
      timeoutMs: 5_000,
    };

    for (const generation of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        () => consultEmployee(workspace.root, "alice", { question: "q", generation }, options),
        (error) => isRteamError(error) && error.code === "INVALID_INPUT",
        `generation ${String(generation)} must be rejected`,
      );
    }

    await assert.rejects(
      () => consultEmployee(workspace.root, "alice", { question: "q", generation: 9 }, options),
      (error) => isRteamError(error) && error.code === "GENERATION_MISSING" && /generation 9/.test(error.message),
    );

    // Missing archived file: hard error, no fallback to the current generation.
    const gen1 = join(employee.employeeDir, "sessions", "gen-0001.jsonl");
    const saved = readFileSync(gen1);
    rmSync(gen1);
    try {
      await assert.rejects(
        () => consultEmployee(workspace.root, "alice", { question: "q", generation: 1 }, options),
        (error) => isRteamError(error) && error.code === "GENERATION_MISSING" && /missing/.test(error.message),
      );
    } finally {
      writeFileSync(gen1, saved);
    }

    // Corrupt archived file: GENERATION_INVALID.
    writeFileSync(gen1, `${saved.toString("utf8")}{"type":"message","id":"torn"\n`, "utf8");
    try {
      await assert.rejects(
        () => consultEmployee(workspace.root, "alice", { question: "q", generation: 1 }, options),
        (error) => isRteamError(error) && error.code === "GENERATION_INVALID",
      );
    } finally {
      writeFileSync(gen1, saved);
    }

    // Sanity: the restored file is consultable again (no sticky state).
    const ok = await consultEmployee(workspace.root, "alice", { question: "q", generation: 1 }, options);
    assert.equal(ok.generation, 1);
  } finally {
    workspace.cleanup();
  }
});

test("consultMany applies the same generation index per target and isolates failures", async () => {
  const workspace = makeWorkspace();
  try {
    await compactAliceToGen2(workspace);
    // bob has only generation 1, so generation 2 does not exist for him.
    recruitTestEmployee(workspace, "bob");
    const log = join(workspace.root, "consult-many-gen.log");
    const results = await consultMany(
      workspace.root,
      ["alice", "bob"],
      { question: "state?", generation: 2 },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(log, { FAKE_PI_REPLY: "MANY-GEN-OK" }),
        timeoutMs: 5_000,
        concurrency: 2,
      },
    );
    const alice = results.find((entry) => entry.target === "alice");
    const bob = results.find((entry) => entry.target === "bob");
    assert.equal(alice?.result?.generation, 2);
    assert.equal(alice?.result?.text, "MANY-GEN-OK");
    assert.match(bob?.error ?? "", /generation 2 does not exist/);

    // generation 1 works for both targets.
    const both = await consultMany(
      workspace.root,
      ["alice", "bob"],
      { question: "state?", generation: 1 },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: fakeEnv(join(workspace.root, "consult-many-gen1.log"), { FAKE_PI_REPLY: "GEN1-OK" }),
        timeoutMs: 5_000,
        concurrency: 2,
      },
    );
    assert.deepEqual(both.map((entry) => entry.result?.generation), [1, 1]);
  } finally {
    workspace.cleanup();
  }
});

test("resolveConsultGeneration only resolves metadata-recorded generation files", async () => {
  const workspace = makeWorkspace();
  try {
    const employee = await compactAliceToGen2(workspace);
    const current = resolveConsultGeneration(employee, undefined);
    assert.deepEqual(current, { index: 2, sourcePath: employee.currentGenerationPath });
    const gen1 = resolveConsultGeneration(employee, 1);
    assert.equal(gen1.index, 1);
    assert.equal(gen1.sourcePath, join(employee.employeeDir, "sessions", "gen-0001.jsonl"));
    // Only index selectors exist: a path-shaped value never reaches the resolver.
    for (const value of ["sessions/gen-0001.jsonl", "../gen-0001.jsonl", "/etc/passwd", 1.0000001]) {
      assert.throws(
        () => resolveConsultGeneration(employee, value as never),
        (error) => isRteamError(error) && error.code === "INVALID_INPUT",
      );
    }
    for (const index of [0, -1, 3]) {
      assert.throws(
        () => resolveConsultGeneration(employee, index),
        (error) => isRteamError(error) && (error.code === "INVALID_INPUT" || error.code === "GENERATION_MISSING"),
      );
    }
  } finally {
    workspace.cleanup();
  }
});
