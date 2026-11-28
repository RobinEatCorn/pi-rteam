import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { renameEmployee, rollbackRename } from "../src/rename.js";
import { renameEmployeeLocked } from "../src/management.js";
import { createEmployeeLock, employeeLockDir } from "../src/lock.js";
import { loadEmployee } from "../src/employee.js";
import { listEmployees } from "../src/employee.js";
import { agentExtensionIdentity, ensureRteamAgentExtension } from "../src/scaffold.js";
import { scanEmployeeCost } from "../src/cost.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

function companyDir(root: string): string {
  return join(root, ".rteam");
}

function employeeDir(root: string, name: string): string {
  return join(companyDir(root), "employees", name);
}

function metadata(root: string, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(employeeDir(root, name), "employee.json"), "utf8")) as Record<string, unknown>;
}

function sessionHashes(root: string, name: string): Record<string, string> {
  const dir = join(employeeDir(root, name), "sessions");
  const hashes: Record<string, string> = {};
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".jsonl")) continue;
    hashes[file] = createHash("sha256").update(readFileSync(join(dir, file))).digest("hex");
  }
  return hashes;
}

/** Write a second generation that reuses the first one's message ids (as compaction does). */
function addSecondGeneration(root: string, name: string): void {
  const dir = employeeDir(root, name);
  const first = readFileSync(join(dir, "sessions", "gen-0001.jsonl"), "utf8");
  const lines = first.trim().split("\n");
  const header = JSON.parse(lines[0] as string) as Record<string, unknown>;
  const copy = [
    JSON.stringify({
      ...header,
      id: "second-generation",
      parentSession: join(dir, "sessions", "gen-0001.jsonl"),
    }),
    ...lines.slice(1),
    JSON.stringify({
      type: "message",
      id: "assistant-new",
      parentId: null,
      timestamp: "2026-01-02T03:04:06.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "hi" }],
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
        },
      },
    }),
  ];
  writeFileSync(join(dir, "sessions", "gen-0002.jsonl"), `${copy.join("\n")}\n`, "utf8");
  const meta = metadata(root, name);
  const generation = meta.generation as {
    current: number;
    currentFile: string;
    generations: Array<Record<string, unknown>>;
  };
  const firstRecord = generation.generations[0] as Record<string, unknown>;
  generation.generations[0] = { ...firstRecord, status: "archived", archivedAt: "2026-01-02T03:04:06.000Z" };
  generation.generations.push({
    index: 2,
    file: "sessions/gen-0002.jsonl",
    status: "current",
    createdAt: "2026-01-02T03:04:06.000Z",
    parentFile: "sessions/gen-0001.jsonl",
    compactionId: null,
    reason: "compact",
  });
  generation.current = 2;
  generation.currentFile = "sessions/gen-0002.jsonl";
  writeFileSync(join(dir, "employee.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");
}

test("rename moves the directory, metadata and generated extension and keeps sessions byte-identical", async () => {
  const workspace = makeWorkspace("rteam-rename-basic-");
  try {
    recruitTestEmployee(workspace, "alice");
    addSecondGeneration(workspace.root, "alice");
    const before = {
      sessions: sessionHashes(workspace.root, "alice"),
      agentMd: readFileSync(join(employeeDir(workspace.root, "alice"), "AGENTS.md"), "utf8"),
      settings: readFileSync(join(employeeDir(workspace.root, "alice"), "settings.json"), "utf8"),
      cost: scanEmployeeCost(loadEmployee(workspace.root, "alice")).totalCost,
    };

    const result = await renameEmployeeLocked(workspace.root, "alice", "carol");

    assert.equal(result.oldName, "alice");
    assert.equal(result.newName, "carol");
    assert.equal(result.employeeDir, employeeDir(workspace.root, "carol"));
    assert.equal(result.generations, 2);
    assert.equal(existsSync(employeeDir(workspace.root, "alice")), false);
    assert.equal(existsSync(employeeDir(workspace.root, "carol")), true);

    assert.equal(metadata(workspace.root, "carol").name, "carol");
    const renamed = loadEmployee(workspace.root, "carol");
    assert.equal(renamed.metadata.name, "carol");
    assert.equal(renamed.metadata.generation.current, 2);
    assert.deepEqual(sessionHashes(workspace.root, "carol"), before.sessions);
    assert.equal(readFileSync(join(employeeDir(workspace.root, "carol"), "AGENTS.md"), "utf8"), before.agentMd);
    assert.equal(readFileSync(join(employeeDir(workspace.root, "carol"), "settings.json"), "utf8"), before.settings);

    // The generated wrapper must not keep the old identity (it would recreate the
    // old directory on the next compact/handoff).
    const extension = readFileSync(
      join(employeeDir(workspace.root, "carol"), "extensions", "rteam-agent.ts"),
      "utf8",
    );
    assert.match(extension, /"employee": "carol"/);
    assert.match(extension, /employees\/carol"/);
    assert.equal(extension.includes("alice"), false);

    // Cost survives: same entries, only the paths changed.
    assert.equal(scanEmployeeCost(loadEmployee(workspace.root, "carol")).totalCost, before.cost);

    // The old lock scope is kept in place as a tombstone.
    assert.equal(existsSync(employeeLockDir(companyDir(workspace.root), "alice")), true);
    assert.ok(
      result.warnings.every((entry) => entry.code !== "lock-scope-waiters"),
      "the renamer's own ticket must not be reported as a waiter",
    );
  } finally {
    workspace.cleanup();
  }
});

test("rename leaves the old chat overlay removed and never touches the new name's scope", async () => {
  const workspace = makeWorkspace("rteam-rename-overlay-");
  try {
    recruitTestEmployee(workspace, "alice");
    const overlay = join(companyDir(workspace.root), "runtime", "chat", "alice", "v1-deadbeef");
    mkdirSync(overlay, { recursive: true });
    writeFileSync(join(overlay, "meta.json"), "{}\n", "utf8");

    const result = await renameEmployeeLocked(workspace.root, "alice", "bob");
    assert.equal(existsSync(join(companyDir(workspace.root), "runtime", "chat", "alice")), false);
    assert.ok(result.changed.includes("directory"));
  } finally {
    workspace.cleanup();
  }
});

test("rename rejects a conflict, the same name and invalid names without touching anything", async () => {
  const workspace = makeWorkspace("rteam-rename-reject-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const aliceMetadata = readFileSync(join(employeeDir(workspace.root, "alice"), "employee.json"), "utf8");

    await assert.rejects(
      renameEmployeeLocked(workspace.root, "alice", "bob"),
      (error: { code?: string }) => error.code === "EMPLOYEE_ALREADY_EXISTS",
    );
    await assert.rejects(
      renameEmployeeLocked(workspace.root, "alice", "alice"),
      (error: { code?: string }) => error.code === "INVALID_INPUT",
    );
    await assert.rejects(
      renameEmployeeLocked(workspace.root, "alice", "Not-Valid"),
      (error: { code?: string }) => error.code === "INVALID_NAME",
    );
    await assert.rejects(
      renameEmployeeLocked(workspace.root, "ghost", "carol"),
      (error: { code?: string }) => error.code === "EMPLOYEE_NOT_FOUND",
    );
    assert.equal(
      readFileSync(join(employeeDir(workspace.root, "alice"), "employee.json"), "utf8"),
      aliceMetadata,
    );
    assert.equal(existsSync(employeeDir(workspace.root, "bob")), true);
  } finally {
    workspace.cleanup();
  }
});

test("rename refuses a custom rteam-agent.ts before moving anything", async () => {
  const workspace = makeWorkspace("rteam-rename-custom-");
  try {
    recruitTestEmployee(workspace, "alice");
    const extensionPath = join(employeeDir(workspace.root, "alice"), "extensions", "rteam-agent.ts");
    writeFileSync(extensionPath, "export default function custom() {}\n", "utf8");

    await assert.rejects(
      renameEmployeeLocked(workspace.root, "alice", "bob"),
      (error: { code?: string; hint?: string }) =>
        error.code === "EMPLOYEE_EXTENSION_CUSTOM" && typeof error.hint === "string",
    );
    assert.equal(existsSync(employeeDir(workspace.root, "alice")), true);
    assert.equal(existsSync(employeeDir(workspace.root, "bob")), false);
    assert.equal(readFileSync(extensionPath, "utf8"), "export default function custom() {}\n");
  } finally {
    workspace.cleanup();
  }
});

test("rename of a busy or queued employee fails fast with EMPLOYEE_BUSY", async () => {
  const workspace = makeWorkspace("rteam-rename-busy-");
  try {
    recruitTestEmployee(workspace, "alice");
    const lock = createEmployeeLock(companyDir(workspace.root), "alice");
    const handle = await lock.acquire({ timeoutMs: 2_000 });
    let waiterPromise: Promise<{ release(): Promise<void> }>;
    try {
      const started = Date.now();
      await assert.rejects(
        renameEmployeeLocked(workspace.root, "alice", "bob"),
        (error: { code?: string }) => error.code === "EMPLOYEE_BUSY",
      );
      assert.ok(Date.now() - started < 5_000, "a busy rename must not queue behind the holder");
      assert.equal(existsSync(employeeDir(workspace.root, "alice")), true);

      // A live waiter queued behind the holder also counts as "busy".
      const waiter = createEmployeeLock(companyDir(workspace.root), "alice");
      waiterPromise = waiter.acquire({ timeoutMs: 20_000 });
      const queueDir = join(employeeLockDir(companyDir(workspace.root), "alice"), "queue");
      for (let attempt = 0; attempt < 200 && readdirSync(queueDir).length < 2; attempt += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(readdirSync(queueDir).length, 2, "the waiter never queued");
      await assert.rejects(
        renameEmployeeLocked(workspace.root, "alice", "bob"),
        (error: { code?: string }) => error.code === "EMPLOYEE_BUSY",
      );
    } finally {
      await handle.release();
    }
    const waiterHandle = await waiterPromise;
    await waiterHandle.release();

    // Once idle the very same rename succeeds.
    const result = await renameEmployeeLocked(workspace.root, "alice", "bob");
    assert.equal(result.newName, "bob");
  } finally {
    workspace.cleanup();
  }
});

test("rename allows an inactive employee and keeps the fired state", async () => {
  const workspace = makeWorkspace("rteam-rename-inactive-");
  try {
    recruitTestEmployee(workspace, "alice");
    const metaPath = join(employeeDir(workspace.root, "alice"), "employee.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Record<string, unknown>;
    meta.active = false;
    meta.firedAt = "2026-01-02T05:00:00.000Z";
    writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");

    const result = await renameEmployeeLocked(workspace.root, "alice", "bob");
    assert.equal(result.active, false);
    const renamed = loadEmployee(workspace.root, "bob");
    assert.equal(renamed.metadata.active, false);
    assert.equal(renamed.metadata.firedAt, "2026-01-02T05:00:00.000Z");
    const listed = listEmployees(workspace.root).map((entry) => entry.name);
    assert.deepEqual(listed, ["bob"]);
  } finally {
    workspace.cleanup();
  }
});

test("rollbackRename restores the directory and the captured bytes", async () => {
  const workspace = makeWorkspace("rteam-rename-rollback-");
  try {
    recruitTestEmployee(workspace, "alice");
    const oldMetadataBytes = readFileSync(join(employeeDir(workspace.root, "alice"), "employee.json"));
    const oldExtensionPath = join(employeeDir(workspace.root, "alice"), "extensions", "rteam-agent.ts");
    const oldExtensionBytes = readFileSync(oldExtensionPath);

    // Simulate the two writes that a rename performs, then roll back.
    const { renameSync } = await import("node:fs");
    renameSync(employeeDir(workspace.root, "alice"), employeeDir(workspace.root, "bob"));
    ensureRteamAgentExtension(agentExtensionIdentity(workspace.root, "bob"));
    assert.match(readFileSync(join(employeeDir(workspace.root, "bob"), "extensions", "rteam-agent.ts"), "utf8"), /"employee": "bob"/);

    const failure = rollbackRename({
      workspaceRoot: workspace.root,
      fromName: "alice",
      toName: "bob",
      oldMetadataBytes,
      oldExtensionBytes,
    });
    assert.equal(failure, undefined);
    assert.equal(existsSync(employeeDir(workspace.root, "bob")), false);
    assert.equal(loadEmployee(workspace.root, "alice").metadata.name, "alice");
    assert.deepEqual(readFileSync(oldExtensionPath), oldExtensionBytes);
    assert.deepEqual(readFileSync(join(employeeDir(workspace.root, "alice"), "employee.json")), oldMetadataBytes);
  } finally {
    workspace.cleanup();
  }
});

test("rollback removes a newly generated extension when the old one was absent", async () => {
  const workspace = makeWorkspace("rteam-rename-rollback-no-extension-");
  try {
    recruitTestEmployee(workspace, "alice");
    const oldExtensionPath = join(employeeDir(workspace.root, "alice"), "extensions", "rteam-agent.ts");
    const metadataBytes = readFileSync(join(employeeDir(workspace.root, "alice"), "employee.json"));
    rmSync(oldExtensionPath);
    const { renameSync } = await import("node:fs");
    renameSync(employeeDir(workspace.root, "alice"), employeeDir(workspace.root, "bob"));
    ensureRteamAgentExtension(agentExtensionIdentity(workspace.root, "bob"));

    const failure = rollbackRename({
      workspaceRoot: workspace.root,
      fromName: "alice",
      toName: "bob",
      oldMetadataBytes: metadataBytes,
      oldExtensionBytes: undefined,
    });
    assert.equal(failure, undefined);
    assert.equal(existsSync(oldExtensionPath), false);
    assert.equal(loadEmployee(workspace.root, "alice").metadata.name, "alice");
  } finally {
    workspace.cleanup();
  }
});

test("a write failure after the move is reported and leaves the employee usable", async () => {
  const workspace = makeWorkspace("rteam-rename-failure-");
  try {
    recruitTestEmployee(workspace, "alice");
    // A read-only extensions dir makes the generated-wrapper rewrite fail after
    // the directory was moved. Rollback moves the directory back, restores the
    // metadata, and then fails to restore the extension.
    chmodSync(join(employeeDir(workspace.root, "alice"), "extensions"), 0o500);
    try {
      await assert.rejects(
        renameEmployeeLocked(workspace.root, "alice", "bob"),
        (error: { code?: string; message?: string; hint?: string }) => {
          assert.match(String(error.message), /could not be rolled back|Rename of "alice" failed/);
          return true;
        },
      );
    } finally {
      chmodSync(join(employeeDir(workspace.root, "alice"), "extensions"), 0o700);
    }
    // The rollback restored the directory and the metadata, so the employee is
    // still usable under its original name even though the call failed.
    assert.equal(existsSync(employeeDir(workspace.root, "bob")), false);
    assert.equal(loadEmployee(workspace.root, "alice").metadata.name, "alice");
    assert.equal(
      JSON.parse(readFileSync(join(employeeDir(workspace.root, "alice"), "employee.json"), "utf8")).name,
      "alice",
    );
  } finally {
    workspace.cleanup();
  }
});

test("the synchronous core performs the transaction when the caller already holds the locks", async () => {
  const workspace = makeWorkspace("rteam-rename-core-");
  try {
    recruitTestEmployee(workspace, "alice");
    // The core function does not take locks itself; the wrapper does. Running it
    // directly still performs the transaction (documented contract).
    const result = renameEmployee(workspace.root, "alice", { newName: "bob" });
    assert.equal(result.newName, "bob");
    assert.equal(loadEmployee(workspace.root, "bob").metadata.name, "bob");
  } finally {
    workspace.cleanup();
  }
});
