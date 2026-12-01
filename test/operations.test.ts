import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import {
  getEmployeeDetails,
  getEmployeeHistory,
  listEmployees,
  loadEmployee,
  readEmployeePermissions,
} from "../src/employee.js";
import { writeFileAtomicSync } from "../src/fs-utils.js";
import { checkProtectedWrite } from "../src/guard.js";
import { fireEmployee, parseModelSpec, updateEmployee } from "../src/operations.js";
import { computeToolAllowlist } from "../src/tools.js";
import { makeWorkspace, readJson, recruitTestEmployee } from "./helpers.js";

function makeSkill(root: string, name: string): string {
  const dir = join(root, `skill-${name}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `# ${name}\n`, "utf8");
  return dir;
}

test("update changes metadata/settings/AGENTS/skills without touching the generation", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const beforeSession = readFileSync(recruited.sessionFile, "utf8");
    const beforePointer = recruited.employee.metadata.generation.currentFile;
    const skillSource = makeSkill(workspace.root, "update-demo");

    const result = updateEmployee(workspace.root, "alice", {
      description: "updated description",
      permissions: { compactOthers: true, manage: true },
      tools: { deny: ["bash"] },
      settings: { defaultThinkingLevel: "high" },
      model: { provider: "test-provider", modelId: "test-model" },
      agentsMd: "# Updated alice\n",
      skills: { install: [{ sourceDir: skillSource, name: "updated" }] },
    });

    assert.equal(result.employee.metadata.description, "updated description");
    assert.equal(result.employee.metadata.permissions.compactOthers, true);
    assert.equal(result.employee.metadata.permissions.manage, true);
    assert.equal(result.employee.metadata.generation.currentFile, beforePointer);
    assert.equal(readFileSync(recruited.sessionFile, "utf8"), beforeSession);
    assert.equal(readFileSync(result.employee.agentsPath, "utf8"), "# Updated alice\n");

    const settings = readJson(result.employee.settingsPath);
    assert.equal(settings.defaultThinkingLevel, "high");
    assert.equal(settings.defaultProvider, "test-provider");
    assert.equal(settings.defaultModel, "test-model");
    assert.deepEqual(settings.compaction, { enabled: false });

    assert.ok(existsSync(join(result.employee.employeeDir, "skills", "updated", "SKILL.md")));
    assert.ok(result.changed.includes("AGENTS.md"));
    assert.ok(result.changed.includes("permissions"));
    assert.ok(result.changed.includes("tools"));
    assert.ok(result.changed.includes("skills"));
    assert.ok(result.changed.includes("settings"));
    assert.ok(result.changed.includes("model"));
    assert.ok(result.cacheInvalidation.some((message) => message.includes("AGENTS.md")));
    assert.ok(result.cacheInvalidation.some((message) => message.includes("Tool allowlist")));
    assert.ok(result.cacheInvalidation.some((message) => message.includes("Skill set")));
    assert.equal(readdirSync(join(result.employee.employeeDir, "skills")).some((name) => name.startsWith(".tmp-")), false);
  } finally {
    workspace.cleanup();
  }
});

test("update can remove a model override and a skill", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const skillSource = makeSkill(workspace.root, "remove-demo");
    updateEmployee(workspace.root, "alice", {
      model: { provider: "p", modelId: "m" },
      skills: { install: [{ sourceDir: skillSource, name: "remove-me" }] },
      settings: { defaultThinkingLevel: "low" },
    });
    const result = updateEmployee(workspace.root, "alice", {
      model: null,
      settings: { defaultThinkingLevel: null },
      skills: { remove: ["remove-me"] },
    });
    assert.equal("defaultProvider" in readJson(result.employee.settingsPath), false);
    assert.equal("defaultModel" in readJson(result.employee.settingsPath), false);
    assert.equal(readJson(result.employee.settingsPath).defaultThinkingLevel, null);
    assert.equal(existsSync(join(recruited.employee.employeeDir, "skills", "remove-me")), false);
  } finally {
    workspace.cleanup();
  }
});

test("effective allowlist reflects employee tools and always contains rteam", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace, "bob", {
      tools: { deny: ["bash"], extensions: ["rteam"] },
    });
    const allowlist = computeToolAllowlist({
      settings: recruited.employee.settings,
      employeeTools: recruited.employee.metadata.tools,
    });
    // bash is denied; codemode ships in the new-employee default tool set.
    assert.deepEqual(allowlist.tools, ["read", "edit", "write", "codemode", "rteam"]);
  } finally {
    workspace.cleanup();
  }
});

test("show/history/list expose read-only data", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const details = getEmployeeDetails(workspace.root, "alice");
    assert.equal(details.employee.metadata.name, "alice");
    assert.equal(details.generationCount, 1);
    assert.equal(details.currentGeneration.valid, true);
    assert.equal(details.currentGeneration.exists, true);
    assert.deepEqual(details.resources.map((resource) => resource.kind), ["symlink", "symlink"]);

    const history = getEmployeeHistory(workspace.root, "alice");
    assert.equal(history.length, 1);
    assert.equal(history[0]?.record.status, "current");
    assert.equal(history[0]?.absolutePath, recruited.sessionFile);

    const list = listEmployees(workspace.root);
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, "alice");
    assert.equal(list[0]?.employee?.metadata.active, true);
  } finally {
    workspace.cleanup();
  }
});

test("fire marks inactive and preserves sessions; purge needs confirmation", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const fired = fireEmployee(workspace.root, "alice", {}, { now: new Date("2026-02-03T04:05:06.000Z") });
    assert.equal(fired.active, false);
    assert.equal(fired.purged, false);
    assert.equal(fired.firedAt, "2026-02-03T04:05:06.000Z");
    assert.ok(existsSync(recruited.sessionFile));
    const reloaded = loadEmployee(workspace.root, "alice");
    assert.equal(reloaded.metadata.active, false);
    assert.equal(reloaded.metadata.firedAt, "2026-02-03T04:05:06.000Z");

    const again = fireEmployee(workspace.root, "alice", {}, { now: new Date("2026-03-04T05:06:07.000Z") });
    assert.equal(again.firedAt, "2026-02-03T04:05:06.000Z");

    assert.throws(
      () => fireEmployee(workspace.root, "alice", { purge: true }),
      (error) => isRteamError(error) && error.code === "PURGE_CONFIRMATION_REQUIRED",
    );
    assert.ok(existsSync(reloaded.employeeDir));

    const purged = fireEmployee(workspace.root, "alice", { purge: true, confirmPurge: true });
    assert.equal(purged.purged, true);
    assert.equal(existsSync(reloaded.employeeDir), false);
  } finally {
    workspace.cleanup();
  }
});

test("update refuses to operate when the current generation is missing", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    // Remove the generation; update must not silently rewrite the pointer.
    rmSync(recruited.sessionFile);
    assert.throws(
      () => updateEmployee(workspace.root, "alice", { description: "should fail" }),
      (error) => isRteamError(error) && error.code === "GENERATION_MISSING",
    );
  } finally {
    workspace.cleanup();
  }
});

test("parseModelSpec accepts provider/model and bare model ids", () => {
  assert.deepEqual(parseModelSpec("deepseek/deepseek-chat"), {
    provider: "deepseek",
    modelId: "deepseek-chat",
  });
  assert.deepEqual(parseModelSpec("deepseek-chat"), { modelId: "deepseek-chat" });
  assert.throws(() => parseModelSpec("  "), (error) => isRteamError(error) && error.code === "INVALID_INPUT");
});

test("update writes, replaces, and clears the thinking override", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);

    const set = updateEmployee(workspace.root, "alice", { thinking: "high" });
    assert.equal(readJson(set.employee.settingsPath).defaultThinkingLevel, "high");
    assert.ok(set.changed.includes("thinking"));
    assert.ok(set.cacheInvalidation.some((message) => message.includes("model/thinking")));

    // Re-setting the same level is a no-op and does not report a change.
    const same = updateEmployee(workspace.root, "alice", { thinking: "high" });
    assert.equal(same.changed.includes("thinking"), false);
    assert.equal(same.cacheInvalidation.some((message) => message.includes("model/thinking")), false);

    const replaced = updateEmployee(workspace.root, "alice", { thinking: "max" });
    assert.equal(readJson(replaced.employee.settingsPath).defaultThinkingLevel, "max");

    const cleared = updateEmployee(workspace.root, "alice", { thinking: null });
    assert.equal("defaultThinkingLevel" in readJson(cleared.employee.settingsPath), false);
    assert.ok(cleared.changed.includes("thinking"));

    // Clearing an already-absent override reports nothing.
    const clearedAgain = updateEmployee(workspace.root, "alice", { thinking: null });
    assert.equal(clearedAgain.changed.includes("thinking"), false);
  } finally {
    workspace.cleanup();
  }
});

test("update rejects invalid thinking values and settings patches", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);
    assert.throws(
      () => updateEmployee(workspace.root, "alice", { thinking: "banana" as never }),
      (error) => isRteamError(error) && error.code === "INVALID_INPUT",
    );
    assert.throws(
      () => updateEmployee(workspace.root, "alice", { settings: { defaultThinkingLevel: "banana" } }),
      (error) => isRteamError(error) && error.code === "INVALID_INPUT",
    );
    // null is an explicit "unset" that pi understands, and stays allowed.
    const nulled = updateEmployee(workspace.root, "alice", { settings: { defaultThinkingLevel: null } });
    assert.equal(readJson(nulled.employee.settingsPath).defaultThinkingLevel, null);
    // model and thinking can be set together without interfering.
    const both = updateEmployee(workspace.root, "alice", {
      model: { provider: "p", modelId: "m" },
      thinking: "low",
    });
    const settings = readJson(both.employee.settingsPath);
    assert.equal(settings.defaultProvider, "p");
    assert.equal(settings.defaultModel, "m");
    assert.equal(settings.defaultThinkingLevel, "low");
    assert.ok(both.changed.includes("model"));
    assert.ok(both.changed.includes("thinking"));
  } finally {
    workspace.cleanup();
  }
});

test("show details expose the configured behavior", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice", { model: { provider: "p", modelId: "m" }, thinking: "medium" });
    const details = getEmployeeDetails(workspace.root, "alice");
    assert.equal(details.employee.settings.defaultThinkingLevel, "medium");
    assert.equal(details.employee.settings.defaultProvider, "p");
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------- manage guard

test("readEmployeePermissions reads only employee.json and fails closed", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    const alice = readEmployeePermissions(workspace.root, "alice");
    assert.equal(alice.manage, false, "manage is off by default");
    assert.equal(alice.delegate, true);
    assert.equal(alice.consult, true);

    recruitTestEmployee(workspace, "carol", { permissions: { manage: true, delegate: false } });
    const carol = readEmployeePermissions(workspace.root, "carol");
    assert.equal(carol.manage, true);
    assert.equal(carol.delegate, false);

    // Unknown employee / broken file / invalid value -> defaults (manage off).
    assert.equal(readEmployeePermissions(workspace.root, "nobody").manage, false);
    const path = join(workspace.root, ".rteam", "employees", "alice", "employee.json");
    const original = readFileSync(path, "utf8");
    writeFileSync(path, "{ broken", "utf8");
    assert.equal(readEmployeePermissions(workspace.root, "alice").manage, false, "invalid JSON");
    writeFileSync(path, JSON.stringify({ permissions: { manage: "yes" } }), "utf8");
    assert.equal(readEmployeePermissions(workspace.root, "alice").manage, false, "invalid value");
    writeFileSync(path, JSON.stringify({ permissions: ["manage"] }), "utf8");
    assert.equal(readEmployeePermissions(workspace.root, "alice").manage, false, "invalid shape");
    writeFileSync(path, original, "utf8");
    assert.equal(readEmployeePermissions(workspace.root, "alice").manage, false, "restored");

    // The reader never repairs generations or validates settings, so a metadata
    // file that would make loadEmployee throw is still readable here.
    assert.equal(readEmployeePermissions(workspace.root, "../etc").manage, false, "invalid name");
  } finally {
    workspace.cleanup();
  }
});

test("a manage employee can create directories and rewrite company files with the atomic writer", () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "carol", { permissions: { manage: true } });
    mkdirSync(join(workspace.root, "sub"), { recursive: true });
    // Paths are authorised exactly like pi's write/edit tools authorise them.
    const targets = [
      ".rteam/company.json",
      join(workspace.root, ".rteam", "employees", "carol", "new", "deeper", "notes.json"),
      "sub/../.rteam/employees/carol/settings.json",
    ];
    for (const target of targets) {
      assert.equal(
        checkProtectedWrite("write", { path: target }, { workspaceRoot: workspace.root, allowCompanyWrite: true }),
        undefined,
        target,
      );
    }
    // New directory + new file inside the company directory.
    const created = join(workspace.root, ".rteam", "employees", "carol", "new", "deeper", "notes.json");
    mkdirSync(join(workspace.root, ".rteam", "employees", "carol", "new", "deeper"), { recursive: true });
    writeFileAtomicSync(created, '{"ok":true}\n', { overwrite: true });
    assert.deepEqual(JSON.parse(readFileSync(created, "utf8")), { ok: true });

    // Overwriting an existing company file keeps the atomic-write contract.
    const settingsPath = join(workspace.root, ".rteam", "employees", "carol", "settings.json");
    writeFileAtomicSync(settingsPath, '{"defaultTools":["read"]}\n', { overwrite: true });
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), { defaultTools: ["read"] });
  } finally {
    workspace.cleanup();
  }
});
