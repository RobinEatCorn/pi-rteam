import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Runs the TypeScript CLI directly (not dist/cli.js) so thinking flags are
// covered without depending on a compiled build.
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

function readEmployeeSettings(root: string, name: string): Record<string, unknown> {
  const path = join(root, ".rteam", "employees", name, "settings.json");
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

test("CLI --thinking / --clear-thinking write and clear defaultThinkingLevel", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-thinking-"));
  try {
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");

    let result = run(root, ["init"]);
    assert.equal(result.status, 0, result.stderr);

    result = run(root, [
      "recruit",
      "alice",
      "--model",
      "test/model",
      "--thinking",
      "high",
      "--global-agent-dir",
      globalAgentDir,
    ]);
    assert.equal(result.status, 0, result.stderr);
    let settings = readEmployeeSettings(root, "alice");
    assert.equal(settings.defaultThinkingLevel, "high");
    assert.equal(settings.defaultProvider, "test");

    // recruit without --thinking leaves pi's own default resolution alone.
    result = run(root, ["recruit", "bob", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal("defaultThinkingLevel" in readEmployeeSettings(root, "bob"), false);

    // show surfaces the configured values (text + --json).
    result = run(root, ["show", "alice"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Configured model: test\/model/);
    assert.match(result.stdout, /Configured thinking: high/);

    result = run(root, ["show", "alice", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const shown = JSON.parse(result.stdout) as {
      employee: { settings: Record<string, unknown> };
      configured: { model?: string; thinking?: string };
    };
    assert.equal(shown.configured.model, "test/model");
    assert.equal(shown.configured.thinking, "high");
    assert.equal(shown.employee.settings.defaultThinkingLevel, "high");

    result = run(root, ["update", "alice", "--thinking", "max"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Changed: .*thinking/);
    assert.match(result.stdout, /applies on the next chat\/RPC start/);
    assert.match(result.stderr, /model\/thinking/);

    // A non-behaviour update must not print the "next start" hint.
    result = run(root, ["update", "alice", "--description", "no behaviour change"]);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /applies on the next chat\/RPC start/);
    assert.equal(readEmployeeSettings(root, "alice").defaultThinkingLevel, "max");

    result = run(root, ["update", "alice", "--clear-thinking"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal("defaultThinkingLevel" in readEmployeeSettings(root, "alice"), false);

    // model and thinking flags are independent and can be combined.
    result = run(root, ["update", "alice", "--thinking", "low", "--clear-model"]);
    assert.equal(result.status, 0, result.stderr);
    settings = readEmployeeSettings(root, "alice");
    assert.equal(settings.defaultThinkingLevel, "low");
    assert.equal("defaultModel" in settings, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI rejects invalid thinking values and conflicting flags", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-thinking-bad-"));
  try {
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
    let result = run(root, ["init"]);
    assert.equal(result.status, 0, result.stderr);
    result = run(root, ["recruit", "alice", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);

    result = run(root, ["update", "alice", "--thinking", "banana"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid thinking level "banana"/);
    assert.equal("defaultThinkingLevel" in readEmployeeSettings(root, "alice"), false);

    result = run(root, ["update", "alice", "--thinking", "low", "--clear-thinking"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Use either --thinking or --clear-thinking, not both/);

    result = run(root, ["update", "alice", "--setting", "defaultThinkingLevel=banana"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid settings\.defaultThinkingLevel/);
    assert.equal("defaultThinkingLevel" in readEmployeeSettings(root, "alice"), false);

    result = run(root, ["recruit", "bob", "--thinking", "banana", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid thinking level "banana"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("status shows actual THINKING plus configured model/thinking and stays read-only", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-status-"));
  try {
    const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");
    const log = join(root, "status.log");
    const env = { RTEAM_PI_BIN: FAKE_PI, FAKE_PI_LOG: log };
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");

    let result = run(root, ["init"]);
    assert.equal(result.status, 0, result.stderr);
    result = run(root, [
      "recruit",
      "alice",
      "--model",
      "p/m",
      "--thinking",
      "high",
      "--global-agent-dir",
      globalAgentDir,
    ]);
    assert.equal(result.status, 0, result.stderr);

    // --json: actual thinking plus configured values (additive fields).
    result = run(root, ["status", "alice", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const statuses = JSON.parse(result.stdout) as Array<{
      status: {
        model: string;
        thinking?: string;
        configuredModel?: string;
        configuredThinking?: string;
      };
    }>;
    assert.equal(statuses[0]?.status.model, "fake/fake-model");
    assert.equal(statuses[0]?.status.thinking, "off");
    assert.equal(statuses[0]?.status.configuredModel, "p/m");
    assert.equal(statuses[0]?.status.configuredThinking, "high");

    // Human table: THINKING column sits right after MODEL.
    result = run(root, ["status", "alice"], env);
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines[0], "NAME\tACTIVE\tBUSY\tGEN\tMODEL\tTHINKING\tCONFIG\tCOST\tCONTEXT\tACTIVITY");
    const row = (lines[1] ?? "").split("\t");
    assert.equal(row[0], "alice");
    assert.equal(row[4], "fake/fake-model");
    assert.equal(row[5], "off");
    // CONFIG flags configured values that differ from the actual session values.
    assert.equal(row[6], "model=p/m, thinking=high");

    // status must not enable behaviour application nor pass behaviour flags.
    const starts = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "start");
    assert.ok(starts.length >= 2);
    for (const start of starts) {
      assert.equal(start.applyBehavior, "0");
      const args = (start.args ?? []) as string[];
      assert.equal(args.includes("--model"), false);
      assert.equal(args.includes("--thinking"), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("status CONFIG is '-' when the configured values match the actual session", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-config-match-"));
  try {
    const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");
    const env = { RTEAM_PI_BIN: FAKE_PI, FAKE_PI_LOG: join(root, "status.log") };
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
    assert.equal(run(root, ["init"]).status, 0);

    // fake-pi reports provider "fake" / model "fake-model" and thinking "off".
    // Both a matching configuration and a thinking-only mismatch are covered.
    let result = run(root, ["recruit", "bob", "--model", "fake/fake-model", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);
    result = run(root, ["recruit", "carol", "--model", "fake/fake-model", "--thinking", "high", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);

    result = run(root, ["status", "--all"], env);
    assert.equal(result.status, 0, result.stderr);
    const rows = result.stdout.trim().split("\n").slice(1).map((line) => line.split("\t"));
    const bob = rows.find((row) => row[0] === "bob");
    const carol = rows.find((row) => row[0] === "carol");
    assert.ok(bob && carol);
    assert.equal(bob[6], "-");
    // Only the thinking level differs, so the marker mentions just thinking.
    assert.equal(carol[6], "thinking=high");
    assert.equal(carol[5], "off");

    // --json keeps the same fields (no new "pending"/CONFIG field).
    result = run(root, ["status", "carol", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const statuses = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    const status = statuses[0]?.status as Record<string, unknown>;
    assert.equal(status.thinking, "off");
    assert.equal(status.configuredThinking, "high");
    assert.equal("config" in status, false);
    assert.equal("pending" in status, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
