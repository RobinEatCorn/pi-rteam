import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createCompanyLock, createEmployeeLock } from "../src/lock.js";

// Runs the TypeScript CLI directly so clone is covered without a compiled dist.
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

function employeeDir(root: string, name: string): string {
  return join(root, ".rteam", "employees", name);
}

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

test("CLI clone copies configuration, creates a fresh generation and prints a summary", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir, [
      "--description", "source employee",
      "--model", "deepseek/deepseek-v4-pro",
      "--thinking", "high",
      "--permission", "manage=true",
    ]);
    // Source history and caches must not reach the clone.
    writeFileSync(join(employeeDir(root, "alice"), "sessions", "gen-0002.jsonl"), '{"type":"session"}\n', "utf8");
    writeFileSync(join(employeeDir(root, "alice"), "models-store.json"), "{}\n", "utf8");
    writeFileSync(join(employeeDir(root, "alice"), "trust.json"), "{}\n", "utf8");

    const result = run(root, ["clone", "alice", "bob", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Cloned alice -> bob/);
    assert.match(result.stdout, /Directory: .*employees\/bob/);
    assert.match(result.stdout, /Session: .*gen-0001\.jsonl \(generation 1\)/);
    assert.match(result.stdout, /Copied: description, permissions, tools, settings\.json, AGENTS\.md/);
    assert.match(result.stdout, /Not copied: models-store\.json, trust\.json/);
    // The copied manage permission is surfaced instead of being silent.
    assert.match(result.stderr, /manage/);

    const metadata = readJson(join(employeeDir(root, "bob"), "employee.json"));
    assert.equal(metadata.name, "bob");
    assert.equal(metadata.description, "source employee");
    assert.equal(metadata.active, true);
    assert.deepEqual(metadata.generation, {
      current: 1,
      currentFile: "sessions/gen-0001.jsonl",
      generations: [
        {
          index: 1,
          file: "sessions/gen-0001.jsonl",
          status: "current",
          createdAt: metadata.createdAt,
          parentFile: null,
          compactionId: null,
          reason: "initial",
        },
      ],
    });
    const settings = readJson(join(employeeDir(root, "bob"), "settings.json"));
    assert.equal(settings.defaultModel, "deepseek-v4-pro");
    assert.equal(settings.defaultThinkingLevel, "high");

    assert.deepEqual(readdirSync(join(employeeDir(root, "bob"), "sessions")), ["gen-0001.jsonl"]);
    assert.equal(existsSync(join(employeeDir(root, "bob"), "models-store.json")), false);
    assert.equal(existsSync(join(employeeDir(root, "bob"), "trust.json")), false);

    // The regenerated wrapper names the clone, not the source.
    const wrapper = readFileSync(join(employeeDir(root, "bob"), "extensions", "rteam-agent.ts"), "utf8");
    assert.match(wrapper, /"employee": "bob"/);
    assert.equal(wrapper.includes('"employee": "alice"'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI clone --json returns a machine-readable result", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir);
    const result = run(root, ["clone", "alice", "bob", "--global-agent-dir", globalAgentDir, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    assert.equal(parsed.source, "alice");
    assert.equal(parsed.name, "bob");
    assert.equal(parsed.generation, 1);
    assert.equal(parsed.employeeDir, employeeDir(root, "bob"));
    assert.match(String(parsed.sessionFile), /sessions\/gen-0001\.jsonl$/);
    assert.deepEqual(parsed.copied, ["description", "permissions", "tools", "settings.json", "AGENTS.md"]);
    assert.deepEqual(parsed.copiedExtensions, []);
    assert.deepEqual(parsed.excluded, []);
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(
      (parsed.resources as Array<Record<string, unknown>>).map((resource) => resource.status),
      ["symlink", "symlink"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI clone refuses conflicts, missing sources and custom wrappers without creating anything", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir);
    recruit(root, "bob", globalAgentDir);

    const conflict = run(root, ["clone", "alice", "bob"]);
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /already exists/);

    const missing = run(root, ["clone", "nobody", "carol"]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /does not exist/);

    const same = run(root, ["clone", "alice", "alice"]);
    assert.equal(same.status, 1);
    assert.match(same.stderr, /different name/);

    writeFileSync(join(employeeDir(root, "alice"), "extensions", "rteam-agent.ts"), "export default {};\n", "utf8");
    const custom = run(root, ["clone", "alice", "carol"]);
    assert.equal(custom.status, 1);
    assert.match(custom.stderr, /is custom/);
    assert.match(custom.stderr, /hint: .*regenerate/);
    assert.equal(existsSync(employeeDir(root, "carol")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI clone fails fast when the source is busy", async () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir);
    const lock = createEmployeeLock(join(root, ".rteam"), "alice");
    const handle = await lock.acquire({ timeoutMs: 2000 });
    try {
      const result = run(root, ["clone", "alice", "bob"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /is busy; clone only runs while it is idle/);
      assert.match(result.stderr, /hint: Wait for the running task/);
      assert.equal(existsSync(employeeDir(root, "bob")), false);
    } finally {
      await handle.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI clone --lock-timeout gives up when the company lock is held", async () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir);
    const company = createCompanyLock(join(root, ".rteam"));
    const handle = await company.acquire({ timeoutMs: 2000 });
    try {
      const result = run(root, ["clone", "alice", "bob", "--lock-timeout", "1"]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /LOCK_TIMEOUT|Timed out|timeout/i);
      assert.equal(existsSync(employeeDir(root, "bob")), false);
    } finally {
      await handle.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI clone --with-extensions copies extension files and honours overrides", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir, ["--description", "source employee"]);
    writeFileSync(join(employeeDir(root, "alice"), "extensions", "custom-tool.ts"), "export default 1;\n", "utf8");
    const agentsFile = join(root, "AGENTS-clone.md");
    writeFileSync(agentsFile, "# bob\n\nClone instructions.\n", "utf8");

    const result = run(root, [
      "clone", "alice", "bob",
      "--global-agent-dir", globalAgentDir,
      "--with-extensions",
      "--description", "clone employee",
      "--permission", "delegate=false",
      "--setting", "defaultThinkingLevel=\"low\"",
      "--agents", agentsFile,
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(join(employeeDir(root, "bob"), "extensions", "custom-tool.ts"), "utf8"),
      "export default 1;\n",
    );
    assert.equal(readFileSync(join(employeeDir(root, "bob"), "AGENTS.md"), "utf8"), "# bob\n\nClone instructions.\n");
    const metadata = readJson(join(employeeDir(root, "bob"), "employee.json"));
    assert.equal(metadata.description, "clone employee");
    assert.equal((metadata.permissions as Record<string, boolean>).delegate, false);
    assert.equal(readJson(join(employeeDir(root, "bob"), "settings.json")).defaultThinkingLevel, "low");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI clone usage errors exit with code 2 and print the usage", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cli-clone-");
  try {
    recruit(root, "alice", globalAgentDir);
    const help = run(root, ["clone", "--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage: rteam clone <source> <new>/);
    assert.match(help.stdout, /--with-extensions/);

    const tooFew = run(root, ["clone", "alice"]);
    assert.equal(tooFew.status, 2);
    assert.match(tooFew.stderr, /Missing new employee name/);

    const tooMany = run(root, ["clone", "alice", "bob", "carol"]);
    assert.equal(tooMany.status, 2);
    assert.match(tooMany.stderr, /Unexpected argument: carol/);

    const topLevelHelp = run(root, ["--help"]);
    assert.equal(topLevelHelp.status, 0);
    assert.match(topLevelHelp.stdout, /clone <source> <new>/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
