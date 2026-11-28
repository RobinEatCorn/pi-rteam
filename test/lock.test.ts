import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import {
  createEmployeeLock,
  employeeLockDir,
  getLockStatus,
} from "../src/lock.js";

const WORKER = resolve("test/fixtures/lock-worker.mjs");

test("two in-process waiters are serialized FIFO", async () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-lock-"));
  try {
    const first = createEmployeeLock(root, "alice", { pollMs: 5, staleMs: 2_000 });
    const second = createEmployeeLock(root, "alice", { pollMs: 5, staleMs: 2_000 });
    const handle1 = await first.acquire();
    let acquired = false;
    const secondAcquire = second.acquire().then((handle) => {
      acquired = true;
      return handle;
    });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 80));
    assert.equal(acquired, false);
    await handle1.release();
    const handle2 = await secondAcquire;
    assert.equal(acquired, true);
    await handle2.release();
    assert.equal(getLockStatus(root, "alice").held, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("dead owners are recovered without preempting live processes", async () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-lock-stale-"));
  try {
    const dir = employeeLockDir(root, "alice");
    mkdirSync(join(dir, "queue"), { recursive: true });
    mkdirSync(join(dir, "held"), { recursive: true });
    const owner = {
      employee: "alice",
      pid: 999999,
      host: hostname(),
      ticket: "old.ticket",
      startedAt: new Date().toISOString(),
    };
    writeFileSync(join(dir, "held", "owner.json"), `${JSON.stringify(owner)}\n`);
    writeFileSync(join(dir, "queue", "old.ticket"), `${JSON.stringify({ ...owner, createdAt: Date.now() })}\n`);
    const status = getLockStatus(root, "alice");
    assert.equal(status.stale, true);
    assert.equal(status.held, false);

    const lock = createEmployeeLock(root, "alice", { pollMs: 5, staleMs: 2_000 });
    const handle = await lock.acquire();
    assert.equal(getLockStatus(root, "alice").held, true);
    await handle.release();
    assert.equal(existsSync(join(dir, "held")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lock timeout and abort clean up the ticket", async () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-lock-timeout-"));
  try {
    const first = createEmployeeLock(root, "alice", { pollMs: 5 });
    const handle = await first.acquire();
    const second = createEmployeeLock(root, "alice", { pollMs: 5 });
    await assert.rejects(
      second.acquire({ timeoutMs: 60 }),
      (error) => isRteamError(error) && error.code === "LOCK_TIMEOUT",
    );
    const controller = new AbortController();
    const third = createEmployeeLock(root, "alice", { pollMs: 5 });
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(
      third.acquire({ signal: controller.signal }),
      (error) => isRteamError(error) && error.code === "TASK_ABORTED",
    );
    await handle.release();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cross-process workers never overlap", async () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-lock-xproc-"));
  try {
    const log = join(root, "workers.jsonl");
    const workers = Array.from({ length: 4 }, (_, index) => {
      const id = `w${index + 1}`;
      return new Promise<void>((resolvePromise, rejectPromise) => {
        const child = spawn(process.execPath, [WORKER, root, "alice", log, "80", id], {
          stdio: ["ignore", "ignore", "pipe"],
        });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => { stderr += chunk; });
        child.on("error", rejectPromise);
        child.on("exit", (code) => {
          if (code === 0) resolvePromise();
          else rejectPromise(new Error(`worker ${id} exited ${code}: ${stderr}`));
        });
      });
    });
    await Promise.all(workers);
    const records = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { event: string; at: number });
    const intervals = new Map<string, { start?: number; end?: number }>();
    for (const record of records) {
      const interval = intervals.get(record.event === "start" ? record.id : record.id) ?? {};
      if (record.event === "start") interval.start = record.at;
      if (record.event === "end") interval.end = record.at;
      const key = (record as { id: string }).id;
      intervals.set(key, interval);
    }
    const spans = [...intervals.values()];
    assert.ok(spans.every((span) => span.start !== undefined && span.end !== undefined));
    for (let i = 0; i < spans.length; i += 1) {
      for (let j = i + 1; j < spans.length; j += 1) {
        const a = spans[i] as { start: number; end: number };
        const b = spans[j] as { start: number; end: number };
        assert.ok(a.end <= b.start || b.end <= a.start, `overlap: ${JSON.stringify({ a, b })}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
