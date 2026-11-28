import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const CLI = resolve("dist/cli.js");

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
  assert.equal(result.error, undefined, String(result.error));
  return result;
}

test("CLI admin flow: init -> recruit -> list/show/history -> update -> fire", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-test-"));
  try {
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");

    let result = run(root, ["init"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Initialized/);

    result = run(root, [
      "recruit",
      "alice",
      "--description",
      "neutral",
      "--model",
      "test/model",
      "--permission",
      "compact-others=true",
      "--tool-deny",
      "bash",
      "--global-agent-dir",
      globalAgentDir,
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Recruited alice/);

    result = run(root, ["list"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /alice\tyes\t1/);

    result = run(root, ["show", "alice", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const shown = JSON.parse(result.stdout) as {
      employee: { metadata: { permissions: { compactOthers: boolean } } };
      allowlist: { tools: string[] };
    };
    assert.equal(shown.employee.metadata.permissions.compactOthers, true);
    assert.ok(shown.allowlist.tools.includes("rteam"));
    assert.equal(shown.allowlist.tools.includes("bash"), false);

    result = run(root, ["history", "alice", "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const history = JSON.parse(result.stdout) as Array<{ record: { index: number }; valid: boolean }>;
    assert.equal(history.length, 1);
    assert.equal(history[0]?.record.index, 1);
    assert.equal(history[0]?.valid, true);

    result = run(root, ["update", "alice", "--permission", "manage=true", "--setting", "defaultThinkingLevel=high"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Updated alice/);
    assert.match(result.stderr, /cache:/);

    result = run(root, ["fire", "alice"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Fired alice/);

    result = run(root, ["list"]);
    assert.equal(result.stdout.trim(), "(no employees)");

    result = run(root, ["list", "--all"]);
    assert.match(result.stdout, /alice\tno/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI returns usage errors and does not crash on missing company", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-empty-"));
  try {
    let result = run(root, ["list"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No rteam company/);

    result = run(root, ["recruit"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Missing employee name/);

    result = run(root, ["nope"]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Unknown command/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI full loop with a fake pi: delegate, consult, compact, status, chat", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-runtime-"));
  const fakePi = resolve("test/fixtures/fake-pi.mjs");
  const log = join(root, "fake.log");
  const env = { RTEAM_PI_BIN: fakePi, FAKE_PI_LOG: log, FAKE_PI_REPLY: "CLI-FAKE-OK" };
  try {
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");

    let result = run(root, ["init"]);
    assert.equal(result.status, 0, result.stderr);
    result = run(root, ["recruit", "alice", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);

    result = run(root, ["delegate", "alice", "--task", "do the thing", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const delegated = JSON.parse(result.stdout) as Array<{ result: { text: string; restarts: number } }>;
    assert.equal(delegated[0]?.result.text, "CLI-FAKE-OK");
    assert.equal(delegated[0]?.result.restarts, 0);

    result = run(root, ["delegate", "alice", "--task", "x", "--max-generations", "0"], env);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Maximum generations must be a positive integer/);

    result = run(root, ["consult", "alice", "--question", "what now?", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const consulted = JSON.parse(result.stdout) as Array<{ result: { text: string } }>;
    assert.equal(consulted[0]?.result.text, "CLI-FAKE-OK");

    result = run(root, ["status", "alice", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const statuses = JSON.parse(result.stdout) as Array<{ status: { model: string; busy: boolean } }>;
    assert.equal(statuses[0]?.status.model, "fake/fake-model");
    assert.equal(statuses[0]?.status.busy, false);

    result = run(root, ["compact", "alice", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const compacted = JSON.parse(result.stdout) as { newGeneration: number };
    assert.equal(compacted.newGeneration, 2);

    result = run(root, ["history", "alice", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal((JSON.parse(result.stdout) as unknown[]).length, 2);

    const marker = join(root, "chat-marker");
    result = run(root, ["chat", "alice", "--max-restarts", "1", "--json"], {
      ...env,
      RTEAM_ALLOW_NON_TTY: "1",
      FAKE_PI_TUI_HANDOFF: "1",
      FAKE_PI_TUI_MARKER: marker,
    });
    assert.equal(result.status, 0, result.stderr);
    const chat = JSON.parse(result.stdout) as { restarts: number; generation: number };
    assert.equal(chat.restarts, 1);
    assert.equal(chat.generation, 3);

    result = run(root, ["history", "alice", "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal((JSON.parse(result.stdout) as unknown[]).length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI entrypoint works when invoked through a symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-link-"));
  const link = join(root, "rteam");
  try {
    symlinkSync(CLI, link);
    const result = spawnSync(link, ["--help"], { encoding: "utf8", timeout: 30_000 });
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage: rteam/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
