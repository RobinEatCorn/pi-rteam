import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import { RpcProcess } from "../src/rpc.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function rpcFor(
  workspace: ReturnType<typeof makeWorkspace>,
  env: NodeJS.ProcessEnv = {},
) {
  const recruited = recruitTestEmployee(workspace);
  const log = join(workspace.root, "fake.log");
  const rpc = new RpcProcess({
    workspaceRoot: workspace.root,
    companyDir: join(workspace.root, ".rteam"),
    employeeName: "alice",
    employeeDir: recruited.employee.employeeDir,
    sessionFile: recruited.sessionFile,
    tools: ["read", "rteam"],
    piCommand: [process.execPath, FAKE_PI],
    env: { FAKE_PI_LOG: log, ...env },
    commandTimeoutMs: 5_000,
  });
  return { rpc, log, recruited };
}

test("RPC process correlates responses and reports state/stats", async () => {
  const workspace = makeWorkspace();
  const { rpc } = rpcFor(workspace);
  try {
    const state = await rpc.getState();
    assert.equal(state.model?.provider, "fake");
    assert.equal(state.model?.id, "fake-model");
    assert.equal(state.isStreaming, false);
    const stats = await rpc.getSessionStats();
    assert.equal(stats.contextUsage?.percent, 1.8);
    assert.equal(stats.tokens?.total, 18);
    assert.deepEqual(await rpc.getMessages(), []);
    await rpc.setAutoCompaction(false);
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("getSessionStats keeps pi's null context usage instead of normalizing it", async () => {
  const workspace = makeWorkspace();
  const { rpc } = rpcFor(workspace, { FAKE_PI_CONTEXT_USAGE: "null" });
  try {
    const stats = await rpc.getSessionStats();
    assert.deepEqual(stats.contextUsage, { tokens: null, contextWindow: 1000, percent: null });
    assert.equal(stats.contextUsage?.tokens, null);
    assert.equal(stats.contextUsage?.percent, null);
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("getSessionStats keeps a real 0 percent and omits contextUsage when pi omits it", async () => {
  const zeroWorkspace = makeWorkspace();
  const zero = rpcFor(zeroWorkspace, { FAKE_PI_CONTEXT_USAGE: "zero" });
  try {
    const stats = await zero.rpc.getSessionStats();
    assert.equal(stats.contextUsage?.percent, 0);
    assert.equal(stats.contextUsage?.tokens, 0);
  } finally {
    await zero.rpc.close();
    zeroWorkspace.cleanup();
  }

  const missingWorkspace = makeWorkspace();
  const missing = rpcFor(missingWorkspace, { FAKE_PI_CONTEXT_USAGE: "missing", FAKE_PI_CONTEXT_WINDOW: "missing" });
  try {
    const stats = await missing.rpc.getSessionStats();
    assert.equal("contextUsage" in stats, false);
  } finally {
    await missing.rpc.close();
    missingWorkspace.cleanup();
  }
});

test("promptAndSettle returns final text and aggregates usage", async () => {
  const workspace = makeWorkspace();
  const { rpc, log } = rpcFor(workspace, { FAKE_PI_REPLY: "RPC-OK" });
  try {
    const result = await rpc.promptAndSettle("hello", { timeoutMs: 2_000 });
    assert.equal(result.text, "RPC-OK");
    assert.equal(result.stopReason, "stop");
    assert.equal(result.aborted, false);
    assert.equal(result.usage.input, 10);
    assert.equal(result.usage.output, 5);
    assert.equal(result.usage.totalTokens, 18);
    assert.equal(result.usage.cost, 0.002);
    assert.ok(readFileSync(log, "utf8").includes('"prompt"'));
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("extension dialogs are auto-cancelled so the run cannot hang", async () => {
  const workspace = makeWorkspace();
  const { rpc, log } = rpcFor(workspace, { FAKE_PI_PROMPT_MODE: "ui" });
  try {
    const result = await rpc.promptAndSettle("confirm please", { timeoutMs: 2_000 });
    assert.equal(result.text, "FAKE-UI-CANCELLED");
    assert.ok(rpc.uiWarnings.some((warning) => warning.includes("Auto-cancelled")));
    assert.match(readFileSync(log, "utf8"), /"cancelled":true/);
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("provider errors surface as stopReason error instead of a clean answer", async () => {
  const workspace = makeWorkspace();
  const { rpc } = rpcFor(workspace, { FAKE_PI_PROMPT_MODE: "error" });
  try {
    const result = await rpc.promptAndSettle("fail", { timeoutMs: 2_000 });
    assert.equal(result.stopReason, "error");
    assert.equal(result.text, "");
    assert.equal(result.assistantMessages.at(-1)?.errorMessage, "fake provider error");
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("timeout sends abort and rejects instead of leaving a run alive", async () => {
  const workspace = makeWorkspace();
  const { rpc, log } = rpcFor(workspace, { FAKE_PI_PROMPT_MODE: "abort" });
  try {
    await assert.rejects(
      rpc.promptAndSettle("never finishes", { timeoutMs: 100 }),
      (error) => isRteamError(error) && error.code === "RPC_TIMEOUT",
    );
    const entries = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.ok(entries.some((entry) => entry.command === "abort"));
    await rpc.close();
    assert.equal(rpc.closed, true);
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("a missing pi command surfaces as an RPC failure", async () => {
  const workspace = makeWorkspace();
  const recruited = recruitTestEmployee(workspace);
  const rpc = new RpcProcess({
    workspaceRoot: workspace.root,
    companyDir: join(workspace.root, ".rteam"),
    employeeName: "alice",
    employeeDir: recruited.employee.employeeDir,
    sessionFile: recruited.sessionFile,
    tools: ["rteam"],
    piCommand: [join(workspace.root, "does-not-exist")],
  });
  try {
    await assert.rejects(rpc.getState(), (error) => isRteamError(error) && error.code === "RPC_SPAWN_FAILED" || error.code === "RPC_EXITED");
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
  assert.equal(existsSync(join(workspace.root, "does-not-exist")), false);
});

test("extension notify messages surface as uiWarnings for headless callers", async () => {
  const workspace = makeWorkspace();
  const { rpc } = rpcFor(workspace, { FAKE_PI_PROMPT_MODE: "notify" });
  try {
    await rpc.promptAndSettle("apply behaviour", { timeoutMs: 2_000 });
    assert.ok(
      rpc.uiWarnings.some((warning) => warning.includes("fake extension warning")),
      `expected notify in uiWarnings, got ${JSON.stringify(rpc.uiWarnings)}`,
    );
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("onEvent receives the child's delta events without changing the run", async () => {
  const workspace = makeWorkspace("rteam-rpc-onevent-");
  const recruited = recruitTestEmployee(workspace);
  const seen: string[] = [];
  const deltas: string[] = [];
  const rpc = new RpcProcess({
    workspaceRoot: workspace.root,
    companyDir: join(workspace.root, ".rteam"),
    employeeName: "alice",
    employeeDir: recruited.employee.employeeDir,
    sessionFile: recruited.sessionFile,
    tools: ["read", "rteam"],
    piCommand: [process.execPath, FAKE_PI],
    env: { FAKE_PI_PROGRESS: "text", FAKE_PI_PROGRESS_STEP: "5", FAKE_PI_REPLY: "DONE" },
    commandTimeoutMs: 10_000,
    onEvent: (event) => {
      seen.push(event.type);
      const inner = event.assistantMessageEvent;
      if (typeof inner === "object" && inner !== null && (inner as { type?: string }).type === "text_delta") {
        deltas.push(String((inner as { delta?: string }).delta));
      }
    },
  });
  try {
    const run = await rpc.promptAndSettle("go", { timeoutMs: 20_000 });
    assert.equal(run.stopReason, "stop");
    // `message_update` is delta-only: the deltas arrive individually.
    assert.deepEqual(deltas, ["Working ", "on the parser"]);
    assert.ok(seen.includes("tool_execution_start") === false, "the text script has no tool events");
    assert.ok(seen.includes("message_end"));
    assert.ok(seen.includes("agent_settled"));
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});

test("a throwing onEvent callback is isolated from the run and the result", async () => {
  const workspace = makeWorkspace("rteam-rpc-onevent-throws-");
  const recruited = recruitTestEmployee(workspace);
  const rpc = new RpcProcess({
    workspaceRoot: workspace.root,
    companyDir: join(workspace.root, ".rteam"),
    employeeName: "alice",
    employeeDir: recruited.employee.employeeDir,
    sessionFile: recruited.sessionFile,
    tools: ["read", "rteam"],
    piCommand: [process.execPath, FAKE_PI],
    env: { FAKE_PI_PROGRESS: "stream", FAKE_PI_PROGRESS_STEP: "3", FAKE_PI_REPLY: "STILL-OK" },
    commandTimeoutMs: 10_000,
    onEvent: () => {
      throw new Error("progress exploded");
    },
  });
  try {
    const run = await rpc.promptAndSettle("go", { timeoutMs: 20_000 });
    assert.equal(run.stopReason, "stop");
    assert.equal(run.text, "STILL-OK");
    assert.ok(
      rpc.eventCallbackErrors.length > 0,
      "the failure is recorded for diagnostics",
    );
    // ...but it never turns into a uiWarning that would surface in a result.
    assert.equal(
      rpc.uiWarnings.some((warning) => warning.includes("progress exploded")),
      false,
      JSON.stringify(rpc.uiWarnings),
    );
  } finally {
    await rpc.close();
    workspace.cleanup();
  }
});
