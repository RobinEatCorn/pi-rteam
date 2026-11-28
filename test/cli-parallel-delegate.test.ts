import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Runs the TypeScript CLI directly so the parallel delegate path is covered
// without depending on a compiled build.
const TSX = resolve("node_modules/tsx/dist/cli.mjs");
const CLI = resolve("src/cli.ts");
const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function makeRoot(prefix: string): { root: string; globalAgentDir: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  return { root, globalAgentDir };
}

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, ...env },
  });
}

function recruit(root: string, globalAgentDir: string, names: string[]): void {
  const result = run(root, ["init"]);
  assert.equal(result.status, 0, result.stderr);
  for (const name of names) {
    const recruited = run(root, ["recruit", name, "--global-agent-dir", globalAgentDir]);
    assert.equal(recruited.status, 0, recruited.stderr);
  }
}

test("CLI delegate runs multiple targets in parallel and prints them in order", () => {
  const { root, globalAgentDir } = makeRoot("rteam-cli-parallel-");
  try {
    recruit(root, globalAgentDir, ["alice", "bob", "carol"]);
    const env = {
      RTEAM_PI_BIN: FAKE_PI,
      FAKE_PI_PROMPT_MODE: "slow",
      FAKE_PI_PROMPT_DELAY: "900",
      FAKE_PI_REPLY: "CLI-PARALLEL-OK",
    };

    // Baseline: the same CLI invocation with a single target.
    const baselineStarted = Date.now();
    const baseline = run(root, ["delegate", "alice", "--task", "hi"], env);
    const baselineMs = Date.now() - baselineStarted;
    assert.equal(baseline.status, 0, baseline.stderr);

    const started = Date.now();
    const result = run(root, ["delegate", "alice", "bob", "carol", "--task", "hi"], env);
    const elapsed = Date.now() - started;

    assert.equal(result.status, 0, result.stderr);
    for (const name of ["alice", "bob", "carol"]) {
      assert.match(result.stdout, new RegExp(`--- ${name} \\(generation \\d+\\) ---`));
    }
    // Output keeps the requested target order.
    const order = ["alice", "bob", "carol"].map((name) => result.stdout.indexOf(`--- ${name} `));
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    // Three 900 ms runs finish in roughly one run's time, not three times that.
    assert.ok(
      elapsed < baselineMs * 2,
      `expected parallel execution (single target ${baselineMs}ms, three targets ${elapsed}ms)`,
    );
    const textBlocks = result.stdout.split("CLI-PARALLEL-OK").length - 1;
    assert.equal(textBlocks, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI delegate isolates a failing target and exits non-zero", () => {
  const { root, globalAgentDir } = makeRoot("rteam-cli-parallel-fail-");
  try {
    recruit(root, globalAgentDir, ["alice", "bob"]);
    const env = { RTEAM_PI_BIN: FAKE_PI, FAKE_PI_REPLY: "STILL-RAN" };

    const result = run(root, ["delegate", "alice", "ghost", "bob", "--task", "hi"], env);

    assert.equal(result.status, 1);
    // Both real targets still completed and printed their text.
    assert.match(result.stdout, /--- alice \(generation \d+\) ---/);
    assert.match(result.stdout, /--- bob \(generation \d+\) ---/);
    assert.equal(result.stdout.split("STILL-RAN").length - 1, 2);
    assert.match(result.stderr, /ghost: .*does not exist/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI delegate --json keeps input order with per-target errors", () => {
  const { root, globalAgentDir } = makeRoot("rteam-cli-parallel-json-");
  try {
    recruit(root, globalAgentDir, ["alice"]);
    const env = { RTEAM_PI_BIN: FAKE_PI, FAKE_PI_REPLY: "JSON-OK" };

    const result = run(root, ["delegate", "alice", "ghost", "--task", "hi", "--json"], env);
    assert.equal(result.status, 1);
    const parsed = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    assert.deepEqual(parsed.map((entry) => entry.target), ["alice", "ghost"]);
    assert.equal((parsed[0]?.result as { text?: string } | undefined)?.text, "JSON-OK");
    assert.match(String(parsed[1]?.error), /does not exist/);
    assert.equal(parsed[1]?.code, "EMPLOYEE_NOT_FOUND");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI management commands default to a 30s lock timeout and accept --lock-timeout", () => {
  const { root, globalAgentDir } = makeRoot("rteam-cli-lock-timeout-");
  try {
    recruit(root, globalAgentDir, ["alice"]);

    // Usage text advertises the option for every management command.
    for (const [command, extra] of [
      ["recruit", ["bob"]],
      ["update", ["alice"]],
      ["fire", ["alice"]],
    ] as const) {
      const help = run(root, [command, ...extra, "--help"]);
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /--lock-timeout/, `${command} usage must mention --lock-timeout`);
    }

    const updated = run(root, ["update", "alice", "--description", "cli", "--lock-timeout", "5"]);
    assert.equal(updated.status, 0, updated.stderr);
    assert.match(updated.stdout, /Updated alice/);

    const fired = run(root, ["fire", "alice", "--lock-timeout", "5"]);
    assert.equal(fired.status, 0, fired.stderr);
    assert.match(fired.stdout, /Fired alice/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
