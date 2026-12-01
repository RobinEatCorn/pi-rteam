import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import { loadEmployee } from "../src/employee.js";
import { inspectSessionFile, readSessionHeader } from "../src/generation.js";
import {
  DEFAULT_EMPLOYEE_TOOL_NAMES,
  agentExtensionIdentity,
  defaultEmployeeSettings,
  ensureRteamAgentExtension,
  neutralToolDefaults,
  recruitEmployee,
} from "../src/scaffold.js";
import { computeToolAllowlist } from "../src/tools.js";
import { makeWorkspace, readJson, readText, recruitTestEmployee } from "./helpers.js";

test("recruit creates a complete pi agentDir profile", () => {
  const workspace = makeWorkspace();
  try {
    const result = recruitTestEmployee(workspace);
    const employee = loadEmployee(workspace.root, "alice");
    const dir = employee.employeeDir;

    for (const path of [
      "AGENTS.md",
      "settings.json",
      "employee.json",
      "sessions",
      "sessions/gen-0001.jsonl",
      "skills",
      "extensions",
      "extensions/rteam-agent.ts",
      "auth.json",
      "models.json",
    ]) {
      assert.ok(existsSync(join(dir, path)), `${path} should exist`);
    }
    assert.equal(employee.metadata.name, "alice");
    assert.equal(employee.metadata.active, true);
    assert.equal(employee.metadata.generation.current, 1);
    assert.equal(employee.metadata.generation.currentFile, "sessions/gen-0001.jsonl");
    assert.equal(employee.metadata.permissions.delegate, true);
    assert.equal(employee.metadata.permissions.compactOthers, false);
    assert.equal(employee.metadata.permissions.manage, false);
    assert.deepEqual(employee.metadata.tools, { allow: [], deny: [], extensions: ["rteam"] });
    assert.ok(readText(join(dir, "AGENTS.md")).includes("alice"));
    // The generated profile explains the default prohibition and the manage
    // exception without promising anything (the permission lives in employee.json).
    const agents = readText(join(dir, "AGENTS.md"));
    assert.match(agents, /Do not modify `\.rteam\/` directly unless your `manage` permission allows it/);
    assert.match(agents, /rteam update --permission manage=true/);
    assert.match(agents, /this file grants\s+nothing/);
    const extension = readText(join(dir, "extensions", "rteam-agent.ts"));
    assert.match(extension, /@rteam-generated/);
    assert.match(extension, /createRteamAgentExtension/);
    assert.match(extension, /"employee": "alice"/);
    assert.match(extension, /"companyDir":/);
    assert.deepEqual(readJson(join(dir, "settings.json")).defaultTools, [
      "read",
      "bash",
      "edit",
      "write",
      "codemode",
    ]);
    // codemode is a pi built-in extension tool, not an rteam-declared extension.
    assert.deepEqual(employee.metadata.tools.extensions, ["rteam"]);
    assert.equal(readJson(join(dir, "settings.json")).compaction !== undefined, true);
    assert.equal((readJson(join(dir, "settings.json")).compaction as { enabled: boolean }).enabled, false);
    assert.ok(lstatSync(join(dir, "auth.json")).isSymbolicLink());
    assert.ok(lstatSync(join(dir, "models.json")).isSymbolicLink());
    assert.equal(result.resources.find((entry) => entry.resource === "auth.json")?.status, "symlink");
    assert.equal(result.sessionFile, join(dir, "sessions", "gen-0001.jsonl"));
    assert.equal(employee.warnings.length, 0);
  } finally {
    workspace.cleanup();
  }
});

test("initial session is a valid v3 header with the workspace cwd", () => {
  const workspace = makeWorkspace();
  try {
    const result = recruitTestEmployee(workspace);
    const header = readSessionHeader(result.sessionFile);
    assert.equal(header.type, "session");
    assert.equal(header.version, 3);
    assert.equal(header.cwd, workspace.root);
    const inspection = inspectSessionFile(result.sessionFile);
    assert.equal(inspection.entries.length, 0);
    assert.equal(inspection.invalidLines, 0);
  } finally {
    workspace.cleanup();
  }
});

test("recruit rejects duplicate and invalid employee names", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    assert.throws(
      () => recruitTestEmployee(workspace, "alice"),
      (error) => isRteamError(error) && error.code === "EMPLOYEE_ALREADY_EXISTS",
    );
    for (const name of ["Alice", "../alice", "alice smith", "-alice", ""]) {
      assert.throws(
        () => recruitTestEmployee(workspace, name),
        (error) => isRteamError(error) && error.code === "INVALID_NAME",
      );
    }
  } finally {
    workspace.cleanup();
  }
});

test("recruit installs skills through a temp directory and leaves no temp files", () => {
  const workspace = makeWorkspace();
  try {
    const source = join(workspace.root, "source-skill");
    mkdirSync(join(source, "references"), { recursive: true });
    writeFileSync(join(source, "SKILL.md"), "# Skill\n", "utf8");
    writeFileSync(join(source, "references", "note.txt"), "note\n", "utf8");
    const result = recruitTestEmployee(workspace, "bob", {
      skills: [{ sourceDir: source, name: "demo" }],
    });
    const skillDir = join(result.employee.employeeDir, "skills", "demo");
    assert.ok(existsSync(join(skillDir, "SKILL.md")));
    assert.ok(existsSync(join(skillDir, "references", "note.txt")));
    const entries = readdirSync(join(result.employee.employeeDir, "skills"));
    assert.equal(entries.some((entry) => entry.startsWith(".tmp-")), false);
  } finally {
    workspace.cleanup();
  }
});

test("rteam-agent wrapper refresh leaves a custom extension untouched", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const extension = join(recruited.employee.employeeDir, "extensions", "rteam-agent.ts");
    writeFileSync(extension, "// custom extension\nexport default function () {}\n", "utf8");
    const result = ensureRteamAgentExtension(agentExtensionIdentity(workspace.root, "alice"));
    assert.equal(result.written, false);
    assert.equal(result.skippedCustom, true);
    assert.match(readText(extension), /custom extension/);
  } finally {
    workspace.cleanup();
  }
});

test("missing global credentials produce warnings instead of failing recruit", () => {
  const workspace = makeWorkspace();
  try {
    const result = recruitEmployee(
      { name: "carol" },
      {
        workspaceRoot: workspace.root,
        globalAgentDir: join(workspace.root, "no-such-profile"),
        now: new Date("2026-01-02T03:04:05.000Z"),
      },
    );
    assert.equal(result.resources.every((entry) => entry.status === "missing"), true);
    assert.ok(result.warnings.some((entry) => entry.code === "resource-missing"));
    assert.ok(existsSync(result.sessionFile));
  } finally {
    workspace.cleanup();
  }
});

test("recruit refuses an unsupported settings value", () => {
  const workspace = makeWorkspace();
  try {
    assert.throws(
      () => recruitTestEmployee(workspace, "dave", { settings: [] as unknown as Record<string, unknown> }),
      (error) => isRteamError(error) && error.code === "INVALID_INPUT",
    );
    assert.equal(existsSync(join(workspace.root, ".rteam", "employees", "dave")), false);
  } finally {
    workspace.cleanup();
  }
});

test("recruit writes defaultThinkingLevel only when thinking is provided", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice", { thinking: "xhigh" });
    const aliceSettings = readJson(join(loadEmployee(workspace.root, "alice").employeeDir, "settings.json"));
    assert.equal(aliceSettings.defaultThinkingLevel, "xhigh");

    recruitTestEmployee(workspace, "bob");
    const bobSettings = readJson(join(loadEmployee(workspace.root, "bob").employeeDir, "settings.json"));
    assert.equal("defaultThinkingLevel" in bobSettings, false);

    assert.throws(
      () => recruitTestEmployee(workspace, "carol", { thinking: "banana" as never }),
      (error) => isRteamError(error) && error.code === "INVALID_INPUT",
    );
  } finally {
    workspace.cleanup();
  }
});

test("new employees default to the pi tools plus codemode; the neutral baseline stays at four", () => {
  assert.deepEqual([...DEFAULT_EMPLOYEE_TOOL_NAMES], ["read", "bash", "edit", "write", "codemode"]);
  assert.deepEqual([...neutralToolDefaults], ["read", "bash", "edit", "write"]);

  const settings = defaultEmployeeSettings();
  assert.deepEqual(settings.defaultTools, ["read", "bash", "edit", "write", "codemode"]);
  // The default settings object is a fresh copy: mutating it must not leak.
  (settings.defaultTools as string[]).push("grep");
  assert.deepEqual(defaultEmployeeSettings().defaultTools, ["read", "bash", "edit", "write", "codemode"]);

  const allowlist = computeToolAllowlist({
    settings,
    employeeTools: { allow: [], deny: [], extensions: ["rteam"] },
  });
  assert.deepEqual(allowlist.tools, ["read", "bash", "edit", "write", "codemode", "grep", "rteam"]);
  assert.equal(allowlist.warnings.some((entry) => entry.code === "tool-unknown"), false);
});
