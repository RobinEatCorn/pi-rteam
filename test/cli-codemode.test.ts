import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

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

function makeCompany() {
  const root = mkdtempSync(join(tmpdir(), "rteam-cli-codemode-"));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  assert.equal(run(root, ["init"]).status, 0);
  return { root, globalAgentDir };
}

function employeePath(root: string, name: string, part: string): string {
  return join(root, ".rteam", "employees", name, part);
}

function showTools(root: string, name: string): string[] {
  const result = run(root, ["show", name, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const shown = JSON.parse(result.stdout) as { allowlist: { tools: string[] } };
  return shown.allowlist.tools;
}

test("recruit defaults to the pi tools plus codemode; legacy employees are untouched", () => {
  const { root, globalAgentDir } = makeCompany();
  try {
    let result = run(root, ["recruit", "newbie", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);

    // settings.json carries the new default; employee.json tools stay neutral.
    const settings = JSON.parse(readFileSync(employeePath(root, "newbie", "settings.json"), "utf8")) as {
      defaultTools: string[];
    };
    assert.deepEqual(settings.defaultTools, ["read", "bash", "edit", "write", "codemode"]);
    const tools = JSON.parse(readFileSync(employeePath(root, "newbie", "employee.json"), "utf8")) as {
      tools: { allow: string[]; deny: string[]; extensions: string[] };
    };
    assert.deepEqual(tools.tools, { allow: [], deny: [], extensions: ["rteam"] });
    assert.deepEqual(showTools(root, "newbie"), ["read", "bash", "edit", "write", "codemode", "rteam"]);

    // No tool-unknown warnings: codemode is a known built-in extension tool.
    const shown = run(root, ["show", "newbie", "--json"]);
    const parsed = JSON.parse(shown.stdout) as { allowlist: { warnings: Array<{ code: string }> } };
    assert.deepEqual(parsed.allowlist.warnings, []);

    // Human output lists codemode too.
    result = run(root, ["show", "newbie"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Tools: read, bash, edit, write, codemode, rteam$/m);

    // A pre-existing employee keeps its 4-tool settings: never backfilled.
    result = run(root, ["recruit", "oldie", "--global-agent-dir", globalAgentDir]);
    assert.equal(result.status, 0, result.stderr);
    const oldieSettingsPath = employeePath(root, "oldie", "settings.json");
    const oldieSettings = JSON.parse(readFileSync(oldieSettingsPath, "utf8")) as Record<string, unknown>;
    oldieSettings.defaultTools = ["read", "bash", "edit", "write"];
    writeFileSync(oldieSettingsPath, `${JSON.stringify(oldieSettings, null, 2)}\n`, "utf8");
    assert.deepEqual(showTools(root, "oldie"), ["read", "bash", "edit", "write", "rteam"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--tool-deny codemode disables it and --tool-allow codemode opts a legacy employee in", () => {
  const { root, globalAgentDir } = makeCompany();
  try {
    assert.equal(run(root, ["recruit", "newbie", "--global-agent-dir", globalAgentDir]).status, 0);
    assert.equal(run(root, ["recruit", "oldie", "--global-agent-dir", globalAgentDir]).status, 0);
    const oldieSettingsPath = employeePath(root, "oldie", "settings.json");
    const oldieSettings = JSON.parse(readFileSync(oldieSettingsPath, "utf8")) as Record<string, unknown>;
    oldieSettings.defaultTools = ["read", "bash", "edit", "write"];
    writeFileSync(oldieSettingsPath, `${JSON.stringify(oldieSettings, null, 2)}\n`, "utf8");

    // Deny removes codemode from the effective allowlist but leaves settings alone.
    const denied = run(root, ["update", "newbie", "--tool-deny", "codemode"]);
    assert.equal(denied.status, 0, denied.stderr);
    assert.deepEqual(showTools(root, "newbie"), ["read", "bash", "edit", "write", "rteam"]);
    const settingsAfterDeny = JSON.parse(readFileSync(employeePath(root, "newbie", "settings.json"), "utf8")) as {
      defaultTools: string[];
    };
    assert.ok(settingsAfterDeny.defaultTools.includes("codemode"));

    // Opt a legacy employee in without touching its settings.json.
    const allowed = run(root, ["update", "oldie", "--tool-allow", "codemode"]);
    assert.equal(allowed.status, 0, allowed.stderr);
    assert.deepEqual(showTools(root, "oldie"), ["read", "bash", "edit", "write", "rteam", "codemode"]);
    const oldieAfter = JSON.parse(readFileSync(oldieSettingsPath, "utf8")) as { defaultTools: string[] };
    assert.deepEqual(oldieAfter.defaultTools, ["read", "bash", "edit", "write"]);

    // An explicit defaultTools override still wins: nothing injects codemode.
    const explicit = run(root, ["update", "oldie", "--setting", 'defaultTools=["read"]']);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.deepEqual(showTools(root, "oldie"), ["read", "rteam", "codemode"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
