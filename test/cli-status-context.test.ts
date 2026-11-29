import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { formatContext } from "../src/cli.js";

const TSX = resolve("node_modules/tsx/dist/cli.mjs");
const CLI = resolve("src/cli.ts");
const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, RTEAM_PI_BIN: FAKE_PI, ...env },
  });
  assert.equal(result.error, undefined, String(result.error));
  return result;
}

// One company for the whole file: every assertion only varies the fake-pi env,
// so sharing it keeps this file cheap inside the parallel test run.
let root: string | undefined;
function company(): string {
  if (root !== undefined) return root;
  root = mkdtempSync(join(tmpdir(), "rteam-cli-context-"));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  assert.equal(run(root, ["init"]).status, 0);
  const recruited = run(root, ["recruit", "alice", "--global-agent-dir", globalAgentDir]);
  assert.equal(recruited.status, 0, recruited.stderr);
  return root;
}

after(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

function contextCell(env: NodeJS.ProcessEnv): { cell: string; stderr: string } {
  const result = run(company(), ["status", "alice"], env);
  assert.equal(result.status, 0, result.stderr);
  const row = (result.stdout.trim().split("\n")[1] ?? "").split("\t");
  assert.equal(row[0], "alice");
  // NAME ACTIVE BUSY GEN MODEL THINKING CONFIG COST CONTEXT ACTIVITY
  return { cell: String(row[8]), stderr: result.stderr };
}

function statusJson(env: NodeJS.ProcessEnv): { status: Record<string, unknown>; stdout: string; stderr: string } {
  const result = run(company(), ["status", "alice", "--json"], env);
  assert.equal(result.status, 0, result.stderr);
  const status = (JSON.parse(result.stdout) as Array<{ status: Record<string, unknown> }>)[0]?.status ?? {};
  return { status, stdout: result.stdout, stderr: result.stderr };
}

test("formatContext only formats finite percentages", () => {
  assert.equal(formatContext(undefined), "-");
  assert.equal(formatContext({}), "-");
  assert.equal(formatContext({ percent: undefined }), "-");
  assert.equal(formatContext({ percent: null }), "-");
  assert.equal(formatContext({ percent: Number.NaN }), "-");
  assert.equal(formatContext({ percent: Number.POSITIVE_INFINITY }), "-");
  assert.equal(formatContext({ percent: Number.NEGATIVE_INFINITY }), "-");
  assert.equal(formatContext({ percent: 0 }), "0%");
  assert.equal(formatContext({ percent: 1.8 }), "1.8%");
  assert.equal(formatContext({ percent: 6.1809 }), "6.1809%");
});

test("status CONTEXT shows a percentage, a real 0% and '-', never 'null%'", () => {
  assert.equal(contextCell({}).cell, "1.8%");

  const zero = contextCell({ FAKE_PI_CONTEXT_USAGE: "zero" });
  assert.equal(zero.cell, "0%");

  const unknown = contextCell({ FAKE_PI_CONTEXT_USAGE: "null" });
  assert.equal(unknown.cell, "-");
  assert.equal(unknown.cell.includes("null"), false);

  const missing = contextCell({
    FAKE_PI_CONTEXT_USAGE: "missing",
    FAKE_PI_CONTEXT_WINDOW: "missing",
  });
  assert.equal(missing.cell, "-");
});

test("status --json preserves null/0/missing and exposes the fallback window", () => {
  assert.deepEqual(statusJson({}).status.contextUsage, { tokens: 18, contextWindow: 1000, percent: 1.8 });
  assert.deepEqual(statusJson({ FAKE_PI_CONTEXT_USAGE: "zero" }).status.contextUsage, {
    tokens: 0,
    contextWindow: 1000,
    percent: 0,
  });
  assert.deepEqual(statusJson({ FAKE_PI_CONTEXT_USAGE: "null" }).status.contextUsage, {
    tokens: null,
    contextWindow: 1000,
    percent: null,
  });

  const missing = statusJson({ FAKE_PI_CONTEXT_USAGE: "missing", FAKE_PI_CONTEXT_WINDOW: "missing" }).status;
  assert.equal("contextUsage" in missing, false);
  assert.equal(missing.error, undefined);
  const warnings = missing.contextWarnings as Array<{ code: string; message: string }>;
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.code, "model-context-window-missing");

  const fallback = statusJson({ FAKE_PI_CONTEXT_USAGE: "missing", FAKE_PI_CONTEXT_WINDOW: "200000" }).status;
  assert.deepEqual(fallback.contextUsage, { contextWindow: 200000 });
});

test("status --json keeps stdout machine-parseable and prints each warning once on stderr", () => {
  const { status, stdout, stderr } = statusJson({
    FAKE_PI_CONTEXT_USAGE: "missing",
    FAKE_PI_CONTEXT_WINDOW: "missing",
  });
  const warnings = status.contextWarnings as Array<{ code: string }>;
  assert.equal(warnings[0]?.code, "model-context-window-missing");
  const occurrences = stderr.split("model-context-window-missing").length - 1;
  assert.equal(occurrences, 1, `warning must be written exactly once, got ${occurrences}`);
  // The structured code may appear inside the JSON; a human warning line may not.
  assert.equal(
    stdout.split("\n").some((line) => line.startsWith("rteam: warning:")),
    false,
    "no warning lines on stdout",
  );
});

test("status --json with a failed RPC probe has an error but no context warning", () => {
  for (const failMode of ["get_state", "get_session_stats"]) {
    const { status, stderr } = statusJson({
      FAKE_PI_RPC_FAIL: failMode,
      FAKE_PI_CONTEXT_USAGE: "missing",
      FAKE_PI_CONTEXT_WINDOW: "missing",
    });
    assert.match(String(status.error), /pi RPC command ".+" failed/);
    assert.equal("contextUsage" in status, false);
    assert.equal("contextWarnings" in status, false, `${failMode}: no metadata blame on probe failure`);
    assert.equal(stderr.includes("model-context-window-missing"), false);
  }
});

test("status prints the context warning on stderr without failing", () => {
  const { cell, stderr } = contextCell({
    FAKE_PI_CONTEXT_USAGE: "missing",
    FAKE_PI_CONTEXT_WINDOW: "missing",
    FAKE_PI_PROVIDER: "litellm",
    FAKE_PI_MODEL: "litellm-no-window",
  });
  assert.equal(cell, "-");
  assert.match(stderr, /model-context-window-missing/);
  assert.match(stderr, /does not declare contextWindow/);
});
