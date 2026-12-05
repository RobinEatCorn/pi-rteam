import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { cloneEmployee } from "../src/clone.js";
import { cloneEmployeeLocked } from "../src/management.js";
import { createCompanyLock, createEmployeeLock } from "../src/lock.js";
import { loadEmployee, employeePaths } from "../src/employee.js";
import { renderAgentsMd } from "../src/scaffold.js";
import { RteamError } from "../src/errors.js";
import { makeWorkspace, readJson, recruitTestEmployee, type TestWorkspace } from "./helpers.js";

function companyDir(root: string): string {
  return join(root, ".rteam");
}

function employeeDir(root: string, name: string): string {
  return join(companyDir(root), "employees", name);
}

function metadataOf(root: string, name: string): Record<string, unknown> {
  return readJson(join(employeeDir(root, name), "employee.json"));
}

function settingsOf(root: string, name: string): Record<string, unknown> {
  return readJson(join(employeeDir(root, name), "settings.json"));
}

/** Sorted snapshot of every file under a directory: relative path -> sha256. */
function treeHash(dir: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(current, entry.name);
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        result[key] = "symlink";
        continue;
      }
      if (entry.isDirectory()) {
        walk(path, key);
        continue;
      }
      result[key] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(dir, "");
  return result;
}

function stagingLeftovers(root: string): string[] {
  return readdirSync(join(companyDir(root), "employees")).filter((entry) => entry.startsWith(".clone-"));
}

/** A source employee with copied configuration plus every file a clone must ignore. */
function makeRichSource(workspace: TestWorkspace, name = "alice"): void {
  recruitTestEmployee(workspace, name, {
    description: "source employee",
    permissions: { delegate: true, consult: true, compactOthers: true },
    tools: { allow: ["+grep"], deny: ["write"], extensions: ["rteam"] },
    settings: {
      defaultProvider: "deepseek",
      defaultModel: "deepseek-v4-pro",
      defaultThinkingLevel: "high",
      compaction: { enabled: true, reserveTokens: 4096 },
      defaultTools: ["read", "bash", "edit", "codemode"],
      lastChangelogVersion: "1.2.3",
      sessionDir: "/home/someone/.pi/sessions",
      packages: ["npm:some-package"],
      customBehaviour: { keep: true },
    },
    agentsMd: "# alice\n\nCustom instructions for alice in this workspace.\n",
  });
  const dir = employeeDir(workspace.root, name);
  mkdirSync(join(dir, "skills", "review"), { recursive: true });
  writeFileSync(join(dir, "skills", "review", "SKILL.md"), "---\nname: review\n---\nReview code.\n", "utf8");
  writeFileSync(join(dir, "skills", "review", "checklist.md"), "- item\n", "utf8");
  writeFileSync(join(dir, "extensions", "custom-tool.ts"), "export default () => {};\n", "utf8");
  writeFileSync(join(dir, "sessions", "gen-0002.jsonl"), '{"type":"session"}\n', "utf8");
  writeFileSync(join(dir, "models-store.json"), '{"models":[]}\n', "utf8");
  writeFileSync(join(dir, "trust.json"), '{"trusted":true}\n', "utf8");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "rg"), "binary\n", "utf8");
  mkdirSync(join(dir, "pi-web-access"), { recursive: true });
  writeFileSync(join(dir, "pi-web-access", "last-seen-version.json"), "{}\n", "utf8");
}

test("clone copies the configuration and writes an independent profile", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    makeRichSource(workspace);
    const sourceDir = employeeDir(workspace.root, "alice");
    const sourceBefore = treeHash(sourceDir);

    const result = cloneEmployee(workspace.root, "alice", {
      name: "bob",
      now: new Date("2026-02-03T04:05:06.000Z"),
    });

    assert.equal(result.source, "alice");
    assert.equal(result.name, "bob");
    assert.equal(result.generation, 1);
    assert.equal(result.employeeDir, employeeDir(workspace.root, "bob"));

    // Metadata is regenerated, never copied.
    const metadata = metadataOf(workspace.root, "bob");
    assert.equal(metadata.name, "bob");
    assert.equal(metadata.description, "source employee");
    assert.equal(metadata.active, true);
    assert.equal(metadata.createdAt, "2026-02-03T04:05:06.000Z");
    assert.equal(metadata.updatedAt, "2026-02-03T04:05:06.000Z");
    assert.deepEqual(metadata.generation, {
      current: 1,
      currentFile: "sessions/gen-0001.jsonl",
      generations: [
        {
          index: 1,
          file: "sessions/gen-0001.jsonl",
          status: "current",
          createdAt: "2026-02-03T04:05:06.000Z",
          parentFile: null,
          compactionId: null,
          reason: "initial",
        },
      ],
    });

    // Permissions and tools are copied field by field.
    assert.deepEqual(metadata.permissions, {
      delegate: true,
      consult: true,
      compactSelf: true,
      compactOthers: true,
      manage: false,
    });
    assert.deepEqual(metadata.tools, { allow: ["+grep"], deny: ["write"], extensions: ["rteam"] });

    // Behaviour settings are copied; host/runtime keys are not.
    const settings = settingsOf(workspace.root, "bob");
    assert.equal(settings.defaultProvider, "deepseek");
    assert.equal(settings.defaultModel, "deepseek-v4-pro");
    assert.equal(settings.defaultThinkingLevel, "high");
    assert.deepEqual(settings.compaction, { enabled: true, reserveTokens: 4096 });
    assert.deepEqual(settings.customBehaviour, { keep: true });
    assert.equal(settings.lastChangelogVersion, undefined);
    assert.equal(settings.sessionDir, undefined);
    assert.equal(settings.packages, undefined);
    assert.ok(
      result.warnings.some((entry) => entry.code === "clone-settings-filtered"),
      "filtered settings must be reported",
    );

    // Custom AGENTS.md is copied verbatim, with a warning because it names the source.
    const agents = readFileSync(join(employeeDir(workspace.root, "bob"), "AGENTS.md"), "utf8");
    assert.equal(agents, "# alice\n\nCustom instructions for alice in this workspace.\n");
    assert.ok(result.warnings.some((entry) => entry.code === "clone-agents-copied"));

    // Skills are copied with their supporting files.
    assert.equal(
      readFileSync(join(employeeDir(workspace.root, "bob"), "skills", "review", "SKILL.md"), "utf8"),
      "---\nname: review\n---\nReview code.\n",
    );
    assert.equal(
      readFileSync(join(employeeDir(workspace.root, "bob"), "skills", "review", "checklist.md"), "utf8"),
      "- item\n",
    );
    assert.ok(result.copied.includes("skills/review"));

    // History, caches, trust decisions and credentials are never copied.
    const cloneSessions = readdirSync(join(employeeDir(workspace.root, "bob"), "sessions")).sort();
    assert.deepEqual(cloneSessions, ["gen-0001.jsonl"]);
    const clonedSession = JSON.parse(
      readFileSync(join(employeeDir(workspace.root, "bob"), "sessions", "gen-0001.jsonl"), "utf8").trim().split("\n")[0] as string,
    ) as Record<string, unknown>;
    assert.equal(clonedSession.type, "session");
    assert.notEqual(clonedSession.id, undefined);
    assert.deepEqual(
      result.excluded.sort(),
      ["bin", "models-store.json", "pi-web-access", "trust.json"],
    );
    for (const name of ["models-store.json", "trust.json", "bin", "pi-web-access"]) {
      assert.equal(existsSync(join(employeeDir(workspace.root, "bob"), name)), false, name);
    }
    assert.ok(result.warnings.some((entry) => entry.code === "clone-excluded"));

    // Credentials are relinked from the global agent dir, never copied.
    assert.equal(lstatSync(join(employeeDir(workspace.root, "bob"), "auth.json")).isSymbolicLink(), true);
    assert.deepEqual(
      result.resources.map((resource) => `${resource.resource}=${resource.status}`),
      ["auth.json=symlink", "models.json=symlink"],
    );
    // Results must reference the published profile, never the staging directory.
    for (const resource of result.resources) {
      assert.equal(resource.target, join(employeeDir(workspace.root, "bob"), resource.resource));
      assert.equal(existsSync(resource.target), true);
    }

    // Extra extension files are opt-in.
    assert.equal(existsSync(join(employeeDir(workspace.root, "bob"), "extensions", "custom-tool.ts")), false);
    assert.ok(result.warnings.some((entry) => entry.code === "clone-extensions-skipped"));

    // The generated wrapper carries the new identity.
    const wrapper = readFileSync(join(employeeDir(workspace.root, "bob"), "extensions", "rteam-agent.ts"), "utf8");
    assert.match(wrapper, /"employee": "bob"/);
    assert.ok(wrapper.includes(JSON.stringify(employeeDir(workspace.root, "bob"))), wrapper);
    assert.doesNotMatch(wrapper, /"employee": "alice"/);

    // The source is byte-identical afterwards (no generation repair, no writes).
    assert.deepEqual(treeHash(sourceDir), sourceBefore);

    // The result is loadable through the normal loader.
    const employee = loadEmployee(workspace.root, "bob");
    assert.equal(employee.metadata.name, "bob");
    assert.equal(employee.currentGenerationPath, join(employeeDir(workspace.root, "bob"), "sessions", "gen-0001.jsonl"));
    assert.deepEqual(stagingLeftovers(workspace.root), []);
  } finally {
    workspace.cleanup();
  }
});

test("a generated AGENTS.md template is regenerated for the new name", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    const result = cloneEmployee(workspace.root, "alice", { name: "bob" });
    assert.equal(readFileSync(join(employeeDir(workspace.root, "bob"), "AGENTS.md"), "utf8"), renderAgentsMd("bob"));
    assert.equal(result.warnings.some((entry) => entry.code === "clone-agents-copied"), false);
  } finally {
    workspace.cleanup();
  }
});

test("a custom rteam-agent.ts is refused and nothing is created", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    writeFileSync(join(employeeDir(workspace.root, "alice"), "extensions", "rteam-agent.ts"), "export default {};\n", "utf8");
    const before = treeHash(employeeDir(workspace.root, "alice"));
    assert.throws(
      () => cloneEmployee(workspace.root, "alice", { name: "bob" }),
      (error: unknown) => error instanceof RteamError && error.code === "EMPLOYEE_EXTENSION_CUSTOM",
    );
    assert.equal(existsSync(employeeDir(workspace.root, "bob")), false);
    assert.deepEqual(stagingLeftovers(workspace.root), []);
    assert.deepEqual(treeHash(employeeDir(workspace.root, "alice")), before);
  } finally {
    workspace.cleanup();
  }
});

test("clone rejects a conflict, the same name, invalid names and a missing source", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    assert.throws(
      () => cloneEmployee(workspace.root, "alice", { name: "bob" }),
      (error: unknown) => error instanceof RteamError && error.code === "EMPLOYEE_ALREADY_EXISTS",
    );
    assert.throws(
      () => cloneEmployee(workspace.root, "alice", { name: "alice" }),
      (error: unknown) => error instanceof RteamError && error.code === "INVALID_INPUT",
    );
    assert.throws(
      () => cloneEmployee(workspace.root, "alice", { name: "Bad Name" }),
      (error: unknown) => error instanceof RteamError && error.code === "INVALID_NAME",
    );
    assert.throws(
      () => cloneEmployee(workspace.root, "nobody", { name: "carol" }),
      (error: unknown) => error instanceof RteamError && error.code === "EMPLOYEE_NOT_FOUND",
    );
    assert.equal(existsSync(employeeDir(workspace.root, "carol")), false);
  } finally {
    workspace.cleanup();
  }
});

test("clone of a busy or queued source fails fast with EMPLOYEE_BUSY", async () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    const held = createEmployeeLock(companyDir(workspace.root), "alice");
    const handle = await held.acquire({ timeoutMs: 1000 });
    try {
      await assert.rejects(
        cloneEmployeeLocked(workspace.root, "alice", { name: "bob" }),
        (error: unknown) => error instanceof RteamError && error.code === "EMPLOYEE_BUSY",
      );
      assert.equal(existsSync(employeeDir(workspace.root, "bob")), false);
    } finally {
      await handle.release();
    }

    // A queued waiter also counts as busy for a non-blocking clone.
    const queuedLock = createEmployeeLock(companyDir(workspace.root), "alice");
    const pending = queuedLock.acquire({ timeoutMs: 5000 });
    try {
      await assert.rejects(
        cloneEmployeeLocked(workspace.root, "alice", { name: "carol" }),
        (error: unknown) => error instanceof RteamError && error.code === "EMPLOYEE_BUSY",
      );
    } finally {
      await queuedLock.release().catch(() => undefined);
      await pending.catch(() => undefined);
    }

    // Idle again: the clone succeeds.
    const result = await cloneEmployeeLocked(workspace.root, "alice", { name: "dave" });
    assert.equal(result.name, "dave");
  } finally {
    workspace.cleanup();
  }
});

test("clone releases the locks and cleans staging when it fails", async () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    // An invalid skill name makes the profile writer fail after the staging
    // directory exists, which exercises the rollback path.
    mkdirSync(join(employeeDir(workspace.root, "alice"), "skills", "Bad Name"), { recursive: true });
    writeFileSync(join(employeeDir(workspace.root, "alice"), "skills", "Bad Name", "SKILL.md"), "x\n", "utf8");
    const before = treeHash(employeeDir(workspace.root, "alice"));

    await assert.rejects(cloneEmployeeLocked(workspace.root, "alice", { name: "bob" }));
    assert.equal(existsSync(employeeDir(workspace.root, "bob")), false);
    assert.deepEqual(stagingLeftovers(workspace.root), []);
    assert.deepEqual(treeHash(employeeDir(workspace.root, "alice")), before);

    // Both locks were released, so a management operation can run immediately.
    const companyLock = createCompanyLock(companyDir(workspace.root));
    const handle = await companyLock.tryAcquire({ staleMs: 0 });
    assert.notEqual(handle, undefined, "company lock must be free after a failed clone");
    await handle?.release();
  } finally {
    workspace.cleanup();
  }
});

test("clone allows an inactive source, reports it and creates an active employee", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    const metadataPath = join(employeeDir(workspace.root, "alice"), "employee.json");
    writeFileSync(metadataPath, JSON.stringify({ ...metadataOf(workspace.root, "alice"), active: false }, null, 2), "utf8");
    const result = cloneEmployee(workspace.root, "alice", { name: "bob" });
    assert.equal(metadataOf(workspace.root, "bob").active, true);
    assert.ok(result.warnings.some((entry) => entry.code === "clone-source-inactive"));
  } finally {
    workspace.cleanup();
  }
});

test("clone copies the manage permission but warns about it", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice", { permissions: { manage: true } });
    const result = cloneEmployee(workspace.root, "alice", { name: "bob" });
    assert.equal((metadataOf(workspace.root, "bob").permissions as Record<string, boolean>).manage, true);
    assert.ok(result.warnings.some((entry) => entry.code === "clone-manage-permission"));

    // The operator can drop it explicitly.
    const lowered = cloneEmployee(workspace.root, "alice", { name: "carol", permissions: { manage: false } });
    assert.equal((metadataOf(workspace.root, "carol").permissions as Record<string, boolean>).manage, false);
    assert.equal(lowered.warnings.some((entry) => entry.code === "clone-manage-permission"), false);
  } finally {
    workspace.cleanup();
  }
});

test("clone --with-extensions copies extra extension files but never the wrapper", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    makeRichSource(workspace);
    const result = cloneEmployee(workspace.root, "alice", { name: "bob", withExtensions: true });
    const extensionsDir = join(employeeDir(workspace.root, "bob"), "extensions");
    assert.equal(readFileSync(join(extensionsDir, "custom-tool.ts"), "utf8"), "export default () => {};\n");
    assert.deepEqual(result.copiedExtensions, ["custom-tool.ts"]);
    const wrapper = readFileSync(join(extensionsDir, "rteam-agent.ts"), "utf8");
    assert.match(wrapper, /@rteam-generated/);
    assert.match(wrapper, /"employee": "bob"/);
    assert.equal(result.warnings.some((entry) => entry.code === "clone-extensions-skipped"), false);
  } finally {
    workspace.cleanup();
  }
});

test("clone skips skills and extensions whose symlinks escape the profile", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    const dir = employeeDir(workspace.root, "alice");
    const outside = join(workspace.root, "outside.txt");
    writeFileSync(outside, "secret\n", "utf8");
    mkdirSync(join(dir, "skills", "leaky"), { recursive: true });
    writeFileSync(join(dir, "skills", "leaky", "SKILL.md"), "x\n", "utf8");
    symlinkSync(outside, join(dir, "skills", "leaky", "escape.txt"));
    mkdirSync(join(dir, "skills", "fine"), { recursive: true });
    writeFileSync(join(dir, "skills", "fine", "SKILL.md"), "x\n", "utf8");
    symlinkSync(join(dir, "skills", "fine", "SKILL.md"), join(dir, "extensions", "linked.ts"));
    // An extension *directory* with a nested escaping link is skipped as a whole.
    mkdirSync(join(dir, "extensions", "bundle"), { recursive: true });
    writeFileSync(join(dir, "extensions", "bundle", "index.ts"), "export default 2;\n", "utf8");
    symlinkSync(outside, join(dir, "extensions", "bundle", "escape.txt"));

    const result = cloneEmployee(workspace.root, "alice", { name: "bob", withExtensions: true });
    const skillsDir = join(employeeDir(workspace.root, "bob"), "skills");
    assert.deepEqual(readdirSync(skillsDir).filter((entry) => !entry.startsWith(".")).sort(), ["fine"]);
    assert.ok(result.warnings.some((entry) => entry.code === "clone-skill-skipped"));
    assert.equal(existsSync(join(employeeDir(workspace.root, "bob"), "extensions", "linked.ts")), false);
    assert.equal(existsSync(join(employeeDir(workspace.root, "bob"), "extensions", "bundle")), false);
    assert.ok(result.warnings.some((entry) => entry.code === "clone-extension-skipped"));
    assert.equal(existsSync(join(employeeDir(workspace.root, "bob"), "skills", "leaky", "escape.txt")), false);
  } finally {
    workspace.cleanup();
  }
});

test("a skill directory that is itself a symlink is skipped", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    const dir = employeeDir(workspace.root, "alice");
    // A real skill outside the profile, linked into the source profile.
    const outsideSkill = join(workspace.root, "outside-skill");
    mkdirSync(outsideSkill, { recursive: true });
    writeFileSync(join(outsideSkill, "SKILL.md"), "outside\n", "utf8");
    symlinkSync(outsideSkill, join(dir, "skills", "linked-skill"));

    const result = cloneEmployee(workspace.root, "alice", { name: "bob" });
    const skillsDir = join(employeeDir(workspace.root, "bob"), "skills");
    assert.deepEqual(readdirSync(skillsDir).filter((entry) => !entry.startsWith(".")), []);
    assert.ok(result.warnings.some((entry) => entry.code === "clone-skill-skipped"));
    // In particular the clone must never contain a link to the outside directory.
    assert.equal(existsSync(join(skillsDir, "linked-skill")), false);
  } finally {
    workspace.cleanup();
  }
});

test("clone overrides description, AGENTS.md and settings when asked", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    makeRichSource(workspace);
    const result = cloneEmployee(workspace.root, "alice", {
      name: "bob",
      description: "clone employee",
      agentsMd: "# bob\n",
      settings: { defaultThinkingLevel: "low" },
      tools: { allow: ["+find"] },
    });
    assert.equal(metadataOf(workspace.root, "bob").description, "clone employee");
    assert.equal(readFileSync(join(employeeDir(workspace.root, "bob"), "AGENTS.md"), "utf8"), "# bob\n");
    assert.equal(settingsOf(workspace.root, "bob").defaultThinkingLevel, "low");
    assert.deepEqual(metadataOf(workspace.root, "bob").tools, {
      allow: ["+find"],
      deny: ["write"],
      extensions: ["rteam"],
    });
    assert.equal(result.warnings.some((entry) => entry.code === "clone-agents-copied"), false);
  } finally {
    workspace.cleanup();
  }
});

test("clone reports a missing AGENTS.md and writes the neutral template", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    recruitTestEmployee(workspace, "alice");
    rmSync(join(employeeDir(workspace.root, "alice"), "AGENTS.md"));
    const result = cloneEmployee(workspace.root, "alice", { name: "bob" });
    assert.equal(readFileSync(join(employeeDir(workspace.root, "bob"), "AGENTS.md"), "utf8"), renderAgentsMd("bob"));
    assert.ok(result.warnings.some((entry) => entry.code === "clone-agents-missing"));
  } finally {
    workspace.cleanup();
  }
});

test("the clone is a snapshot: later source edits do not leak into the clone", () => {
  const workspace = makeWorkspace("rteam-clone-");
  try {
    makeRichSource(workspace);
    cloneEmployee(workspace.root, "alice", { name: "bob", withExtensions: true });
    writeFileSync(join(employeeDir(workspace.root, "alice"), "settings.json"), '{"defaultModel":"changed"}\n', "utf8");
    writeFileSync(join(employeeDir(workspace.root, "alice"), "extensions", "custom-tool.ts"), "changed\n", "utf8");
    assert.equal(settingsOf(workspace.root, "bob").defaultModel, "deepseek-v4-pro");
    assert.equal(
      readFileSync(join(employeeDir(workspace.root, "bob"), "extensions", "custom-tool.ts"), "utf8"),
      "export default () => {};\n",
    );
    assert.equal(employeePaths(workspace.root, "bob").employeeDir.endsWith("bob"), true);
  } finally {
    workspace.cleanup();
  }
});
