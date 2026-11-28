import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { delegateMany, type TaskRunnerOptions } from "../src/runtime.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function options(env: NodeJS.ProcessEnv, extra: Partial<TaskRunnerOptions> = {}): TaskRunnerOptions {
  return {
    piCommand: [process.execPath, FAKE_PI],
    env,
    timeoutMs: 60_000,
    ...extra,
  };
}

function slowEnv(reply: string, delayMs: number): NodeJS.ProcessEnv {
  return {
    FAKE_PI_PROMPT_MODE: "slow",
    FAKE_PI_PROMPT_DELAY: String(delayMs),
    FAKE_PI_REPLY: reply,
  };
}

function startRecords(log: string): Array<Record<string, unknown>> {
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === "start");
}

test("delegateMany runs different employees in parallel and keeps input order", async () => {
  const workspace = makeWorkspace("rteam-parallel-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    recruitTestEmployee(workspace, "carol");

    const started = Date.now();
    const results = await delegateMany(
      workspace.root,
      ["alice", "bob", "carol"],
      { task: "hi" },
      options(slowEnv("PARALLEL", 900)),
    );
    const elapsed = Date.now() - started;

    assert.deepEqual(results.map((entry) => entry.target), ["alice", "bob", "carol"]);
    for (const entry of results) {
      assert.equal(entry.error, undefined, entry.error);
      assert.equal(entry.result?.text, "PARALLEL");
    }
    // Serial would be >= 3 * 900 ms; three concurrent runs finish in about one.
    assert.ok(elapsed < 2_300, `expected parallel execution, took ${elapsed}ms`);
  } finally {
    workspace.cleanup();
  }
});

test("delegateMany serializes repeated targets through the employee lock", async () => {
  const workspace = makeWorkspace("rteam-parallel-same-");
  try {
    recruitTestEmployee(workspace, "alice");

    const started = Date.now();
    const results = await delegateMany(
      workspace.root,
      ["alice", "alice"],
      { task: "hi" },
      options(slowEnv("SAME", 700)),
    );
    const elapsed = Date.now() - started;

    assert.equal(results.length, 2);
    for (const entry of results) {
      assert.equal(entry.error, undefined, entry.error);
      assert.equal(entry.result?.text, "SAME");
    }
    // The employee FIFO lock keeps the two runs apart: peak concurrency is 1.
    assert.ok(elapsed >= 1_400, `expected serialized execution, took ${elapsed}ms`);
  } finally {
    workspace.cleanup();
  }
});

test("delegateMany keeps successful targets when another target fails", async () => {
  const workspace = makeWorkspace("rteam-parallel-partial-");
  try {
    recruitTestEmployee(workspace, "alice");

    const results = await delegateMany(
      workspace.root,
      ["alice", "ghost"],
      { task: "hi" },
      options({ FAKE_PI_REPLY: "OK-FIRST" }),
    );

    assert.equal(results.length, 2);
    assert.equal(results[0]?.target, "alice");
    assert.equal(results[0]?.error, undefined);
    assert.equal(results[0]?.result?.text, "OK-FIRST");
    assert.equal(results[1]?.target, "ghost");
    assert.match(String(results[1]?.error), /does not exist/);
    assert.equal(results[1]?.code, "EMPLOYEE_NOT_FOUND");
    assert.equal(results[1]?.result, undefined);
  } finally {
    workspace.cleanup();
  }
});

test("delegateMany writes the delegation chain into every child process", async () => {
  const workspace = makeWorkspace("rteam-parallel-chain-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const log = resolve(workspace.root, "pi.log");

    // No chain: the child still gets an explicit empty value, never an inherited one.
    let results = await delegateMany(workspace.root, ["alice", "bob"], { task: "hi" }, options({
      FAKE_PI_REPLY: "NO-CHAIN",
      FAKE_PI_LOG: log,
    }));
    assert.equal(results.every((entry) => entry.error === undefined), true);
    for (const record of startRecords(log)) assert.equal(record.delegationChain, "");

    // With ancestors: propagated verbatim to each child.
    const chainedLog = resolve(workspace.root, "pi-chain.log");
    results = await delegateMany(workspace.root, ["alice", "bob"], { task: "hi" }, options({
      FAKE_PI_REPLY: "CHAIN",
      FAKE_PI_LOG: chainedLog,
    }, { delegationChain: ["lead", "alice"] }));
    assert.equal(results.every((entry) => entry.error === undefined), true);
    const records = startRecords(chainedLog);
    assert.equal(records.length, 2);
    for (const record of records) assert.equal(record.delegationChain, "lead,alice");
  } finally {
    workspace.cleanup();
  }
});

test("each parallel run gets its own chain and process, so status stays isolated", async () => {
  const workspace = makeWorkspace("rteam-parallel-isolated-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const log = resolve(workspace.root, "pi.log");
    const results = await delegateMany(workspace.root, ["alice", "bob"], { task: "hi" }, options({
      FAKE_PI_REPLY: "ISO",
      FAKE_PI_LOG: log,
    }, { delegationChain: ["alice"] }));
    assert.equal(results.every((entry) => entry.error === undefined), true);
    const records = startRecords(log);
    assert.equal(records.length, 2);
    // Two separate pi processes with the same parent chain, not a shared value.
    assert.equal(new Set(records.map((record) => record.agentDir)).size, 2);
  } finally {
    workspace.cleanup();
  }
});
