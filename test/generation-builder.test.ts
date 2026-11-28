import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import { loadEmployee } from "../src/employee.js";
import { inspectSessionFile, readSessionHeader } from "../src/generation.js";
import {
  buildGenerationFromCompaction,
  commitGeneration,
} from "../src/generation-builder.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function sessionLines(workspace: string, session: string): void {
  const header = { type: "session", version: 3, id: "old-session", timestamp: "2026-01-01T00:00:00.000Z", cwd: workspace };
  const entries = [
    { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "hello" }] } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "hi" }], stopReason: "stop" } },
    { type: "label", id: "l1", parentId: "a1", timestamp: "2026-01-01T00:00:03.000Z", targetId: "a1", label: "ignored" },
    { type: "compaction", id: "c1", parentId: "a1", timestamp: "2026-01-01T00:00:04.000Z", summary: "summary", firstKeptEntryId: "u1", tokensBefore: 10, systemMessage: { role: "system", content: "old" }, details: {} },
  ];
  writeFileSync(session, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
}

test("B2 builder keeps retained messages, strips old systemMessage, and rewrites parent chain", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    sessionLines(workspace.root, recruited.sessionFile);
    const before = readFileSync(recruited.sessionFile, "utf8");
    const oldRecord = recruited.employee.metadata.generation.generations[0];
    assert.ok(oldRecord);
    const built = buildGenerationFromCompaction({
      employeeDir: recruited.employee.employeeDir,
      workspaceRoot: workspace.root,
      oldSessionPath: recruited.sessionFile,
      oldRecord,
      newIndex: 2,
      now: new Date("2026-03-01T00:00:00.000Z"),
      sessionId: "new-session",
    });
    assert.equal(readFileSync(recruited.sessionFile, "utf8"), before);
    const header = readSessionHeader(built.absolutePath);
    assert.equal(header.parentSession, recruited.sessionFile);
    assert.equal(header.id, "new-session");
    const inspection = inspectSessionFile(built.absolutePath);
    assert.deepEqual(inspection.entries.map((entry) => entry.type), ["message", "message", "compaction"]);
    assert.equal(inspection.entries[0]?.parentId, null);
    assert.equal(inspection.entries[1]?.parentId, "u1");
    assert.equal(inspection.entries[2]?.parentId, "a1");
    assert.equal(inspection.entries[2]?.firstKeptEntryId, "u1");
    assert.equal("systemMessage" in (inspection.entries[2] as Record<string, unknown>), false);
    assert.equal(built.record.parentFile, "sessions/gen-0001.jsonl");
    assert.equal(built.record.compactionId, "c1");
  } finally {
    workspace.cleanup();
  }
});

test("commitGeneration archives old and advances current pointer atomically", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    sessionLines(workspace.root, recruited.sessionFile);
    const oldRecord = recruited.employee.metadata.generation.generations[0];
    assert.ok(oldRecord);
    const built = buildGenerationFromCompaction({
      employeeDir: recruited.employee.employeeDir,
      workspaceRoot: workspace.root,
      oldSessionPath: recruited.sessionFile,
      oldRecord,
      newIndex: 2,
    });
    const updated = commitGeneration(workspace.root, "alice", built);
    assert.equal(updated.metadata.generation.current, 2);
    assert.equal(updated.metadata.generation.currentFile, "sessions/gen-0002.jsonl");
    assert.equal(updated.metadata.generation.generations[0]?.status, "archived");
    assert.equal(updated.metadata.generation.generations[1]?.status, "current");
    assert.equal(updated.metadata.generation.generations[1]?.parentFile, "sessions/gen-0001.jsonl");
    assert.equal(loadEmployee(workspace.root, "alice").metadata.generation.current, 2);
  } finally {
    workspace.cleanup();
  }
});

test("loadEmployee falls back when the current generation file disappears", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    sessionLines(workspace.root, recruited.sessionFile);
    const oldRecord = recruited.employee.metadata.generation.generations[0];
    assert.ok(oldRecord);
    const built = buildGenerationFromCompaction({
      employeeDir: recruited.employee.employeeDir,
      workspaceRoot: workspace.root,
      oldSessionPath: recruited.sessionFile,
      oldRecord,
      newIndex: 2,
    });
    commitGeneration(workspace.root, "alice", built);
    rmSync(built.absolutePath);
    assert.equal(existsSync(built.absolutePath), false);

    const recovered = loadEmployee(workspace.root, "alice");
    assert.equal(recovered.metadata.generation.current, 1);
    assert.equal(recovered.metadata.generation.currentFile, "sessions/gen-0001.jsonl");
    assert.match(recovered.currentGenerationPath, /gen-0001\.jsonl$/);
    assert.equal(recovered.metadata.generation.generations[0]?.status, "current");
    assert.equal(recovered.metadata.generation.generations[1]?.status, "archived");
    assert.ok(recovered.warnings.some((warning) => warning.code === "generation-fallback"));
    assert.match(recovered.metadata.runtime?.lastError?.message ?? "", /fell back to generation 1/);
  } finally {
    workspace.cleanup();
  }
});

test("builder fails clearly when the branch has no compaction", () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const oldRecord = recruited.employee.metadata.generation.generations[0];
    assert.ok(oldRecord);
    assert.throws(
      () => buildGenerationFromCompaction({
        employeeDir: recruited.employee.employeeDir,
        workspaceRoot: workspace.root,
        oldSessionPath: recruited.sessionFile,
        oldRecord,
        newIndex: 2,
      }),
      (error) => isRteamError(error) && error.code === "GENERATION_INVALID",
    );
  } finally {
    workspace.cleanup();
  }
});

test("compactEmployee via fake RPC creates generation 2", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    sessionLines(workspace.root, recruited.sessionFile);
    const result = await import("../src/runtime.js").then((runtime) => runtime.compactEmployee(
      workspace.root,
      "alice",
      { piCommand: [process.execPath, FAKE_PI], timeoutMs: 2_000 },
    ));
    assert.equal(result.oldGeneration, 1);
    assert.equal(result.newGeneration, 2);
    assert.equal(result.newFile, "sessions/gen-0002.jsonl");
    assert.equal(result.compaction.summary, "FAKE-COMPACTION-SUMMARY");
    const employee = loadEmployee(workspace.root, "alice");
    assert.equal(employee.metadata.generation.current, 2);
    const inspection = inspectSessionFile(join(employee.employeeDir, "sessions", "gen-0002.jsonl"));
    assert.ok(inspection.compactionCount >= 1);
  } finally {
    workspace.cleanup();
  }
});
