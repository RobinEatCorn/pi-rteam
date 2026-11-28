import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const TSX = resolve("node_modules/tsx/dist/cli.mjs");
const CLI = resolve("src/cli.ts");
const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 90_000,
    env: { ...process.env, ...env },
  });
  assert.equal(result.error, undefined, String(result.error));
  return result;
}

function appendEntry(file: string, id: string, text: string): void {
  const entry = {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date().toISOString(),
    message: { role: "user", content: [{ type: "text", text }] },
  };
  writeFileSync(file, `${readFileSync(file, "utf8")}${JSON.stringify(entry)}\n`, "utf8");
}

/** Company with `alice` at generation 2 (gen-0001 archived) and `bob` at generation 1. */
function makeCompany() {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-consult-gen-"));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  assert.equal(run(root, ["init"]).status, 0);

  const env: NodeJS.ProcessEnv = { RTEAM_PI_BIN: FAKE_PI, FAKE_PI_REPLY: "CLI-GEN-OK" };
  assert.equal(run(root, ["recruit", "alice", "--global-agent-dir", globalAgentDir]).status, 0);
  assert.equal(run(root, ["recruit", "bob", "--global-agent-dir", globalAgentDir]).status, 0);

  const aliceDir = join(root, ".rteam", "employees", "alice");
  appendEntry(join(aliceDir, "sessions", "gen-0001.jsonl"), "gen1-marker", "ALICE-GEN1-MARKER");
  const compacted = run(root, ["compact", "alice", "--json"], env);
  assert.equal(compacted.status, 0, compacted.stderr);
  assert.equal((JSON.parse(compacted.stdout) as { newGeneration: number }).newGeneration, 2);

  // Per-generation markers so a snapshot proves which file was read.
  appendEntry(join(aliceDir, "sessions", "gen-0001.jsonl"), "gen1-archive", "ALICE-GEN1-ARCHIVED-MARKER");
  appendEntry(join(aliceDir, "sessions", "gen-0002.jsonl"), "gen2-only", "ALICE-GEN2-ONLY-MARKER");

  return { root, env, aliceDir };
}

function snapshotTexts(log: string): string[] {
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry.event === "start" && typeof entry.sessionText === "string")
    .map((entry) => String(entry.sessionText));
}

test("CLI consult --generation selects a specific generation and reports it", () => {
  const { root, env, aliceDir } = makeCompany();
  try {
    // Default: current generation.
    let log = join(root, "consult-default.log");
    let result = run(root, ["consult", "alice", "--question", "state?", "--json"], {
      ...env,
      FAKE_PI_LOG: log,
      FAKE_PI_ECHO_SESSION: "1",
    });
    assert.equal(result.status, 0, result.stderr);
    let payload = JSON.parse(result.stdout) as Array<{ result: { generation: number; text: string } }>;
    assert.equal(payload[0]?.result.generation, 2);
    assert.equal(payload[0]?.result.text, "CLI-GEN-OK");
    assert.match(snapshotTexts(log)[0] ?? "", /ALICE-GEN2-ONLY-MARKER/);

    // Explicit archived generation.
    log = join(root, "consult-gen1.log");
    result = run(root, ["consult", "alice", "--question", "state?", "--generation", "1", "--json"], {
      ...env,
      FAKE_PI_LOG: log,
      FAKE_PI_ECHO_SESSION: "1",
    });
    assert.equal(result.status, 0, result.stderr);
    payload = JSON.parse(result.stdout) as Array<{ result: { generation: number } }>;
    assert.equal(payload[0]?.result.generation, 1);
    const gen1Text = snapshotTexts(log)[0] ?? "";
    assert.match(gen1Text, /ALICE-GEN1-ARCHIVED-MARKER/);
    assert.equal(gen1Text.includes("ALICE-GEN2-ONLY-MARKER"), false);

    // Explicit current generation.
    result = run(root, ["consult", "alice", "--question", "state?", "--generation", "2", "--json"], {
      ...env,
      FAKE_PI_LOG: join(root, "consult-gen2.log"),
    });
    assert.equal(result.status, 0, result.stderr);
    payload = JSON.parse(result.stdout) as Array<{ result: { generation: number } }>;
    assert.equal(payload[0]?.result.generation, 2);

    // Human output names the consulted generation.
    result = run(root, ["consult", "alice", "--question", "state?", "--generation", "1"], env);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^--- alice \(generation 1\) ---$/m);
    assert.match(result.stdout, /^usage: /m);

    // Consult never writes the target files.
    assert.match(readFileSync(join(aliceDir, "sessions", "gen-0001.jsonl"), "utf8"), /ALICE-GEN1-ARCHIVED-MARKER/);
    assert.match(readFileSync(join(aliceDir, "sessions", "gen-0002.jsonl"), "utf8"), /ALICE-GEN2-ONLY-MARKER/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI consult rejects invalid generations as usage errors and missing ones as runtime errors", () => {
  const { root, env } = makeCompany();
  try {
    for (const value of ["0", "1.5", "abc"]) {
      const result = run(root, ["consult", "alice", "--question", "q", "--generation", value], env);
      assert.equal(result.status, 2, `--generation ${value} must be a usage error`);
      assert.match(result.stderr, /Generation must be a positive integer/);
    }
    // A dash-prefixed value is rejected by the arg parser itself (still exit 2).
    const negative = run(root, ["consult", "alice", "--question", "q", "--generation", "-2"], env);
    assert.equal(negative.status, 2);

    const missing = run(root, ["consult", "alice", "--question", "q", "--generation", "9"], env);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /alice: .*generation 9 does not exist/);

    // No path/session escape hatch was added.
    for (const flag of ["--session", "--path", "--file"]) {
      const escaped = run(root, ["consult", "alice", "--question", "q", flag, "sessions/gen-0001.jsonl"], env);
      assert.equal(escaped.status, 2, `${flag} must stay unknown`);
      assert.match(escaped.stderr, /Unknown option/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI consult --generation isolates per-target failures", () => {
  const { root, env } = makeCompany();
  try {
    // alice has generation 2, bob only generation 1.
    const result = run(root, ["consult", "alice", "bob", "--question", "state?", "--generation", "2"], {
      ...env,
      FAKE_PI_LOG: join(root, "consult-many.log"),
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^--- alice \(generation 2\) ---$/m);
    assert.match(result.stderr, /bob: .*generation 2 does not exist/);

    // The same index works for both when it exists.
    const both = run(root, ["consult", "alice", "bob", "--question", "state?", "--generation", "1", "--json"], env);
    assert.equal(both.status, 0, both.stderr);
    const payload = JSON.parse(both.stdout) as Array<{ target: string; result?: { generation: number } }>;
    assert.deepEqual(payload.map((entry) => [entry.target, entry.result?.generation]), [
      ["alice", 1],
      ["bob", 1],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
