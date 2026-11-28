import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
    result = run(
      root,
      ["chat", "alice", "--max-restarts", "1", "--json", "--global-agent-dir", globalAgentDir],
      {
        ...env,
        RTEAM_ALLOW_NON_TTY: "1",
        FAKE_PI_TUI_HANDOFF: "1",
        FAKE_PI_TUI_MARKER: marker,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const chat = JSON.parse(result.stdout) as {
      restarts: number;
      generation: number;
      presentation: { mode: string; agentDir: string; resourceMode: string };
    };
    assert.equal(chat.restarts, 1);
    assert.equal(chat.generation, 3);
    assert.equal(chat.presentation.mode, "off");
    assert.equal(chat.presentation.resourceMode, "symlink");
    assert.equal(chat.presentation.agentDir, join(root, ".rteam", "employees", "alice"));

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

test("chat exposes presentation flags and reports the overlay in --json", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-presentation-"));
  const fakePi = resolve("test/fixtures/fake-pi.mjs");
  const log = join(root, "presentation.log");
  const env = { RTEAM_PI_BIN: fakePi, FAKE_PI_LOG: log, RTEAM_ALLOW_NON_TTY: "1" };
  try {
    const globalAgentDir = join(root, "global-agent");
    mkdirSync(globalAgentDir, { recursive: true });
    writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
    writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
    writeFileSync(
      join(globalAgentDir, "settings.json"),
      `${JSON.stringify({ tuiMode: "regular", theme: "probe", hideThinkingBlock: true })}\n`,
      "utf8",
    );

    let result = run(root, ["init"]);
    assert.equal(result.status, 0, result.stderr);
    result = run(root, ["recruit", "alice", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);

    result = run(root, ["chat", "--help"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--global-agent-dir <dir>/);
    assert.match(result.stdout, /--no-user-settings/);

    result = run(root, ["chat", "alice", "--json", "--global-agent-dir", globalAgentDir], env);
    assert.equal(result.status, 0, result.stderr);
    const chat = JSON.parse(result.stdout) as {
      presentation: { mode: string; agentDir: string; resourceMode: string };
    };
    assert.equal(chat.presentation.mode, "overlay");
    assert.equal(chat.presentation.resourceMode, "symlink");
    assert.match(chat.presentation.agentDir, /\.rteam\/runtime\/chat\/alice\/v1-[0-9a-f]{8}$/);

    result = run(
      root,
      ["chat", "alice", "--json", "--no-user-settings", "--global-agent-dir", globalAgentDir],
      env,
    );
    assert.equal(result.status, 0, result.stderr);
    const plain = JSON.parse(result.stdout) as { presentation: { mode: string; agentDir: string } };
    assert.equal(plain.presentation.mode, "off");
    assert.equal(plain.presentation.agentDir, join(root, ".rteam", "employees", "alice"));

    const starts = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "start" && entry.mode !== "rpc");
    assert.equal(starts.length, 2);
    assert.equal(starts[0]?.agentDir, chat.presentation.agentDir);
    assert.equal(starts[1]?.agentDir, plain.presentation.agentDir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
