import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const TSX = resolve("node_modules/tsx/dist/cli.mjs");
const CLI = resolve("src/cli.ts");
const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [TSX, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, RTEAM_PI_BIN: FAKE_PI, ...env },
  });
  assert.equal(result.error, undefined, String(result.error));
  return result;
}

function assistant(id: string, total: number, parentId: string | null = null) {
  return {
    type: "message",
    id,
    parentId,
    timestamp: "2026-01-02T03:04:05.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "x" }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } },
    },
  };
}

function writeSession(path: string, entries: unknown[]) {
  const header = {
    type: "session",
    version: 3,
    id: `s-${Math.random().toString(16).slice(2)}`,
    timestamp: "2026-01-02T03:04:05.000Z",
    cwd: "/tmp",
  };
  writeFileSync(path, `${[JSON.stringify(header), ...entries.map((e) => JSON.stringify(e))].join("\n")}\n`, "utf8");
}

function setGenerations(root: string, name: string, files: string[]) {
  const metadataPath = join(root, ".rteam", "employees", name, "employee.json");
  const raw = JSON.parse(readFileSync(metadataPath, "utf8")) as Record<string, unknown>;
  raw.generation = {
    current: files.length,
    currentFile: files[files.length - 1],
    generations: files.map((file, index) => ({
      index: index + 1,
      file,
      status: index === files.length - 1 ? "current" : "archived",
      createdAt: "2026-01-02T03:04:05.000Z",
      ...(index === files.length - 1 ? {} : { archivedAt: "2026-01-02T03:04:06.000Z" }),
      parentFile: index === 0 ? null : files[index - 1],
      compactionId: null,
      reason: index === 0 ? "initial" : "compact",
    })),
  };
  writeFileSync(metadataPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
}

function makeCompany(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  assert.equal(run(root, ["init"]).status, 0);
  return { root, globalAgentDir };
}

function recruit(root: string, name: string, globalAgentDir: string) {
  const result = run(root, ["recruit", name, "--global-agent-dir", globalAgentDir]);
  assert.equal(result.status, 0, result.stderr);
}

/** two generations; gen-0002 copies gen-0001's entries and adds one */
function seedGenerations(root: string, name: string) {
  const sessions = join(root, ".rteam", "employees", name, "sessions");
  const shared = [assistant("a1", 0.4), assistant("a2", 0.1, "a1")];
  writeSession(join(sessions, "gen-0001.jsonl"), shared);
  writeSession(join(sessions, "gen-0002.jsonl"), [...shared, assistant("a3", 0.25, "a2")]);
  setGenerations(root, name, ["sessions/gen-0001.jsonl", "sessions/gen-0002.jsonl"]);
}

test("status shows a COST column after CONFIG and a deduplicated total in --json", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cost-status-");
  try {
    recruit(root, "alice", globalAgentDir);
    seedGenerations(root, "alice");

    const table = run(root, ["status", "alice"]);
    assert.equal(table.status, 0, table.stderr);
    const lines = table.stdout.trim().split("\n");
    assert.equal(lines[0], "NAME\tACTIVE\tBUSY\tGEN\tMODEL\tTHINKING\tCONFIG\tCOST\tCONTEXT\tACTIVITY");
    const row = (lines[1] ?? "").split("\t");
    assert.equal(row[0], "alice");
    assert.equal(row[6], "-", "CONFIG keeps its index (COST is appended after it)");
    assert.equal(row[7], "$0.7500");
    assert.equal(row.length, 10);

    const json = run(root, ["status", "alice", "--json"]);
    assert.equal(json.status, 0, json.stderr);
    const status = (JSON.parse(json.stdout) as Array<{ status: Record<string, unknown> }>)[0]?.status;
    assert.ok(status);
    // `cost` is pi's current-session figure (the fake pi reports 0.002);
    // `totalCost` is rteam's deduplicated scan across generations.
    assert.equal(status.cost, 0.002);
    assert.equal(status.totalCost, 0.75);

    // list is unchanged: no cost column.
    const list = run(root, ["list"]);
    assert.equal(list.status, 0);
    assert.equal(list.stdout.trim().split("\n")[0], "NAME\tACTIVE\tGEN\tGENERATIONS\tDESCRIPTION");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("show prints the total cost and --json exposes totalCost", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cost-show-");
  try {
    recruit(root, "alice", globalAgentDir);
    seedGenerations(root, "alice");

    const text = run(root, ["show", "alice"]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Total cost: \$0\.7500 \(all generations, deduplicated\)/);

    const json = run(root, ["show", "alice", "--json"]);
    assert.equal(json.status, 0, json.stderr);
    const parsed = JSON.parse(json.stdout) as {
      totalCost?: number;
      costScan?: { totalCost: number; duplicatesSkipped: number };
    };
    assert.equal(parsed.totalCost, 0.75);
    assert.equal(parsed.costScan?.totalCost, 0.75);
    assert.equal(parsed.costScan?.duplicatesSkipped, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a broken generation only adds a warning; status stays successful and other employees are unaffected", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cost-broken-");
  try {
    recruit(root, "alice", globalAgentDir);
    const sessions = join(root, ".rteam", "employees", "alice", "sessions");
    // Two generations with independent entries: dropping one must drop its cost.
    writeSession(join(sessions, "gen-0001.jsonl"), [assistant("old-1", 0.4)]);
    writeSession(join(sessions, "gen-0002.jsonl"), [assistant("new-1", 0.1)]);
    setGenerations(root, "alice", ["sessions/gen-0001.jsonl", "sessions/gen-0002.jsonl"]);
    recruit(root, "bob", globalAgentDir);
    // Record a generation that does not exist on disk.
    const metadataPath = join(root, ".rteam", "employees", "alice", "employee.json");
    const raw = JSON.parse(readFileSync(metadataPath, "utf8")) as {
      generation: { generations: Array<{ file: string }> };
    };
    raw.generation.generations[0] = { ...raw.generation.generations[0], file: "sessions/gen-9999.jsonl" };
    writeFileSync(metadataPath, `${JSON.stringify(raw, null, 2)}\n`, "utf8");

    const result = run(root, ["status", "--all"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Generation 1 \(sessions\/gen-9999\.jsonl\) is missing/);
    const rows = result.stdout.trim().split("\n").slice(1).map((line) => line.split("\t"));
    assert.equal(rows.find((row) => row[0] === "alice")?.[7], "$0.1000");
    assert.equal(rows.find((row) => row[0] === "bob")?.[7], "$0.0000");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("total cost survives a rename", () => {
  const { root, globalAgentDir } = makeCompany("rteam-cost-rename-");
  try {
    recruit(root, "alice", globalAgentDir);
    seedGenerations(root, "alice");
    const before = run(root, ["status", "alice", "--json"]);
    const beforeCost = (JSON.parse(before.stdout) as Array<{ status: { totalCost: number } }>)[0]?.status.totalCost;
    assert.equal(beforeCost, 0.75);

    const renamed = run(root, ["rename", "alice", "carol"]);
    assert.equal(renamed.status, 0, renamed.stderr);

    const after = run(root, ["status", "carol", "--json"]);
    assert.equal(after.status, 0, after.stderr);
    const afterCost = (JSON.parse(after.stdout) as Array<{ status: { totalCost: number } }>)[0]?.status.totalCost;
    assert.equal(afterCost, 0.75);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
