import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createEmployeeLock, employeeLockDir } from "../src/lock.js";
import { makeWorkspace } from "./helpers.js";

function companyDir(root: string): string {
  return join(root, ".rteam");
}

function tickets(root: string, name: string): string[] {
  const queueDir = join(employeeLockDir(companyDir(root), name), "queue");
  if (!existsSync(queueDir)) return [];
  return readdirSync(queueDir).filter((entry) => entry.endsWith(".ticket"));
}

const delay = (ms: number) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

/** Start a separate process that holds the lock until `holdMs` elapsed. */
async function startHolder(root: string, name: string, holdMs: number): Promise<{ exit: Promise<void> }> {
  const scriptPath = join(root, `holder-${name}.mts`);
  const readyPath = join(root, `holder-${name}-ready`);
  writeFileSync(
    scriptPath,
    [
      `import { writeFileSync } from "node:fs";`,
      `import { createEmployeeLock } from ${JSON.stringify(pathToFileURL(resolve("src/lock.ts")).href)};`,
      "const lock = createEmployeeLock(process.argv[2], process.argv[3]);",
      "const handle = await lock.acquire({ timeoutMs: 20000 });",
      "writeFileSync(process.argv[5], String(handle.owner.pid));",
      "await new Promise((r) => setTimeout(r, Number(process.argv[4])));",
      "await handle.release();",
      "",
    ].join("\n"),
    "utf8",
  );
  const tsx = resolve("node_modules/tsx/dist/cli.mjs");
  const child = spawn(process.execPath, [tsx, scriptPath, companyDir(root), name, String(holdMs), readyPath], {
    stdio: "ignore",
  });
  const exited = new Promise<void>((resolvePromise) => child.once("exit", () => resolvePromise()));
  for (let attempt = 0; attempt < 200 && !existsSync(readyPath); attempt += 1) await delay(25);
  assert.equal(existsSync(readyPath), true, "holder never acquired the lock");
  return { exit: exited };
}

test("tryAcquire takes an idle scope and leaves it clean after release", async () => {
  const workspace = makeWorkspace("rteam-try-idle-");
  try {
    const first = createEmployeeLock(companyDir(workspace.root), "alice");
    const handle = await first.tryAcquire();
    assert.ok(handle, "an idle scope must be acquired");
    assert.equal(handle.owner.employee, "alice");
    assert.equal(tickets(workspace.root, "alice").length, 1);
    await handle.release();
    assert.equal(tickets(workspace.root, "alice").length, 0);
    assert.equal(existsSync(join(employeeLockDir(companyDir(workspace.root), "alice"), "held")), false);

    // A second one-shot attempt on the now-free scope succeeds again.
    const second = createEmployeeLock(companyDir(workspace.root), "alice");
    const again = await second.tryAcquire();
    assert.ok(again);
    await again.release();
  } finally {
    workspace.cleanup();
  }
});

test("tryAcquire returns undefined immediately while another process holds the lock", async () => {
  const workspace = makeWorkspace("rteam-try-held-");
  try {
    const holder = await startHolder(workspace.root, "alice", 1_500);
    const before = tickets(workspace.root, "alice").length;
    const lock = createEmployeeLock(companyDir(workspace.root), "alice");
    const started = Date.now();
    const handle = await lock.tryAcquire();
    const elapsed = Date.now() - started;
    assert.equal(handle, undefined);
    assert.ok(elapsed < 1_000, `tryAcquire must not wait (took ${elapsed}ms)`);
    // Our own ticket was cleaned up; only the holder's ticket remains.
    assert.equal(tickets(workspace.root, "alice").length, before);
    await holder.exit;
    const after = await lock.tryAcquire({ timeoutMs: 1_000 });
    assert.ok(after, "the scope must be free once the holder released it");
    await after.release();
  } finally {
    workspace.cleanup();
  }
});

test("tryAcquire refuses when a live waiter is already queued ahead", async () => {
  const workspace = makeWorkspace("rteam-try-queued-");
  try {
    const holder = await startHolder(workspace.root, "alice", 1_200);
    // A queued waiter with no timeout: it must keep its ticket untouched.
    const waiter = createEmployeeLock(companyDir(workspace.root), "alice");
    const waiterPromise = waiter.acquire({ timeoutMs: 10_000 });
    for (let attempt = 0; attempt < 100 && tickets(workspace.root, "alice").length < 2; attempt += 1) await delay(25);
    assert.equal(tickets(workspace.root, "alice").length, 2);

    const lock = createEmployeeLock(companyDir(workspace.root), "alice");
    const handle = await lock.tryAcquire();
    assert.equal(handle, undefined);
    assert.equal(tickets(workspace.root, "alice").length, 2, "the queued waiter's ticket must survive");

    const waiterHandle = await waiterPromise;
    await waiterHandle.release();
    await holder.exit;
  } finally {
    workspace.cleanup();
  }
});

test("tryAcquire with staleMs 0 recovers a dead owner and dead tickets", async () => {
  const workspace = makeWorkspace("rteam-try-stale-");
  try {
    const lockDir = employeeLockDir(companyDir(workspace.root), "alice");
    const dead = 999_999;
    // Fabricate what a SIGKILLed delegate leaves behind.
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(lockDir, "held"), { recursive: true });
    mkdirSync(join(lockDir, "queue"), { recursive: true });
    writeFileSync(
      join(lockDir, "held", "owner.json"),
      JSON.stringify({
        employee: "alice",
        pid: dead,
        host: (await import("node:os")).hostname(),
        ticket: "000000000000000000000001-999999-deadbeef.ticket",
        startedAt: new Date().toISOString(),
      }),
      "utf8",
    );
    writeFileSync(
      join(lockDir, "queue", "000000000000000000000001-999999-deadbeef.ticket"),
      JSON.stringify({ employee: "alice", pid: dead, host: (await import("node:os")).hostname(), createdAt: Date.now() }),
      "utf8",
    );

    const lock = createEmployeeLock(companyDir(workspace.root), "alice");
    const handle = await lock.tryAcquire({ staleMs: 0 });
    assert.ok(handle, "a dead owner must not block tryAcquire(staleMs: 0)");
    await handle.release();
    assert.deepEqual(tickets(workspace.root, "alice"), []);
  } finally {
    workspace.cleanup();
  }
});

test("tryAcquire respects an aborted signal and creates no ticket", async () => {
  const workspace = makeWorkspace("rteam-try-abort-");
  try {
    const lock = createEmployeeLock(companyDir(workspace.root), "alice");
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      lock.tryAcquire({ signal: controller.signal }),
      (error: { code?: string }) => error.code === "TASK_ABORTED",
    );
    assert.deepEqual(tickets(workspace.root, "alice"), []);
  } finally {
    workspace.cleanup();
  }
});
