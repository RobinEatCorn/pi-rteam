import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  fireEmployeeLocked,
  recruitEmployeeLocked,
  updateEmployeeLocked,
} from "../src/management.js";
import { delegateEmployee } from "../src/runtime.js";
import { createCompanyLock, createEmployeeLock, companyLockDir, employeeLockDir } from "../src/lock.js";
import { loadEmployee } from "../src/employee.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function companyDir(root: string): string {
  return join(root, ".rteam");
}

function metadata(root: string, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, ".rteam", "employees", name, "employee.json"), "utf8")) as Record<string, unknown>;
}

const delay = (ms: number) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

test("company lock lives in its own scope and never collides with an employee", async () => {
  const workspace = makeWorkspace("rteam-mgmt-scope-");
  try {
    recruitTestEmployee(workspace, "alice");
    assert.equal(companyLockDir(companyDir(workspace.root)).endsWith(join("locks", ".company")), true);
    // A company lock and an employee lock are independent.
    const company = createCompanyLock(companyDir(workspace.root));
    const employee = createEmployeeLock(companyDir(workspace.root), "alice");
    const companyHandle = await company.acquire({ timeoutMs: 2_000 });
    const employeeHandle = await employee.acquire({ timeoutMs: 2_000 });
    assert.equal(companyHandle.owner.employee, ".company");
    assert.equal(employeeHandle.owner.employee, "alice");
    await employeeHandle.release();
    await companyHandle.release();
  } finally {
    workspace.cleanup();
  }
});

test("update waits for a running delegate, then applies on the reloaded employee", async () => {
  const workspace = makeWorkspace("rteam-mgmt-update-");
  try {
    const recruited = recruitTestEmployee(workspace, "alice");
    const order: string[] = [];
    const run = delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_PROMPT_MODE: "slow", FAKE_PI_PROMPT_DELAY: "1200", FAKE_PI_REPLY: "SLOW-DONE" },
      timeoutMs: 20_000,
    });
    await delay(400);
    order.push("delegate-started");
    const updated = await updateEmployeeLocked(workspace.root, "alice", { description: "after-run" }, {
      lockTimeoutMs: 10_000,
    });
    order.push("update-done");
    const delegated = await run;
    order.push("delegate-done");
    assert.equal(delegated.text, "SLOW-DONE");
    assert.equal(updated.employee.metadata.description, "after-run");
    assert.deepEqual(order, ["delegate-started", "update-done", "delegate-done"]);
    assert.equal(existsSync(employeeLockDir(companyDir(workspace.root), "alice")), true);
    assert.equal(existsSync(join(recruited.employee.employeeDir, "sessions", "gen-0001.jsonl")), true);
  } finally {
    workspace.cleanup();
  }
});

test("fire marks inactive only after the running delegate released the employee lock", async () => {
  const workspace = makeWorkspace("rteam-mgmt-fire-");
  try {
    recruitTestEmployee(workspace, "alice");
    const run = delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_PROMPT_MODE: "slow", FAKE_PI_PROMPT_DELAY: "1000", FAKE_PI_REPLY: "OK" },
      timeoutMs: 20_000,
    });
    await delay(300);
    const fired = await fireEmployeeLocked(workspace.root, "alice", {}, { lockTimeoutMs: 10_000 });
    assert.equal(fired.active, false);
    assert.equal(fired.purged, false);
    assert.equal((await run).text, "OK");
    assert.equal(metadata(workspace.root, "alice").active, false);
  } finally {
    workspace.cleanup();
  }
});

test("fire --purge waits for the run, keeps the lock scope, and deletes only afterwards", async () => {
  const workspace = makeWorkspace("rteam-mgmt-purge-");
  try {
    const recruited = recruitTestEmployee(workspace, "alice");
    const run = delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_PROMPT_MODE: "slow", FAKE_PI_PROMPT_DELAY: "1200", FAKE_PI_REPLY: "PURGE-SAFE" },
      timeoutMs: 20_000,
    });
    await delay(400);
    const purged = await fireEmployeeLocked(
      workspace.root,
      "alice",
      { purge: true, confirmPurge: true },
      { lockTimeoutMs: 10_000 },
    );
    assert.equal(purged.purged, true);
    // The run finished *before* the directory was removed, and its text survived.
    assert.equal((await run).text, "PURGE-SAFE");
    assert.equal(existsSync(recruited.employee.employeeDir), false);
    // The lock scope stays: purge removes the employee, not the locks tree.
    assert.equal(existsSync(employeeLockDir(companyDir(workspace.root), "alice")), true);
  } finally {
    workspace.cleanup();
  }
});

test("purge timeout fails before anything is deleted", async () => {
  const workspace = makeWorkspace("rteam-mgmt-purge-timeout-");
  try {
    const recruited = recruitTestEmployee(workspace, "alice");
    const handle = await createEmployeeLock(companyDir(workspace.root), "alice").acquire({ timeoutMs: 2_000 });
    try {
      await assert.rejects(
        fireEmployeeLocked(workspace.root, "alice", { purge: true, confirmPurge: true }, { lockTimeoutMs: 300 }),
        (error: { code?: string }) => error.code === "LOCK_TIMEOUT",
      );
      // Nothing was marked inactive and nothing was deleted.
      assert.equal(existsSync(recruited.employee.employeeDir), true);
      assert.equal(metadata(workspace.root, "alice").active, true);
      assert.equal(existsSync(join(recruited.employee.employeeDir, "sessions")), true);
    } finally {
      await handle.release();
    }
  } finally {
    workspace.cleanup();
  }
});

test("update timeout leaves the employee untouched", async () => {
  const workspace = makeWorkspace("rteam-mgmt-update-timeout-");
  try {
    recruitTestEmployee(workspace, "alice", { description: "before" });
    const handle = await createEmployeeLock(companyDir(workspace.root), "alice").acquire({ timeoutMs: 2_000 });
    try {
      await assert.rejects(
        updateEmployeeLocked(workspace.root, "alice", { description: "after" }, { lockTimeoutMs: 250 }),
        (error: { code?: string }) => error.code === "LOCK_TIMEOUT",
      );
      assert.equal(metadata(workspace.root, "alice").description, "before");
    } finally {
      await handle.release();
    }
  } finally {
    workspace.cleanup();
  }
});

test("fire releases the company lock when marking inactive fails", async () => {
  const workspace = makeWorkspace("rteam-mgmt-fire-error-");
  try {
    recruitTestEmployee(workspace, "alice");
    // An invalid clock makes the first fireEmployee write throw after both
    // locks were acquired. The wrapper must still release company + employee.
    await assert.rejects(
      fireEmployeeLocked(workspace.root, "alice", {}, {
        lockTimeoutMs: 2_000,
        now: new Date(Number.NaN),
      }),
    );
    const company = createCompanyLock(companyDir(workspace.root));
    const employee = createEmployeeLock(companyDir(workspace.root), "alice");
    const companyHandle = await company.acquire({ timeoutMs: 1_000 });
    try {
      const employeeHandle = await employee.acquire({ timeoutMs: 1_000 });
      await employeeHandle.release();
    } finally {
      await companyHandle.release();
    }
  } finally {
    workspace.cleanup();
  }
});

test("recruit holds the company lock so management mutations serialize", async () => {
  const workspace = makeWorkspace("rteam-mgmt-recruit-");
  try {
    const company = createCompanyLock(companyDir(workspace.root));
    const handle = await company.acquire({ timeoutMs: 2_000 });
    try {
      await assert.rejects(
        recruitEmployeeLocked({ name: "bob" }, {
          workspaceRoot: workspace.root,
          globalAgentDir: workspace.globalAgentDir,
          lockTimeoutMs: 250,
        }),
        (error: { code?: string }) => error.code === "LOCK_TIMEOUT",
      );
      assert.equal(existsSync(join(workspace.root, ".rteam", "employees", "bob")), false);
    } finally {
      await handle.release();
    }
    const recruited = await recruitEmployeeLocked({ name: "bob" }, {
      workspaceRoot: workspace.root,
      globalAgentDir: workspace.globalAgentDir,
      lockTimeoutMs: 5_000,
    });
    assert.equal(recruited.employee.metadata.name, "bob");
  } finally {
    workspace.cleanup();
  }
});

test("a delegate queued behind fire observes the inactive employee", async () => {
  const workspace = makeWorkspace("rteam-mgmt-queued-");
  try {
    recruitTestEmployee(workspace, "alice");
    const company = companyDir(workspace.root);

    // A separate process holds the employee lock so the queue order is
    // deterministic: fire takes the next ticket, the delegate the one after it.
    const holderPath = join(workspace.root, "holder.mts");
    const readyPath = join(workspace.root, "holder-ready");
    writeFileSync(
      holderPath,
      [
        `import { writeFileSync } from "node:fs";`,
        `import { createEmployeeLock } from ${JSON.stringify(pathToFileURL(resolve("src/lock.ts")).href)};`,
        "const lock = createEmployeeLock(process.argv[2], process.argv[3]);",
        "const handle = await lock.acquire({ timeoutMs: 20_000 });",
        "writeFileSync(process.argv[5], String(handle.owner.pid));",
        "await new Promise((r) => setTimeout(r, Number(process.argv[4])));",
        "await handle.release();",
        "",
      ].join("\n"),
      "utf8",
    );
    const tsx = resolve("node_modules/tsx/dist/cli.mjs");
    const holder = spawn(process.execPath, [tsx, holderPath, company, "alice", "1500", readyPath], {
      stdio: "ignore",
    });
    const exited = new Promise<void>((resolvePromise) => holder.once("exit", () => resolvePromise()));
    // Wait until the holder really owns the lock, so fire and the delegate queue
    // behind it (and not in front of it).
    for (let attempt = 0; attempt < 200 && !existsSync(readyPath); attempt += 1) await delay(50);
    assert.equal(existsSync(readyPath), true, "holder never acquired the lock");

    const fired = fireEmployeeLocked(workspace.root, "alice", {}, { lockTimeoutMs: 20_000 });
    await delay(300);
    const queued = delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_REPLY: "SHOULD-NOT-RUN" },
      timeoutMs: 10_000,
      lockTimeoutMs: 20_000,
    });

    assert.equal((await fired).active, false);
    await exited;
    await assert.rejects(queued, (error: { code?: string }) => error.code === "EMPLOYEE_INACTIVE");
    assert.equal(loadEmployee(workspace.root, "alice").metadata.active, false);
  } finally {
    workspace.cleanup();
  }
});
