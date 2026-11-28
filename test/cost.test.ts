import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { costTotalOf, formatCost, scanEmployeeCost } from "../src/cost.js";
import { loadEmployee } from "../src/employee.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

interface CostShapes {
  object?: number;
  number?: number;
}

function usage(cost: CostShapes | undefined) {
  const base = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 };
  if (cost === undefined) return base;
  if (cost.object !== undefined) {
    return {
      ...base,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost.object },
    };
  }
  return { ...base, cost: cost.number };
}

let entrySeq = 0;
function entry(type: string, id: string | null, options: { role?: string; cost?: CostShapes; parentId?: string | null } = {}) {
  entrySeq += 1;
  const base = {
    type,
    ...(id === null ? {} : { id }),
    parentId: options.parentId ?? null,
    timestamp: "2026-01-02T03:04:05.000Z",
  };
  if (type === "message") {
    return {
      ...base,
      message: {
        role: options.role ?? "assistant",
        content: [{ type: "text", text: "x" }],
        ...(options.cost === undefined ? {} : { usage: usage(options.cost) }),
      },
    };
  }
  return {
    ...base,
    ...(options.cost === undefined ? {} : { usage: usage(options.cost) }),
    ...(type === "compaction" ? { summary: "s", firstKeptEntryId: "x", tokensBefore: 1 } : {}),
    ...(type === "usage" ? { kind: "cache_warm", provider: "p", model: "m" } : {}),
  };
}

function writeSession(path: string, entries: unknown[], options: { newline?: boolean; raw?: string } = {}) {
  const header = {
    type: "session",
    version: 3,
    id: `s-${Math.random().toString(16).slice(2)}`,
    timestamp: "2026-01-02T03:04:05.000Z",
    cwd: "/tmp",
  };
  const lines = [JSON.stringify(header), ...entries.map((value) => JSON.stringify(value))];
  const text = options.raw ?? `${lines.join("\n")}\n`;
  writeFileSync(path, options.newline === false ? text.trimEnd() : text, "utf8");
}

/** Replace employee.json's generation list with the given files (first is current). */
function setGenerations(root: string, name: string, files: string[]) {
  const metadataPath = join(root, ".rteam", "employees", name, "employee.json");
  const raw = JSON.parse(readFileSync(metadataPath, "utf8")) as Record<string, unknown>;
  const generations = files.map((file, index) => ({
    index: index + 1,
    file,
    status: index === files.length - 1 ? "current" : "archived",
    createdAt: "2026-01-02T03:04:05.000Z",
    ...(index === files.length - 1 ? {} : { archivedAt: "2026-01-02T03:04:06.000Z" }),
    parentFile: index === 0 ? null : files[index - 1],
    compactionId: null,
    reason: index === 0 ? "initial" : "compact",
  }));
  raw.generation = {
    current: files.length,
    currentFile: files[files.length - 1],
    generations,
  };
  writeFileSync(metadataPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
}

function scan(root: string, name = "alice") {
  return scanEmployeeCost(loadEmployee(root, name));
}

test("an empty single generation costs nothing and reports no warnings", () => {
  const workspace = makeWorkspace("rteam-cost-empty-");
  try {
    recruitTestEmployee(workspace, "alice");
    const result = scan(workspace.root);
    assert.equal(result.totalCost, 0);
    assert.equal(result.generationsScanned, 1);
    assert.equal(result.generationsMissing, 0);
    assert.equal(result.entriesCounted, 0);
    assert.deepEqual(result.warnings, []);
    assert.equal(formatCost(result.totalCost), "$0.0000");
  } finally {
    workspace.cleanup();
  }
});

test("cost sums the same four usage sources pi's getSessionStats sums", () => {
  const workspace = makeWorkspace("rteam-cost-sources-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    writeSession(join(sessions, "gen-0001.jsonl"), [
      entry("message", "a1", { role: "assistant", cost: { object: 0.1 } }),
      entry("message", "t1", { role: "toolResult", cost: { number: 0.02 } }),
      entry("compaction", "c1", { cost: { object: 0.05 } }),
      entry("usage", "u1", { cost: { object: 0.01 } }),
      entry("message", "user1", { role: "user" }),
      entry("message", "no-usage", { role: "assistant" }),
    ]);
    setGenerations(workspace.root, "alice", ["sessions/gen-0001.jsonl"]);

    const result = scan(workspace.root);
    assert.equal(Number(result.totalCost.toFixed(6)), 0.18);
    assert.equal(result.entriesCounted, 4);
    assert.equal(result.missingCostEntries, 0);
    assert.equal(formatCost(result.totalCost), "$0.1800");
  } finally {
    workspace.cleanup();
  }
});

test("entries copied into a later generation are counted once", () => {
  const workspace = makeWorkspace("rteam-cost-dedupe-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    const shared = [
      entry("message", "a1", { role: "assistant", cost: { object: 0.4 } }),
      entry("message", "a2", { role: "assistant", cost: { object: 0.05 } }),
      entry("compaction", "c1", { cost: { object: 0.03 } }),
    ];
    writeSession(join(sessions, "gen-0001.jsonl"), shared);
    // gen-0002 copies the retained entries verbatim (same ids), then adds one.
    writeSession(join(sessions, "gen-0002.jsonl"), [
      shared[0],
      shared[1],
      shared[2],
      entry("message", "a3", { role: "assistant", cost: { object: 0.2 } }),
      // A duplicate id inside the same file: first occurrence wins.
      entry("message", "a3", { role: "assistant", cost: { object: 9 } }),
    ]);
    setGenerations(workspace.root, "alice", ["sessions/gen-0001.jsonl", "sessions/gen-0002.jsonl"]);

    const result = scan(workspace.root);
    assert.equal(Number(result.totalCost.toFixed(6)), 0.68);
    assert.equal(result.duplicatesSkipped, 4);
    assert.equal(result.malformedLines, 0);
    assert.ok(result.warnings.some((warning) => warning.code === "cost-duplicate-entries"));
  } finally {
    workspace.cleanup();
  }
});

test("unknown, non-finite and missing costs are reported without failing the scan", () => {
  const workspace = makeWorkspace("rteam-cost-shapes-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    writeSession(join(sessions, "gen-0001.jsonl"), [
      { type: "message", id: "bad1", parentId: null, message: { role: "assistant", usage: { cost: { total: null } } } },
      { type: "message", id: "bad2", parentId: null, message: { role: "assistant", usage: { cost: "free" } } },
      { type: "message", id: "nan", parentId: null, message: { role: "assistant", usage: { cost: Number.NaN } } },
      entry("message", "good", { role: "assistant", cost: { object: 0.5 } }),
    ]);
    setGenerations(workspace.root, "alice", ["sessions/gen-0001.jsonl"]);

    const result = scan(workspace.root);
    assert.equal(result.totalCost, 0.5);
    assert.equal(result.missingCostEntries, 3);
    assert.ok(result.warnings.some((warning) => warning.code === "cost-missing-cost"));
    assert.equal(costTotalOf({ cost: { total: 1.5 } }), 1.5);
    assert.equal(costTotalOf({ cost: 2 }), 2);
    assert.equal(costTotalOf({ cost: { total: "nope" } }), undefined);
    assert.equal(costTotalOf(undefined), undefined);
  } finally {
    workspace.cleanup();
  }
});

test("missing generation files and malformed lines become warnings, and a torn last line is ignored", () => {
  const workspace = makeWorkspace("rteam-cost-broken-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    writeSession(join(sessions, "gen-0001.jsonl"), [entry("message", "a1", { role: "assistant", cost: { object: 0.3 } })]);
    // gen-0002: one good entry, one garbage line, then a torn trailing line.
    writeFileSync(
      join(sessions, "gen-0002.jsonl"),
      [
        JSON.stringify({ type: "session", version: 3, id: "s2", timestamp: "2026-01-02T03:04:07.000Z", cwd: "/tmp" }),
        JSON.stringify(entry("message", "b1", { role: "assistant", cost: { object: 0.2 } })),
        "this is not json",
        '{"type":"message","id":"torn',
      ].join("\n"),
      "utf8",
    );
    setGenerations(workspace.root, "alice", [
      "sessions/gen-0001.jsonl",
      "sessions/gen-0002.jsonl",
      "sessions/gen-0003.jsonl",
    ]);

    const result = scan(workspace.root);
    assert.equal(Number(result.totalCost.toFixed(6)), 0.5);
    assert.equal(result.generationsScanned, 2);
    assert.equal(result.generationsMissing, 1);
    assert.equal(result.malformedLines, 1, "the torn trailing line must not be counted as malformed");
    assert.ok(result.warnings.some((warning) => warning.code === "cost-generation-missing"));
    assert.ok(result.warnings.some((warning) => warning.code === "cost-malformed-lines"));
  } finally {
    workspace.cleanup();
  }
});

test("entries without an id are counted once each and reported", () => {
  const workspace = makeWorkspace("rteam-cost-missing-id-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    writeSession(join(sessions, "gen-0001.jsonl"), [
      entry("message", null, { role: "assistant", cost: { object: 0.1 } }),
      entry("message", "a2", { role: "assistant", cost: { object: 0.2 } }),
    ]);
    setGenerations(workspace.root, "alice", ["sessions/gen-0001.jsonl"]);
    const result = scan(workspace.root);
    assert.equal(Number(result.totalCost.toFixed(6)), 0.3);
    assert.equal(result.missingIdEntries, 1);
    assert.ok(result.warnings.some((warning) => warning.code === "cost-missing-id"));
  } finally {
    workspace.cleanup();
  }
});

test("the scanner handles files larger than one read chunk", () => {
  const workspace = makeWorkspace("rteam-cost-chunks-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    const entries: unknown[] = [];
    for (let index = 0; index < 2_000; index += 1) {
      entries.push(
        entry("message", `m-${index}`, {
          role: "assistant",
          cost: { object: 0.0001 },
          parentId: index === 0 ? null : `m-${index - 1}`,
        }),
      );
    }
    writeSession(join(sessions, "gen-0001.jsonl"), entries);
    setGenerations(workspace.root, "alice", ["sessions/gen-0001.jsonl"]);
    const size = statSize(join(sessions, "gen-0001.jsonl"));
    assert.ok(size > 256 * 1024, `fixture should exceed one chunk, got ${size} bytes`);

    const result = scan(workspace.root);
    assert.equal(result.entriesCounted, 2_000);
    assert.equal(Number(result.totalCost.toFixed(4)), 0.2);
    assert.equal(result.malformedLines, 0);
  } finally {
    workspace.cleanup();
  }
});

test("scanner preserves UTF-8 split across read chunks and skips blank lines", () => {
  const workspace = makeWorkspace("rteam-cost-utf8-");
  try {
    recruitTestEmployee(workspace, "alice");
    const sessions = join(workspace.root, ".rteam", "employees", "alice", "sessions");
    const header = {
      type: "session",
      version: 3,
      id: "s-utf8",
      timestamp: "2026-01-02T03:04:05.000Z",
      cwd: "/tmp",
    };
    // One line larger than the 256 KiB read chunk with multi-byte text; a
    // Buffer.toString chunk boundary would corrupt this JSON.
    const message = entry("message", "utf8-1", {
      role: "assistant",
      cost: { object: 0.1 },
    }) as Record<string, unknown>;
    const messageBody = message.message as Record<string, unknown>;
    messageBody.content = [{ type: "text", text: "中".repeat(200_000) }];
    writeFileSync(
      join(sessions, "gen-0001.jsonl"),
      [JSON.stringify(header), "", JSON.stringify(message), "", ""].join("\n") + "\n",
      "utf8",
    );
    setGenerations(workspace.root, "alice", ["sessions/gen-0001.jsonl"]);

    const result = scan(workspace.root);
    assert.equal(Number(result.totalCost.toFixed(4)), 0.1);
    assert.equal(result.entriesCounted, 1);
    assert.equal(result.malformedLines, 0);
  } finally {
    workspace.cleanup();
  }
});

test("formatCost keeps four decimals", () => {
  assert.equal(formatCost(0), "$0.0000");
  assert.equal(formatCost(1.23456), "$1.2346");
  assert.equal(formatCost(Number.NaN), "-");
});

function statSize(path: string): number {
  return statSync(path).size;
}

void entrySeq;
