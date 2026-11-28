import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Runs the TypeScript CLI directly so rename is covered without a compiled dist.
const TSX = resolve("node_modules/tsx/dist/cli.mjs");
const CLI = resolve("src/cli.ts");

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
  assert.equal(result.error, undefined, String(result.error));
  return result;
}

function makeCompany(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  const init = run(root, ["init"]);
  assert.equal(init.status, 0, init.stderr);
  return { root, globalAgentDir };
}

function recruit(root: string, name: string, globalAgentDir: string, extra: string[] = []) {
  const result = run(root, ["recruit", name, "--global-agent-dir", globalAgentDir, ...extra]);
  assert.equal(result.status, 0, result.stderr);
}

function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

test("CLI rename moves an idle employee, prints a summary and keeps sessions byte-identical", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-rename-");
  try {
    recruit(root, "alice", globalAgentDir, ["--description", "first employee"]);
    const sessionPath = join(root, ".rteam", "employees", "alice", "sessions", "gen-0001.jsonl");
    const before = sha(sessionPath);
    const settingsBefore = readFileSync(join(root, ".rteam", "employees", "alice", "settings.json"), "utf8");

    const result = run(root, ["rename", "alice", "carol"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Renamed alice -> carol/);
    assert.match(result.stdout, /Directory: .*employees\/carol/);

    assert.equal(existsSync(join(root, ".rteam", "employees", "alice")), false);
    const movedSession = join(root, ".rteam", "employees", "carol", "sessions", "gen-0001.jsonl");
    assert.equal(sha(movedSession), before);
    assert.equal(readFileSync(join(root, ".rteam", "employees", "carol", "settings.json"), "utf8"), settingsBefore);

    const listed = run(root, ["list"]);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /^carol\tyes\t1\t1\tfirst employee$/m);
    assert.equal(/^alice\t/m.test(listed.stdout), false);

    // Old name is gone (no alias) and the new name is fully usable.
    const oldShow = run(root, ["show", "alice"]);
    assert.equal(oldShow.status, 1);
    assert.match(oldShow.stderr, /Employee "alice" does not exist/);
    const newShow = run(root, ["show", "carol"]);
    assert.equal(newShow.status, 0, newShow.stderr);
    assert.match(newShow.stdout, /Name: carol/);
    assert.match(newShow.stdout, /Total cost: \$0\.0000/);

    // The old lock scope stays behind as a tombstone.
    assert.equal(existsSync(join(root, ".rteam", "locks", "alice")), true);
    assert.equal(existsSync(join(root, ".rteam", "locks", "carol")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI rename --json reports the shape and rejects conflicts", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-rename-json-");
  try {
    recruit(root, "alice", globalAgentDir);
    recruit(root, "bob", globalAgentDir);

    const conflict = run(root, ["rename", "alice", "bob"]);
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /already exists/);

    const result = run(root, ["rename", "alice", "carol", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as {
      oldName: string;
      newName: string;
      employeeDir: string;
      active: boolean;
      generations: number;
      changed: string[];
      warnings: unknown[];
    };
    assert.equal(parsed.oldName, "alice");
    assert.equal(parsed.newName, "carol");
    assert.match(parsed.employeeDir, /employees\/carol$/);
    assert.equal(parsed.active, true);
    assert.equal(parsed.generations, 1);
    assert.deepEqual(parsed.changed, ["directory", "employee.json", "agent-extension"]);
    assert.deepEqual(parsed.warnings, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI rename refuses a busy employee immediately", async () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-rename-busy-");
  const { createEmployeeLock } = await import("../src/lock.js");
  const lock = createEmployeeLock(join(root, ".rteam"), "alice");
  try {
    recruit(root, "alice", globalAgentDir);
    const handle = await lock.acquire({ timeoutMs: 2_000 });
    try {
      const started = Date.now();
      const result = run(root, ["rename", "alice", "carol"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /is busy; rename only runs while it is idle/);
      assert.ok(Date.now() - started < 10_000);
      assert.equal(existsSync(join(root, ".rteam", "employees", "alice")), true);
      assert.equal(existsSync(join(root, ".rteam", "employees", "carol")), false);
    } finally {
      await handle.release();
    }
    const after = run(root, ["rename", "alice", "carol"]);
    assert.equal(after.status, 0, after.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI rename validates arguments and documents --lock-timeout", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-rename-args-");
  try {
    recruit(root, "alice", globalAgentDir);

    const help = run(root, ["rename", "--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--lock-timeout/);

    const missing = run(root, ["rename", "alice"]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /Missing new employee name/);

    const same = run(root, ["rename", "alice", "alice"]);
    assert.equal(same.status, 1);
    assert.match(same.stderr, /must differ/);

    const bad = run(root, ["rename", "alice", "Bad Name"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Invalid employee name/);

    const locked = run(root, ["rename", "alice", "carol", "--lock-timeout", "2"]);
    assert.equal(locked.status, 0, locked.stderr);
    assert.deepEqual(readdirSync(join(root, ".rteam", "employees")).sort(), ["carol"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
