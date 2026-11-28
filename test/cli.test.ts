import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const CLI = resolve("dist/cli.js");

function run(cwd: string, args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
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
