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
