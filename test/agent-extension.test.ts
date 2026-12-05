import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createRteamAgentExtension,
  type RteamExtensionModel,
  type RteamModelRegistry,
  type RteamPiApi,
  type RteamToolContext,
  type RteamToolDefinition,
} from "../src/agent-extension.js";
import { agentExtensionIdentity } from "../src/scaffold.js";
import { loadEmployee } from "../src/employee.js";
import { updateEmployee } from "../src/operations.js";
import { readCompactRequest } from "../src/compact-request.js";
import { handoffPath } from "../src/handoff.js";
import { getEmployeeStatus } from "../src/runtime.js";
import type { ConsultManyResult, CompactResult, DelegateResult } from "../src/runtime.js";
import type { TargetProgress } from "../src/progress.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

interface BehaviorStubs {
  registry?: RteamModelRegistry;
  currentModel?: RteamExtensionModel;
  /** Return value of `setModel`; defaults to true. */
  setModelResult?: boolean;
  /** Current pi thinking level; defaults to "off". */
  thinkingLevel?: string;
  /** Delay each stubbed delegation, to observe parallel execution. */
  delegateSleepMs?: number;
  /** Targets whose stubbed delegation rejects. */
  delegateFailTargets?: string[];
  /** Progress snapshots the stubbed delegation reports for a target. */
  progressFor?: (target: string) => TargetProgress[];
  /** Throw from `ui.setWidget` to prove a broken TUI cannot break a delegate. */
  uiThrows?: boolean;
  /** Error code the stubbed delegation throws for `delegateFailTargets`. */
  delegateErrorCode?: string;
}

/** Peak number of stubbed delegations that were in flight at the same time. */
interface DelegateConcurrency {
  active: number;
  peak: number;
}

interface Harness {
  tool: RteamToolDefinition;
  handlers: Map<string, Array<(event: any, ctx: any) => unknown>>;
  api: RteamPiApi;
  behavior: {
    models: RteamExtensionModel[];
    thinkingLevels: string[];
  };
  concurrency: DelegateConcurrency;
  /** Every `pi.appendEntry` call (persisted custom entries). */
  entries: Array<{ customType: string; data?: unknown }>;
  calls: {
    delegate: Array<{ target: string; input: unknown; options: unknown }>;
    consult: Array<{ targets: string[]; input: unknown; options: unknown }>;
    compact: Array<{ target: string; options: unknown }>;
    status: Array<{ target: string; options: unknown }>;
  };
}

function makeHarness(workspaceRoot: string, name: string, stubs: BehaviorStubs = {}): Harness {
  const identity = agentExtensionIdentity(workspaceRoot, name);
  const calls: Harness["calls"] = { delegate: [], consult: [], compact: [], status: [] };
  const behavior: Harness["behavior"] = { models: [], thinkingLevels: [] };
  let thinkingLevel = stubs.thinkingLevel ?? "off";
  const toolRef: { value?: RteamToolDefinition } = {};
  const concurrency: DelegateConcurrency = { active: 0, peak: 0 };
  const entries: Harness["entries"] = [];
  const handlers = new Map<string, Array<(event: any, ctx: any) => unknown>>();
  const api: RteamPiApi = {
    setModel: async (model: RteamExtensionModel) => {
      behavior.models.push(model);
      return stubs.setModelResult ?? true;
    },
    getThinkingLevel: () => thinkingLevel,
    setThinkingLevel: (level: string) => {
      behavior.thinkingLevels.push(level);
      thinkingLevel = level;
    },
    registerTool(definition) {
      toolRef.value = definition;
    },
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => undefined;
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push(data === undefined ? { customType } : { customType, data });
      return "entry-id";
    },
  };
  const delegateStub = async (
    _workspace: string,
    target: string,
    input: unknown,
    options: unknown,
  ): Promise<DelegateResult> => {
    calls.delegate.push({ target, input, options });
    const onProgress = (options as { onProgress?: (progress: TargetProgress) => void } | undefined)?.onProgress;
    if (onProgress !== undefined && stubs.progressFor !== undefined) {
      for (const progress of stubs.progressFor(target)) onProgress(progress);
    }
    concurrency.active += 1;
    concurrency.peak = Math.max(concurrency.peak, concurrency.active);
    try {
      if (stubs.delegateSleepMs) await new Promise((r) => setTimeout(r, stubs.delegateSleepMs));
      if (stubs.delegateFailTargets?.includes(target)) {
        throw Object.assign(new Error(`stub failure for ${target}`), {
          code: stubs.delegateErrorCode ?? "TASK_FAILED",
        });
      }
    } finally {
      concurrency.active -= 1;
    }
    return {
      target,
      from: "alice",
      text: `delegated:${target}`,
      usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: 0.001 },
      aborted: false,
      sessionFile: join(identity.employeeDir, "sessions", "gen-0001.jsonl"),
      generation: 1,
      compactions: 0,
      elapsedMs: 1,
      uiWarnings: [],
    } satisfies DelegateResult;
  };
  const factory = createRteamAgentExtension(identity, {
    operations: {
      delegateEmployee: delegateStub as never,
      delegateMany: (async (
        _workspace: string,
        targets: readonly string[],
        input: unknown,
        options: unknown,
      ) => {
        const settled = await Promise.all(
          targets.map(async (target) => {
            try {
              return { target, result: await delegateStub(_workspace, target, input, options) };
            } catch (error) {
              return {
                target,
                error: (error as Error).message,
                ...((error as { code?: string }).code === undefined
                  ? {}
                  : { code: (error as { code?: string }).code }),
              };
            }
          }),
        );
        return settled;
      }) as never,
      consultMany: (async (_workspace: string, targets: string[], input: unknown, options: unknown) => {
        calls.consult.push({ targets, input, options });
        return targets.map((target) => ({
          target,
          result: {
            target,
            from: "alice",
            text: `consulted:${target}`,
            generation: 1,
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: 0 },
            aborted: false,
            elapsedMs: 1,
            uiWarnings: [],
          },
        })) satisfies ConsultManyResult[];
      }) as never,
      getEmployeeStatus: (async (_workspace: string, target: string, options: unknown) => {
        calls.status.push({ target, options });
        return {
          target,
          active: true,
          busy: false,
          generation: 1,
          sessionFile: join(identity.employeeDir, "sessions", "gen-0001.jsonl"),
          model: "stub/stub-model",
          thinking: "medium",
          configuredModel: "stub/stub-model",
          configuredThinking: "medium",
          contextUsage: { tokens: 12_300, contextWindow: 200_000, percent: 6.15 },
          tokens: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: 0.002 },
          cost: 0.002,
          totalCost: 0.004,
          uiWarnings: [],
        };
      }) as never,
      compactEmployee: (async (_workspace: string, target: string, options: unknown) => {
        calls.compact.push({ target, options });
        return {
          target,
          oldGeneration: 1,
          newGeneration: 2,
          oldFile: "sessions/gen-0001.jsonl",
          newFile: "sessions/gen-0002.jsonl",
          compaction: { summary: "s", firstKeptEntryId: "x", tokensBefore: 1 },
          built: { record: {} },
          elapsedMs: 1,
        } as CompactResult;
      }) as never,
    },
  });
  factory(api);
  assert.ok(toolRef.value);
  return { tool: toolRef.value, handlers, api, behavior, calls, concurrency, entries };
}

function makeContext(
  mode: RteamToolContext["mode"],
  cwd = process.cwd(),
  stubs: BehaviorStubs = {},
) {
  const compactions: unknown[] = [];
  const notifications: string[] = [];
  const widgets: Array<{ key: string; lines: string[] | undefined }> = [];
  const statuses: Array<{ key: string; text: string | undefined }> = [];
  let shutdowns = 0;
  let aborts = 0;
  const context: RteamToolContext = {
    mode,
    cwd,
    ui: {
      notify(message) {
        notifications.push(message);
      },
      setWidget(key, lines) {
        widgets.push({ key, lines: lines === undefined ? undefined : [...lines] });
        if (stubs.uiThrows) throw new Error("tui exploded");
      },
      setStatus(key, text) {
        statuses.push({ key, text });
      },
    },
    compact(options) {
      compactions.push(options);
    },
    abort() {
      aborts += 1;
    },
    shutdown() {
      shutdowns += 1;
    },
  };
  return {
    context,
    compactions,
    notifications,
    widgets,
    statuses,
    get shutdowns() {
      return shutdowns;
    },
    get aborts() {
      return aborts;
    },
  };
}

async function invoke(
  harness: Harness,
  params: Record<string, unknown>,
  ctx: RteamToolContext,
) {
  return harness.tool.execute("call-1", params, undefined, undefined, ctx);
}

/** Extension with the default operations (no stubs), for real error paths. */
async function invokeDefaultOps(
  workspaceRoot: string,
  name: string,
  params: Record<string, unknown>,
  ctx: RteamToolContext,
) {
  const factory = createRteamAgentExtension(agentExtensionIdentity(workspaceRoot, name), {});
  let tool: RteamToolDefinition | undefined;
  factory({
    registerTool: (definition: RteamToolDefinition) => {
      tool = definition;
    },
    on: () => () => undefined,
  } as unknown as RteamPiApi);
  assert.ok(tool);
  return tool.execute("call-default", params, undefined, undefined, ctx);
}

/** `status` wired to the real getEmployeeStatus but pointed at the fake pi binary. */
async function invokeWithStatusProbe(
  workspaceRoot: string,
  name: string,
  env: NodeJS.ProcessEnv,
  params: Record<string, unknown>,
  ctx: RteamToolContext,
) {
  const factory = createRteamAgentExtension(agentExtensionIdentity(workspaceRoot, name), {
    operations: {
      getEmployeeStatus: ((root: string, target: string, options: unknown) =>
        getEmployeeStatus(root, target, {
          ...(options as Record<string, unknown>),
          piCommand: [process.execPath, resolve("test/fixtures/fake-pi.mjs")],
          env,
        })) as never,
    },
  });
  let tool: RteamToolDefinition | undefined;
  factory({
    registerTool: (definition: RteamToolDefinition) => {
      tool = definition;
    },
    on: () => () => undefined,
  } as unknown as RteamPiApi);
  assert.ok(tool);
  return tool.execute("call-probe", params, undefined, undefined, ctx);
}

async function fire(harness: Harness, event: string, payload: unknown, ctx: RteamToolContext) {
  let result: unknown;
  for (const handler of harness.handlers.get(event) ?? []) result = await handler(payload, ctx);
  return result;
}

test("rteam tool lists employees and blocks protected write/edit/bash calls", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const listed = await invoke(harness, { action: "list" }, fake.context);
    assert.equal(listed.isError, undefined);
    assert.match(listed.content[0]?.text ?? "", /alice: active/);

    const writeBlocked = await fire(
      harness,
      "tool_call",
      { toolName: "write", input: { path: ".rteam/evil.txt" } },
      fake.context,
    );
    assert.equal((writeBlocked as { block?: boolean } | undefined)?.block, true);

    const editBlocked = await fire(
      harness,
      "tool_call",
      { toolName: "edit", input: { file_path: join(workspace.root, ".rteam", "x") } },
      fake.context,
    );
    assert.equal((editBlocked as { block?: boolean } | undefined)?.block, true);

    const bashBlocked = await fire(
      harness,
      "tool_call",
      { toolName: "bash", input: { command: "echo pwned > .rteam/evil.txt" } },
      fake.context,
    );
    assert.equal((bashBlocked as { block?: boolean } | undefined)?.block, true);

    const bashRead = await fire(
      harness,
      "tool_call",
      { toolName: "bash", input: { command: "cat .rteam/company.json" } },
      fake.context,
    );
    assert.equal(bashRead, undefined);

    const outside = await fire(
      harness,
      "tool_call",
      { toolName: "write", input: { path: "notes.txt" } },
      fake.context,
    );
    assert.equal(outside, undefined);
  } finally {
    workspace.cleanup();
  }
});

test("only a manage employee may change the company directory through tools", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    recruitTestEmployee(workspace, "carol", { permissions: { manage: true } });

    const call = (harness: ReturnType<typeof makeHarness>, toolName: string, input: unknown) =>
      fire(harness, "tool_call", { toolName, input }, makeContext("rpc", workspace.root).context);

    // Non-manage employees keep the original guard behaviour: write/edit inside
    // the company directory are blocked, and reading it from bash is fine.
    for (const name of ["alice", "bob"]) {
      const harness = makeHarness(workspace.root, name);
      for (const [toolName, input] of [
        ["write", { path: ".rteam/company.json" }],
        ["edit", { file_path: ".rteam/employees/bob/employee.json" }],
        ["write", { path: ".rteam/employees/bob/new-dir/new-file.json" }],
      ] as const) {
        const result = (await call(harness, toolName, input)) as { block?: boolean } | undefined;
        assert.equal(result?.block, true, `${name} ${toolName}`);
      }
      assert.equal(await call(harness, "bash", { command: "cat .rteam/company.json" }), undefined, `${name} bash read`);
      assert.equal(await call(harness, "write", { path: "src/app.ts" }), undefined, `${name} outside`);
    }

    // The manage employee is never blocked, for any of the company paths…
    const manager = makeHarness(workspace.root, "carol");
    for (const [toolName, input] of [
      ["write", { path: ".rteam/company.json" }],
      ["edit", { file_path: ".rteam/employees/bob/employee.json" }],
      ["write", { path: ".rteam/employees/bob/settings.json" }],
      ["write", { path: ".rteam/employees/bob/brand-new/sub/dir/file.json" }],
      ["write", { path: join(workspace.root, ".rteam", "locks", ".company") }],
    ] as const) {
      assert.equal(await call(manager, toolName, input), undefined, `${toolName} ${JSON.stringify(input)}`);
    }
    // …including the bash heuristic, which only exists to protect the directory
    // from employees that may not write there.
    assert.equal(
      await call(manager, "bash", { command: "rm -rf .rteam/employees/bob/sessions/tmp" }),
      undefined,
    );
    // Paths outside the company directory are unaffected for everyone.
    for (const name of ["alice", "carol"]) {
      assert.equal(await call(makeHarness(workspace.root, name), "write", { path: "src/app.ts" }), undefined);
    }
  } finally {
    workspace.cleanup();
  }
});

test("the manage permission is re-read on every tool call and fails closed", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "carol", { permissions: { manage: true } });
    const harness = makeHarness(workspace.root, "carol");
    const fake = makeContext("rpc", workspace.root);
    const attempt = () =>
      fire(harness, "tool_call", { toolName: "write", input: { path: ".rteam/company.json" } }, fake.context);

    assert.equal(await attempt(), undefined, "manage is on");

    // Revoking the permission takes effect immediately (no restart, no cache).
    const metadataPath = join(workspace.root, ".rteam", "employees", "carol", "employee.json");
    const metadata = JSON.parse(readFileSync(metadataPath, "utf8")) as { permissions: Record<string, boolean> };
    metadata.permissions.manage = false;
    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    assert.equal(((await attempt()) as { block?: boolean } | undefined)?.block, true, "manage is off");

    // A broken profile also denies (fail closed) instead of throwing.
    writeFileSync(metadataPath, "{ not json", "utf8");
    assert.equal(((await attempt()) as { block?: boolean } | undefined)?.block, true, "unreadable profile");

    // Restoring the permission works again without a restart.
    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    metadata.permissions.manage = true;
    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
    assert.equal(await attempt(), undefined, "manage is back");
  } finally {
    workspace.cleanup();
  }
});

test("status action returns stable JSON for the target employee without starting a task", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const result = await invoke(harness, { action: "status", target: "bob" }, fake.context);
    assert.equal(result.isError, undefined, result.content[0]?.text);
    const text = result.content[0]?.text ?? "";
    // Machine-parseable, not a "6.15%" string.
    const parsed = JSON.parse(text) as Record<string, unknown>;
    assert.equal(parsed.target, "bob");
    assert.deepEqual(parsed.contextUsage, { tokens: 12_300, contextWindow: 200_000, percent: 6.15 });
    assert.equal(parsed.active, true);
    assert.equal(parsed.busy, false);
    assert.equal(parsed.generation, 1);
    assert.equal(parsed.model, "stub/stub-model");
    assert.equal(parsed.thinking, "medium");
    assert.equal(parsed.configuredModel, "stub/stub-model");
    assert.equal(parsed.configuredThinking, "medium");
    assert.equal(parsed.cost, 0.002);
    assert.equal(parsed.totalCost, 0.004);
    assert.deepEqual(parsed.tokens, {
      input: 10,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 30,
      cost: 0.002,
    });
    assert.deepEqual(parsed.uiWarnings, []);

    // The tool details mirror the JSON, and the probe received the real target.
    const details = result.details as { action?: string; target?: string; result?: { target?: string } } | undefined;
    assert.equal(details?.action, "status");
    assert.equal(details?.target, "bob");
    assert.equal(details?.result?.target, "bob");
    assert.deepEqual(harness.calls.status.map((call) => call.target), ["bob"]);

    // Read-only: no delegation, no compaction, no transcript entries, no UI.
    assert.deepEqual(harness.calls.delegate, []);
    assert.deepEqual(harness.calls.consult, []);
    assert.deepEqual(harness.calls.compact, []);
    assert.equal(harness.entries.length, 0);
    assert.deepEqual(fake.widgets, []);
    assert.deepEqual(fake.statuses, []);
    assert.deepEqual(fake.notifications, []);

    // An employee may inspect itself as well.
    const self = await invoke(harness, { action: "status", target: "alice" }, fake.context);
    assert.equal(self.isError, undefined, self.content[0]?.text);
    assert.equal((JSON.parse(self.content[0]?.text ?? "{}") as { target?: string }).target, "alice");
  } finally {
    workspace.cleanup();
  }
});

test("status action needs no permission and validates the target", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice", {
      permissions: { delegate: false, consult: false, compactSelf: false, compactOthers: false, manage: false },
    });
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    // No manage/delegate permissions at all: reading status still works.
    const allowed = await invoke(harness, { action: "status", target: "bob" }, fake.context);
    assert.equal(allowed.isError, undefined, allowed.content[0]?.text);

    const missing = await invoke(harness, { action: "status" }, fake.context);
    assert.equal(missing.isError, true);
    assert.match(missing.content[0]?.text ?? "", /target is required for status/);
    assert.equal(harness.calls.status.length, 1, "a rejected call must not probe");

    const many = await invoke(harness, { action: "status", target: ["bob", "alice"] }, fake.context);
    assert.equal(many.isError, true);
    assert.match(many.content[0]?.text ?? "", /exactly one employee/);

    const wrongType = await invoke(harness, { action: "status", target: 42 }, fake.context);
    assert.equal(wrongType.isError, true);
    assert.match(wrongType.content[0]?.text ?? "", /INVALID_INPUT/);
    assert.equal(harness.calls.status.length, 1);
  } finally {
    workspace.cleanup();
  }
});

test("status action reports an unknown employee as an error", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    // Default operations: the real EMPLOYEE_NOT_FOUND path is covered.
    const result = await invokeDefaultOps(
      workspace.root,
      "alice",
      { action: "status", target: "nobody" },
      makeContext("rpc", workspace.root).context,
    );
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /EMPLOYEE_NOT_FOUND/);
    assert.match(result.content[0]?.text ?? "", /does not exist/);
  } finally {
    workspace.cleanup();
  }
});

test("status action surfaces real pi context usage read-only (normal, null, missing window)", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace, "alice");
    const sessionBefore = readFileSync(recruited.sessionFile, "utf8");
    const context = makeContext("rpc", workspace.root).context;
    const fakeEnv = (name: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
      FAKE_PI_LOG: join(workspace.root, name),
      ...extra,
    });

    const run = async (params: {
      log: string;
      env: NodeJS.ProcessEnv;
    }): Promise<Record<string, unknown>> => {
      const result = await invokeWithStatusProbe(workspace.root, "alice", params.env, {
        action: "status",
        target: "alice",
      }, context);
      assert.equal(result.isError, undefined, result.content[0]?.text);
      return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
    };

    // pi reports a complete usage object: tokens + window + percent pass through.
    const normal = await run({
      log: "status-normal.log",
      env: fakeEnv("status-normal.log", {
        FAKE_PI_CONTEXT_WINDOW: "200000",
        FAKE_PI_CONTEXT_TOKENS_STEPS: "12300",
      }),
    });
    assert.deepEqual(normal.contextUsage, { tokens: 12_300, contextWindow: 200_000, percent: 6.15 });
    assert.equal(normal.model, "fake/fake-model");
    assert.equal(normal.active, true);
    assert.equal(normal.busy, false);
    assert.equal(normal.generation, 1);
    assert.equal(typeof normal.cost, "number");

    // Post-compaction: pi returns null tokens/percent. Never turned into 0%.
    const nullUsage = await run({
      log: "status-null.log",
      env: fakeEnv("status-null.log", { FAKE_PI_CONTEXT_USAGE: "null" }),
    });
    assert.deepEqual(nullUsage.contextUsage, { tokens: null, contextWindow: 1_000, percent: null });

    // No usage at all: the window from get_state is reported, with no invented percent.
    const missing = await run({
      log: "status-missing.log",
      env: fakeEnv("status-missing.log", {
        FAKE_PI_CONTEXT_USAGE: "missing",
        FAKE_PI_CONTEXT_WINDOW: "200000",
      }),
    });
    assert.deepEqual(missing.contextUsage, { contextWindow: 200_000 });

    // The probe is read-only: RTEAM_APPLY_BEHAVIOR=0 in every child, and the
    // target session file is byte-identical afterwards.
    for (const log of ["status-normal.log", "status-null.log", "status-missing.log"]) {
      const entries = readFileSync(join(workspace.root, log), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const start = entries.find((entry) => entry.event === "start");
      assert.ok(start, `fake pi start record missing in ${log}`);
      assert.equal(start.applyBehavior, "0");
      assert.equal(start.mode, "rpc");
    }
    assert.equal(readFileSync(recruited.sessionFile, "utf8"), sessionBefore);
  } finally {
    workspace.cleanup();
  }
});

test("permissions gate delegate, consult, compact_other, and manage actions", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    updateEmployee(workspace.root, "alice", {
      permissions: { delegate: false, consult: false, compactOthers: false, manage: false },
    });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc");

    for (const params of [
      { action: "delegate", target: "bob", task: "x" },
      { action: "consult", target: "bob", question: "x" },
      { action: "compact", target: "bob" },
      { action: "recruit", target: "carol" },
      { action: "clone", target: "bob", name: "carol" },
    ]) {
      const result = await invoke(harness, params, fake.context);
      assert.equal(result.isError, true);
      assert.match(result.content[0]?.text ?? "", /PERMISSION_DENIED/);
    }

    updateEmployee(workspace.root, "alice", {
      permissions: { delegate: true, consult: true, compactOthers: true, manage: true },
    });
    const delegated = await invoke(
      harness,
      { action: "delegate", target: "bob", task: "do work", expectedOutput: "report" },
      fake.context,
    );
    assert.equal(delegated.isError, undefined);
    assert.match(delegated.content[0]?.text ?? "", /delegated:bob/);
    assert.equal(harness.calls.delegate[0]?.target, "bob");

    const consulted = await invoke(
      harness,
      { action: "consult", target: ["bob"], question: "what?" },
      fake.context,
    );
    assert.equal(consulted.isError, undefined);
    assert.match(consulted.content[0]?.text ?? "", /consulted:bob/);

    const compacted = await invoke(harness, { action: "compact", target: "bob" }, fake.context);
    assert.equal(compacted.isError, undefined);
    assert.match(compacted.content[0]?.text ?? "", /generation 1 -> 2/);
    assert.equal(harness.calls.compact[0]?.target, "bob");

    const selfDelegate = await invoke(
      harness,
      { action: "delegate", target: "alice", task: "x" },
      fake.context,
    );
    assert.equal(selfDelegate.isError, true);
    assert.match(selfDelegate.content[0]?.text ?? "", /cannot delegate to itself/);
  } finally {
    workspace.cleanup();
  }
});

test("manage actions recruit, update, show, history, and fire through the tool", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_GLOBAL_AGENT_DIR;
  try {
    recruitTestEmployee(workspace, "alice");
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    process.env.RTEAM_GLOBAL_AGENT_DIR = workspace.globalAgentDir;
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const recruited = await invoke(
      harness,
      { action: "recruit", target: "carol", description: "managed employee" },
      fake.context,
    );
    assert.equal(recruited.isError, undefined, recruited.content[0]?.text);
    assert.match(recruited.content[0]?.text ?? "", /Recruited carol/);

    const updated = await invoke(
      harness,
      { action: "update", target: "carol", description: "updated by alice" },
      fake.context,
    );
    assert.equal(updated.isError, undefined, updated.content[0]?.text);
    assert.match(updated.content[0]?.text ?? "", /Updated carol/);

    const shown = await invoke(harness, { action: "show", target: "carol" }, fake.context);
    assert.equal(shown.isError, undefined);
    assert.match(shown.content[0]?.text ?? "", /updated by alice/);

    const history = await invoke(harness, { action: "history", target: "carol" }, fake.context);
    assert.equal(history.isError, undefined);
    assert.match(history.content[0]?.text ?? "", /gen-0001/);

    const fired = await invoke(harness, { action: "fire", target: "carol" }, fake.context);
    assert.equal(fired.isError, undefined);
    assert.match(fired.content[0]?.text ?? "", /Fired carol/);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_GLOBAL_AGENT_DIR;
    else process.env.RTEAM_GLOBAL_AGENT_DIR = previous;
    workspace.cleanup();
  }
});

test("clone action copies an idle employee and refuses self-clone and bad params", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice", { description: "source employee" });
    recruitTestEmployee(workspace, "bob", { description: "copy me" });
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const cloned = await invoke(harness, { action: "clone", target: "bob", name: "carol" }, fake.context);
    assert.equal(cloned.isError, undefined, cloned.content[0]?.text);
    assert.match(cloned.content[0]?.text ?? "", /Cloned bob -> carol/);
    const cloneDetails = cloned.details as
      | { result?: { name?: string; generation?: number; employeeDir?: string } }
      | undefined;
    assert.equal(cloneDetails?.result?.name, "carol");
    assert.equal(cloneDetails?.result?.generation, 1);
    const clonedEmployee = loadEmployee(workspace.root, "carol");
    assert.equal(clonedEmployee.metadata.name, "carol");
    assert.equal(clonedEmployee.metadata.description, "copy me");
    assert.deepEqual(
      readdirSync(join(workspace.root, ".rteam", "employees", "carol", "sessions")),
      ["gen-0001.jsonl"],
    );

    // An employee holds its own lock, so cloning itself is rejected up front.
    const self = await invoke(harness, { action: "clone", target: "alice", name: "dave" }, fake.context);
    assert.equal(self.isError, true);
    assert.match(self.content[0]?.text ?? "", /cannot clone itself/);
    assert.equal(existsSync(join(workspace.root, ".rteam", "employees", "dave")), false);

    const missingName = await invoke(harness, { action: "clone", target: "bob" }, fake.context);
    assert.equal(missingName.isError, true);
    assert.match(missingName.content[0]?.text ?? "", /requires name/);

    const manyTargets = await invoke(
      harness,
      { action: "clone", target: ["bob", "carol"], name: "dave" },
      fake.context,
    );
    assert.equal(manyTargets.isError, true);
    assert.match(manyTargets.content[0]?.text ?? "", /exactly one employee/);

    const conflict = await invoke(harness, { action: "clone", target: "bob", name: "carol" }, fake.context);
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0]?.text ?? "", /already exists/);
  } finally {
    workspace.cleanup();
  }
});

test("clone action fails fast when the source is busy", async () => {
  const workspace = makeWorkspace();
  const { createEmployeeLock } = await import("../src/lock.js");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const lock = createEmployeeLock(join(workspace.root, ".rteam"), "bob");
    const handle = await lock.acquire({ timeoutMs: 2_000 });
    try {
      const started = Date.now();
      const result = await invoke(
        harness,
        { action: "clone", target: "bob", name: "carol", lockTimeoutSeconds: 1 },
        fake.context,
      );
      assert.equal(result.isError, true);
      assert.match(result.content[0]?.text ?? "", /EMPLOYEE_BUSY/);
      assert.ok(Date.now() - started < 10_000, "a busy clone must not queue behind the task");
      assert.equal(existsSync(join(workspace.root, ".rteam", "employees", "carol")), false);
    } finally {
      await handle.release();
    }
  } finally {
    workspace.cleanup();
  }
});

test("rename action hard-renames another employee and refuses self-rename", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const renamed = await invoke(harness, { action: "rename", target: "bob", name: "carol" }, fake.context);
    assert.equal(renamed.isError, undefined, renamed.content[0]?.text);
    assert.match(renamed.content[0]?.text ?? "", /Renamed bob -> carol/);
    const details = renamed.details as { result?: { newName?: string } } | undefined;
    assert.equal(details?.result?.newName, "carol");
    assert.equal(loadEmployee(workspace.root, "carol").metadata.name, "carol");

    const self = await invoke(harness, { action: "rename", target: "alice", name: "zed" }, fake.context);
    assert.equal(self.isError, true);
    assert.match(self.content[0]?.text ?? "", /cannot rename itself/);

    const missing = await invoke(harness, { action: "rename", target: "carol" }, fake.context);
    assert.equal(missing.isError, true);
    assert.match(missing.content[0]?.text ?? "", /requires name/);

    const conflict = await invoke(harness, { action: "rename", target: "carol", name: "alice" }, fake.context);
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0]?.text ?? "", /already exists/);
  } finally {
    workspace.cleanup();
  }
});

test("rename action fails fast when the target employee is busy", async () => {
  const workspace = makeWorkspace();
  const { createEmployeeLock } = await import("../src/lock.js");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const lock = createEmployeeLock(join(workspace.root, ".rteam"), "bob");
    const handle = await lock.acquire({ timeoutMs: 2_000 });
    try {
      const started = Date.now();
      const result = await invoke(
        harness,
        { action: "rename", target: "bob", name: "carol", lockTimeoutSeconds: 1 },
        fake.context,
      );
      assert.equal(result.isError, true);
      assert.match(result.content[0]?.text ?? "", /EMPLOYEE_BUSY/);
      assert.ok(Date.now() - started < 10_000, "a busy rename must not queue behind the task");
      assert.equal(existsSync(join(workspace.root, ".rteam", "employees", "carol")), false);
    } finally {
      await handle.release();
    }
  } finally {
    workspace.cleanup();
  }
});

test("compact_self in TUI runs at turn_end and writes a managed handoff", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_HANDOFF_PATH;
  try {
    const recruited = recruitTestEmployee(workspace);
    const handoff = handoffPath(recruited.employee.employeeDir);
    process.env.RTEAM_HANDOFF_PATH = handoff;
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("tui");

    const scheduled = await invoke(harness, { action: "compact", target: "self" }, fake.context);
    assert.equal(scheduled.isError, undefined);
    assert.match(scheduled.content[0]?.text ?? "", /next safe point/);
    assert.equal(fake.compactions.length, 0);

    await fire(harness, "turn_end", {}, fake.context);
    assert.equal(fake.compactions.length, 1);

    await fire(
      harness,
      "session_compact",
      { compactionEntry: { id: "compact-1" }, reason: "manual" },
      fake.context,
    );
    assert.equal(fake.shutdowns, 1);
    assert.equal(existsSync(handoff), true);
    const record = JSON.parse(readFileSync(handoff, "utf8")) as Record<string, unknown>;
    assert.equal(record.ok, true);
    assert.equal(record.compactionId, "compact-1");

    await fire(
      harness,
      "session_compact",
      { compactionEntry: { id: "compact-2" }, reason: "manual" },
      fake.context,
    );
    assert.equal(fake.shutdowns, 1);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_HANDOFF_PATH;
    else process.env.RTEAM_HANDOFF_PATH = previous;
    workspace.cleanup();
  }
});

test("automatic mid-run compaction writes a continuation handoff", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_HANDOFF_PATH;
  try {
    const recruited = recruitTestEmployee(workspace);
    const handoff = handoffPath(recruited.employee.employeeDir);
    process.env.RTEAM_HANDOFF_PATH = handoff;
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("tui");

    await fire(harness, "agent_start", {}, fake.context);
    await fire(
      harness,
      "session_compact",
      { compactionEntry: { id: "auto-1" }, reason: "threshold", willRetry: false },
      fake.context,
    );
    assert.equal(fake.shutdowns, 1);
    assert.equal(fake.aborts, 1);
    const record = JSON.parse(readFileSync(handoff, "utf8")) as Record<string, unknown>;
    assert.equal(record.ok, true);
    assert.equal(record.reason, "threshold");
    assert.equal(record.compactionId, "auto-1");
    assert.match(String(record.continueWith), /Continue the current task/);

    await fire(
      harness,
      "session_compact",
      { compactionEntry: { id: "auto-2" }, reason: "threshold" },
      fake.context,
    );
    assert.equal(fake.shutdowns, 1);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_HANDOFF_PATH;
    else process.env.RTEAM_HANDOFF_PATH = previous;
    workspace.cleanup();
  }
});

test("pre-prompt automatic compaction carries the pending user request forward", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_HANDOFF_PATH;
  try {
    const recruited = recruitTestEmployee(workspace);
    const handoff = handoffPath(recruited.employee.employeeDir);
    process.env.RTEAM_HANDOFF_PATH = handoff;
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("tui");

    await fire(harness, "input", { text: "Read the big file and summarize it." }, fake.context);
    await fire(
      harness,
      "session_compact",
      { compactionEntry: { id: "pre-1" }, reason: "threshold", willRetry: false },
      fake.context,
    );
    assert.equal(fake.shutdowns, 1);
    const record = JSON.parse(readFileSync(handoff, "utf8")) as Record<string, unknown>;
    assert.match(String(record.continueWith), /Read the big file and summarize it\./);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_HANDOFF_PATH;
    else process.env.RTEAM_HANDOFF_PATH = previous;
    workspace.cleanup();
  }
});

test("post-run automatic compaction restarts without a continuation prompt", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_HANDOFF_PATH;
  try {
    const recruited = recruitTestEmployee(workspace);
    const handoff = handoffPath(recruited.employee.employeeDir);
    process.env.RTEAM_HANDOFF_PATH = handoff;
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("tui");

    await fire(harness, "agent_start", {}, fake.context);
    await fire(harness, "agent_end", { messages: [] }, fake.context);
    await fire(
      harness,
      "session_compact",
      { compactionEntry: { id: "post-1" }, reason: "threshold", willRetry: false },
      fake.context,
    );
    assert.equal(fake.shutdowns, 1);
    const record = JSON.parse(readFileSync(handoff, "utf8")) as Record<string, unknown>;
    assert.equal(record.ok, true);
    assert.equal(record.continueWith, undefined);
    assert.equal(record.reason, "threshold");
  } finally {
    if (previous === undefined) delete process.env.RTEAM_HANDOFF_PATH;
    else process.env.RTEAM_HANDOFF_PATH = previous;
    workspace.cleanup();
  }
});

test("compact_self in RPC writes a request and does not call ctx.compact", async () => {
  const workspace = makeWorkspace();
  try {
    const recruited = recruitTestEmployee(workspace);
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc");

    const scheduled = await invoke(harness, { action: "compact_self" }, fake.context);
    assert.equal(scheduled.isError, undefined);
    assert.match(scheduled.content[0]?.text ?? "", /task boundary/);
    assert.equal(fake.compactions.length, 0);

    const request = readCompactRequest(recruited.employee.employeeDir);
    assert.equal(request?.employee, "alice");
    assert.equal(request?.mode, "rpc");

    await fire(harness, "turn_end", {}, fake.context);
    await fire(harness, "agent_settled", { aborted: false }, fake.context);
    assert.equal(fake.compactions.length, 0);
  } finally {
    workspace.cleanup();
  }
});

test("compact_self rejects JSON/print modes instead of silently downgrading", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace);
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("json");
    const result = await invoke(harness, { action: "compact", target: "self" }, fake.context);
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /only available in TUI or RPC/);
  } finally {
    workspace.cleanup();
  }
});

test("rteam tool exposes thinking and clearThinking for recruit/update", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_GLOBAL_AGENT_DIR;
  try {
    recruitTestEmployee(workspace, "alice");
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    process.env.RTEAM_GLOBAL_AGENT_DIR = workspace.globalAgentDir;
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const parameters = harness.tool.parameters as { properties: Record<string, { type?: string }> };
    assert.equal(parameters.properties.thinking?.type, "string");
    assert.equal(parameters.properties.clearThinking?.type, "boolean");

    const recruited = await invoke(
      harness,
      { action: "recruit", target: "carol", thinking: "high" },
      fake.context,
    );
    assert.equal(recruited.isError, undefined, recruited.content[0]?.text);
    assert.equal(loadEmployee(workspace.root, "carol").settings.defaultThinkingLevel, "high");

    const updated = await invoke(harness, { action: "update", target: "carol", thinking: "max" }, fake.context);
    assert.equal(updated.isError, undefined, updated.content[0]?.text);
    assert.equal(loadEmployee(workspace.root, "carol").settings.defaultThinkingLevel, "max");
    assert.match(updated.content[0]?.text ?? "", /thinking/);

    const cleared = await invoke(harness, { action: "update", target: "carol", clearThinking: true }, fake.context);
    assert.equal(cleared.isError, undefined, cleared.content[0]?.text);
    assert.equal("defaultThinkingLevel" in loadEmployee(workspace.root, "carol").settings, false);

    const invalid = await invoke(harness, { action: "update", target: "carol", thinking: "banana" }, fake.context);
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0]?.text ?? "", /Invalid thinking level/);

    const conflict = await invoke(
      harness,
      { action: "update", target: "carol", thinking: "low", clearThinking: true },
      fake.context,
    );
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0]?.text ?? "", /not both/);

    const shown = await invoke(harness, { action: "show", target: "carol" }, fake.context);
    assert.equal(shown.isError, undefined);
    const shownJson = JSON.parse(shown.content[0]?.text ?? "{}") as Record<string, unknown>;
    assert.equal(shownJson.totalCost, 0);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_GLOBAL_AGENT_DIR;
    else process.env.RTEAM_GLOBAL_AGENT_DIR = previous;
    workspace.cleanup();
  }
});

function behaviorRegistry(models: RteamExtensionModel[]): RteamModelRegistry {
  return {
    find: (provider, modelId) => models.find((model) => model.provider === provider && model.id === modelId),
    getAvailable: () => [...models],
    getAll: () => [...models],
  };
}

function writeEmployeeSettings(workspaceRoot: string, name: string, settings: Record<string, unknown>): void {
  const dir = join(workspaceRoot, ".rteam", "employees", name);
  writeFileSync(join(dir, "settings.json"), `${JSON.stringify(settings)}\n`, "utf8");
}

function startCtx(
  fake: ReturnType<typeof makeContext>,
  registry: RteamModelRegistry,
  model?: RteamExtensionModel,
) {
  return { ...fake.context, model, modelRegistry: registry } as unknown as RteamToolContext;
}

test("session_start applies the configured member model and thinking", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    writeEmployeeSettings(workspace.root, "alice", { defaultProvider: "p", defaultModel: "big", defaultThinkingLevel: "high" });
    const target: RteamExtensionModel = { provider: "p", id: "big" };
    const registry = behaviorRegistry([target, { provider: "p", id: "small" }]);
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    await fire(harness, "session_start", { reason: "startup" }, startCtx(fake, registry, { provider: "p", id: "small" }));

    assert.deepEqual(harness.behavior.models.map((model) => `${model.provider}/${model.id}`), ["p/big"]);
    assert.deepEqual(harness.behavior.thinkingLevels, ["high"]);
    assert.deepEqual(fake.notifications, []);
  } finally {
    workspace.cleanup();
  }
});

test("session_start skips work when the session already matches", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    writeEmployeeSettings(workspace.root, "alice", { defaultProvider: "p", defaultModel: "big", defaultThinkingLevel: "high" });
    const target: RteamExtensionModel = { provider: "p", id: "big" };
    const harness = makeHarness(workspace.root, "alice", { thinkingLevel: "high" });
    const fake = makeContext("rpc", workspace.root);

    await fire(harness, "session_start", { reason: "resume" }, startCtx(fake, behaviorRegistry([target]), target));

    assert.deepEqual(harness.behavior.models, []);
    assert.deepEqual(harness.behavior.thinkingLevels, []);
    assert.deepEqual(fake.notifications, []);
  } finally {
    workspace.cleanup();
  }
});

test("session_start does nothing when RTEAM_APPLY_BEHAVIOR=0", async () => {
  const workspace = makeWorkspace();
  const previous = process.env.RTEAM_APPLY_BEHAVIOR;
  try {
    recruitTestEmployee(workspace, "alice");
    writeEmployeeSettings(workspace.root, "alice", { defaultProvider: "p", defaultModel: "big", defaultThinkingLevel: "high" });
    const target: RteamExtensionModel = { provider: "p", id: "big" };
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);
    process.env.RTEAM_APPLY_BEHAVIOR = "0";

    await fire(harness, "session_start", { reason: "startup" }, startCtx(fake, behaviorRegistry([target])));

    assert.deepEqual(harness.behavior.models, []);
    assert.deepEqual(harness.behavior.thinkingLevels, []);
    assert.deepEqual(fake.notifications, []);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_APPLY_BEHAVIOR;
    else process.env.RTEAM_APPLY_BEHAVIOR = previous;
    workspace.cleanup();
  }
});

test("session_start warns and keeps the current model when the configured model is missing", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    writeEmployeeSettings(workspace.root, "alice", { defaultProvider: "p", defaultModel: "ghost", defaultThinkingLevel: "high" });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);
    const current: RteamExtensionModel = { provider: "p", id: "small" };

    await fire(harness, "session_start", { reason: "startup" }, startCtx(fake, behaviorRegistry([current]), current));

    assert.deepEqual(harness.behavior.models, []);
    // Thinking must not be applied against the wrong (not applied) model.
    assert.deepEqual(harness.behavior.thinkingLevels, []);
    assert.equal(fake.notifications.length, 1);
    assert.match(fake.notifications[0] ?? "", /p\/ghost.*not found/);
  } finally {
    workspace.cleanup();
  }
});

test("session_start warns and keeps the current model when credentials are missing", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    writeEmployeeSettings(workspace.root, "alice", { defaultProvider: "p", defaultModel: "big", defaultThinkingLevel: "low" });
    const target: RteamExtensionModel = { provider: "p", id: "big" };
    const harness = makeHarness(workspace.root, "alice", { setModelResult: false });
    const fake = makeContext("rpc", workspace.root);

    await fire(harness, "session_start", { reason: "startup" }, startCtx(fake, behaviorRegistry([target]), { provider: "p", id: "small" }));

    assert.equal(harness.behavior.models.length, 1);
    assert.deepEqual(harness.behavior.thinkingLevels, []);
    assert.equal(fake.notifications.length, 1);
    assert.match(fake.notifications[0] ?? "", /no credentials for p\/big/);
  } finally {
    workspace.cleanup();
  }
});

test("session_start applies thinking-only configuration and survives bad settings", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);
    const registry = behaviorRegistry([]);

    // thinking-only: no model is configured, so no model resolution happens.
    writeEmployeeSettings(workspace.root, "alice", { defaultThinkingLevel: "max" });
    await fire(harness, "session_start", { reason: "startup" }, startCtx(fake, registry));
    assert.deepEqual(harness.behavior.models, []);
    assert.deepEqual(harness.behavior.thinkingLevels, ["max"]);
    assert.deepEqual(fake.notifications, []);

    // Broken settings.json must not crash the session.
    writeFileSync(join(workspace.root, ".rteam", "employees", "alice", "settings.json"), "{not json", "utf8");
    await fire(harness, "session_start", { reason: "startup" }, startCtx(fake, registry));
    assert.equal(harness.behavior.thinkingLevels.length, 1);
    assert.equal(fake.notifications.length, 1);
    assert.match(fake.notifications[0] ?? "", /could not read .*settings\.json/);
  } finally {
    workspace.cleanup();
  }
});

test("rteam tool consults a specific generation and rejects invalid indexes", async () => {
  const workspace = makeWorkspace();
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const parameters = harness.tool.parameters as {
      additionalProperties?: boolean;
      properties: Record<string, { type?: string; minimum?: number }>;
    };
    assert.equal(parameters.properties.generation?.type, "integer");
    assert.equal(parameters.properties.generation?.minimum, 1);
    assert.equal(parameters.additionalProperties, false);
    // No path/session escape hatch.
    assert.equal("session" in parameters.properties, false);
    assert.equal("path" in parameters.properties, false);

    const explicit = await invoke(
      harness,
      { action: "consult", target: "bob", question: "what?", generation: 2 },
      fake.context,
    );
    assert.equal(explicit.isError, undefined, explicit.content[0]?.text);
    assert.equal((harness.calls.consult[0]?.input as { generation?: number }).generation, 2);
    assert.equal((harness.calls.consult[0]?.input as { from?: string }).from, "alice");

    // Text and details both report the consulted generation.
    const details = explicit.details as {
      result: Array<{ result?: { generation: number } }>;
    };
    assert.equal(details.result[0]?.result?.generation, 1);

    // Omitted generation keeps the historical payload (no `generation` key).
    const implicit = await invoke(harness, { action: "consult", target: "bob", question: "what?" }, fake.context);
    assert.equal(implicit.isError, undefined);
    assert.equal("generation" in (harness.calls.consult[1]?.input as Record<string, unknown>), false);

    // Self-consult of an own generation is allowed (no self rejection).
    const self = await invoke(
      harness,
      { action: "consult", target: "alice", question: "recall?", generation: 1 },
      fake.context,
    );
    assert.equal(self.isError, undefined, self.content[0]?.text);
    assert.deepEqual(harness.calls.consult[2]?.targets, ["alice"]);
    assert.equal((harness.calls.consult[2]?.input as { generation?: number }).generation, 1);

    // Invalid indexes are rejected before any operation runs.
    for (const generation of [0, -1, 1.5, "2", null]) {
      const rejected = await invoke(
        harness,
        { action: "consult", target: "bob", question: "x", generation },
        fake.context,
      );
      assert.equal(rejected.isError, true, `generation ${String(generation)} must be rejected`);
      assert.match(rejected.content[0]?.text ?? "", /INVALID_INPUT/);
    }
    assert.equal(harness.calls.consult.length, 3);
  } finally {
    workspace.cleanup();
  }
});

test("delegate runs targets in parallel and reports partial failures", async () => {
  const workspace = makeWorkspace("rteam-agent-parallel-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    recruitTestEmployee(workspace, "carol");
    const harness = makeHarness(workspace.root, "alice", {
      delegateSleepMs: 120,
      delegateFailTargets: ["carol"],
    });
    const fake = makeContext("rpc", workspace.root);
    // No `executionMode` hint: pi may schedule independent rteam calls in parallel.
    assert.equal(harness.tool.executionMode, undefined);

    const started = Date.now();
    const result = await invoke(
      harness,
      { action: "delegate", target: ["bob", "carol", "bob"], task: "work" },
      fake.context,
    );
    const elapsed = Date.now() - started;

    // Three independent stubbed delegations overlapped (no concurrency limit).
    assert.equal(harness.concurrency.peak, 3);
    assert.ok(elapsed < 300, `expected parallel dispatch, took ${elapsed}ms`);

    // Results keep the requested target order, successes survive the failure.
    const details = result.details as {
      ok: boolean;
      result: Array<{ target: string; error?: string; result?: { text: string } }>;
      errors?: Array<{ target: string; code?: string }>;
    };
    assert.deepEqual(details.result.map((entry) => entry.target), ["bob", "carol", "bob"]);
    assert.equal(details.ok, false);
    assert.equal(details.result[0]?.result?.text, "delegated:bob");
    assert.match(String(details.result[1]?.error), /stub failure for carol/);
    assert.equal(details.result[1]?.result, undefined);
    assert.equal(details.result[2]?.result?.text, "delegated:bob");
    assert.deepEqual(details.errors?.map((entry) => entry.target), ["carol"]);

    // The tool call itself is an error, but the text keeps the successes.
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /delegated:bob/);
    assert.match(result.content[0]?.text ?? "", /Delegation to carol failed \[TASK_FAILED\]/);

    // Every target was dispatched with the caller as `from`.
    assert.equal(harness.calls.delegate.length, 3);
    for (const call of harness.calls.delegate) {
      assert.equal((call.input as { from?: string }).from, "alice");
    }
  } finally {
    workspace.cleanup();
  }
});

test("delegate passes the delegation path and enforces cycle and depth limits", async () => {
  const workspace = makeWorkspace("rteam-agent-chain-");
  const previous = process.env.RTEAM_DELEGATION_CHAIN;
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    recruitTestEmployee(workspace, "carol");
    recruitTestEmployee(workspace, "dave");

    // Depth 1 (no ancestors): allowed, child gets ["alice"].
    delete process.env.RTEAM_DELEGATION_CHAIN;
    let harness = makeHarness(workspace.root, "alice");
    let fake = makeContext("rpc", workspace.root);
    const first = await invoke(harness, { action: "delegate", target: "bob", task: "x" }, fake.context);
    assert.equal(first.isError, undefined, first.content[0]?.text);
    assert.deepEqual((harness.calls.delegate[0]?.options as { delegationChain?: string[] }).delegationChain, ["alice"]);

    // Depth 2: bob may delegate to carol, child gets ["alice","bob"].
    process.env.RTEAM_DELEGATION_CHAIN = "alice";
    harness = makeHarness(workspace.root, "bob");
    fake = makeContext("rpc", workspace.root);
    const second = await invoke(harness, { action: "delegate", target: "carol", task: "x" }, fake.context);
    assert.equal(second.isError, undefined, second.content[0]?.text);
    assert.deepEqual((harness.calls.delegate[0]?.options as { delegationChain?: string[] }).delegationChain, ["alice", "bob"]);

    // Depth 3 cannot delegate any further (4th level).
    process.env.RTEAM_DELEGATION_CHAIN = "alice,bob";
    harness = makeHarness(workspace.root, "carol");
    fake = makeContext("rpc", workspace.root);
    const tooDeep = await invoke(harness, { action: "delegate", target: "dave", task: "x" }, fake.context);
    assert.equal(tooDeep.isError, true);
    assert.match(tooDeep.content[0]?.text ?? "", /DELEGATION_DEPTH_EXCEEDED/);
    assert.equal(harness.calls.delegate.length, 0);

    // A cycle back to an ancestor is rejected (at depth 2, so the depth limit is
    // not what rejects it).
    process.env.RTEAM_DELEGATION_CHAIN = "alice";
    harness = makeHarness(workspace.root, "bob");
    fake = makeContext("rpc", workspace.root);
    const cycle = await invoke(harness, { action: "delegate", target: "alice", task: "x" }, fake.context);
    assert.equal(cycle.isError, true);
    assert.match(cycle.content[0]?.text ?? "", /DELEGATION_CYCLE/);
    assert.equal(harness.calls.delegate.length, 0);

    // A damaged chain fails closed instead of dropping entries.
    process.env.RTEAM_DELEGATION_CHAIN = "alice,,bob";
    harness = makeHarness(workspace.root, "carol");
    fake = makeContext("rpc", workspace.root);
    const damaged = await invoke(harness, { action: "delegate", target: "dave", task: "x" }, fake.context);
    assert.equal(damaged.isError, true);
    assert.match(damaged.content[0]?.text ?? "", /DELEGATION_CHAIN_INVALID/);
    assert.equal(harness.calls.delegate.length, 0);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_DELEGATION_CHAIN;
    else process.env.RTEAM_DELEGATION_CHAIN = previous;
    workspace.cleanup();
  }
});

test("management actions take the management lock timeout into account", async () => {
  const workspace = makeWorkspace("rteam-agent-management-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    updateEmployee(workspace.root, "alice", { permissions: { manage: true } });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("rpc", workspace.root);

    const updated = await invoke(
      harness,
      { action: "update", target: "bob", description: "from tool", lockTimeoutSeconds: 5 },
      fake.context,
    );
    assert.equal(updated.isError, undefined, updated.content[0]?.text);
    assert.equal(loadEmployee(workspace.root, "bob").metadata.description, "from tool");

    const recruited = await invoke(
      harness,
      { action: "recruit", target: "carol", lockTimeoutSeconds: 5 },
      fake.context,
    );
    assert.equal(recruited.isError, undefined, recruited.content[0]?.text);
    assert.equal(loadEmployee(workspace.root, "carol").metadata.name, "carol");

    const fired = await invoke(harness, { action: "fire", target: "carol" }, fake.context);
    assert.equal(fired.isError, undefined, fired.content[0]?.text);
    assert.equal(loadEmployee(workspace.root, "carol").metadata.active, false);

    // A non-purge fire on a missing employee still reports a clean error.
    const missing = await invoke(harness, { action: "fire", target: "ghost" }, fake.context);
    assert.equal(missing.isError, true);
    assert.match(missing.content[0]?.text ?? "", /EMPLOYEE_NOT_FOUND/);
  } finally {
    workspace.cleanup();
  }
});

// ------------------------------------------------------------------ delegate progress

function progressSnapshot(
  target: string,
  phase: TargetProgress["phase"],
  extra: Partial<TargetProgress> = {},
): TargetProgress {
  const now = Date.now();
  return {
    target,
    phase,
    generation: 1,
    text: "",
    startedAt: now,
    steps: 0,
    tools: 0,
    updatedAt: now,
    revision: 1,
    ...extra,
  };
}

test("a TUI delegate shows one progress row per target and clears it afterwards", async () => {
  const workspace = makeWorkspace("rteam-tui-progress-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice", {
      delegateSleepMs: 5,
      progressFor: (target) => [
        progressSnapshot(target, "starting"),
        progressSnapshot(target, "assistant", {
          text: `working on ${target}`,
          context: { tokens: 12_345, contextWindow: 200_000, percent: 6.17 },
        }),
        progressSnapshot(target, "tool", { activeTool: { name: "bash" } }),
        progressSnapshot(target, "done"),
      ],
    });
    const fake = makeContext("tui", workspace.root);

    const result = await harness.tool.execute(
      "call-progress",
      { action: "delegate", target: ["bob", "carol"], task: "do it" },
      undefined,
      undefined,
      fake.context,
    );

    assert.equal(result.isError, undefined, result.content[0]?.text);
    const keys = new Set(fake.widgets.map((entry) => entry.key));
    assert.deepEqual([...keys], ["rteam-delegate-progress:call-progress"]);
    assert.deepEqual([...new Set(fake.statuses.map((entry) => entry.key))], ["rteam-delegate:call-progress"]);

    // A row per target, tagged with what that target was doing.
    const rendered = fake.widgets.flatMap((entry) => entry.lines ?? []).join("\n");
    assert.match(rendered, /rteam delegate · 2 targets · 00:00/);
    assert.match(rendered, /bob · running · gen 1 · 00:00/);
    assert.match(rendered, /carol · running · gen 1 · 00:00/);
    assert.match(rendered, /^  latest: > bash$/m);
    assert.match(rendered, /^ {2}latest: "working on bob"$/m);

    // Cleared in `finally`, and nothing about progress leaks into the result.
    assert.equal(fake.widgets.at(-1)?.lines, undefined);
    assert.equal(fake.statuses.at(-1)?.text, undefined);
    const payload = JSON.stringify(result);
    assert.equal(payload.includes("rteam-delegate-progress"), false);
    assert.equal(payload.includes("tool: bash"), false);
    assert.equal(payload.includes("working on bob"), false);
    // Context size and the excerpt stay display-only too.
    assert.equal(payload.includes("ctx "), false);
    assert.equal(payload.includes("12.3k"), false);
    assert.equal(payload.includes("latest:"), false);
    assert.equal(rendered.includes("ctx 12.3k/200k 6.2%"), true, "the widget does show it");
  } finally {
    workspace.cleanup();
  }
});

test("delegate progress is a no-op outside the TUI", async () => {
  const workspace = makeWorkspace("rteam-non-tui-progress-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    for (const mode of ["rpc", "json", "print"] as const) {
      const harness = makeHarness(workspace.root, "alice", {
        progressFor: (target) => [progressSnapshot(target, "tool", { activeTool: { name: "bash" } })],
      });
      const fake = makeContext(mode, workspace.root);
      const result = await harness.tool.execute(
        "call-1",
        { action: "delegate", target: "bob", task: "do it" },
        undefined,
        undefined,
        fake.context,
      );
      assert.equal(result.isError, undefined, result.content[0]?.text);
      assert.equal(fake.widgets.length, 0, `${mode} must not call setWidget`);
      assert.equal(fake.statuses.length, 0, `${mode} must not call setStatus`);
      assert.equal(fake.notifications.length, 0, "progress never uses notify");
    }
  } finally {
    workspace.cleanup();
  }
});

test("a failing delegate still clears the TUI progress and keeps its error", async () => {
  const workspace = makeWorkspace("rteam-progress-fail-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice", {
      delegateFailTargets: ["bob"],
      progressFor: (target) => [
        progressSnapshot(target, "tool", { activeTool: { name: "bash" } }),
        progressSnapshot(target, "failed", { code: "TASK_FAILED" }),
      ],
    });
    const fake = makeContext("tui", workspace.root);

    const result = await harness.tool.execute(
      "call-fail",
      { action: "delegate", target: "bob", task: "do it" },
      undefined,
      undefined,
      fake.context,
    );
    assert.equal(result.isError, true);
    assert.match(result.content[0]?.text ?? "", /failed/);
    const rendered = fake.widgets.flatMap((entry) => entry.lines ?? []).join("\n");
    assert.match(rendered, /bob · failed \[TASK_FAILED\] · gen 1 · 00:00/);
    assert.equal(fake.widgets.at(-1)?.lines, undefined, "the panel is cleared on failure");
    assert.equal(fake.statuses.at(-1)?.text, undefined);
  } finally {
    workspace.cleanup();
  }
});

test("non-delegate actions never touch the TUI progress panel", async () => {
  const workspace = makeWorkspace("rteam-progress-list-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob", { permissions: { manage: true, compactOthers: true } });
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("tui", workspace.root);
    const actions: Array<Record<string, unknown>> = [
      { action: "list" },
      { action: "show", target: "alice" },
      { action: "history", target: "alice" },
      { action: "status", target: "alice" },
      { action: "consult", target: "bob", question: "status?" },
      { action: "compact", target: "self" },
    ];
    for (const params of actions) {
      const result = await harness.tool.execute("call-x", params, undefined, undefined, fake.context);
      assert.equal(result.isError, undefined, `${String(params.action)}: ${result.content[0]?.text}`);
    }
    assert.equal(fake.widgets.length, 0, "read-only actions paint nothing and clear nothing");
    assert.equal(fake.statuses.length, 0);

    // A management action paints nothing either (it notifies instead).
    const manager = makeHarness(workspace.root, "bob");
    const managed = await manager.tool.execute(
      "call-manage",
      { action: "recruit", target: "carol", lockTimeoutSeconds: 5 },
      undefined,
      undefined,
      fake.context,
    );
    assert.equal(managed.isError, undefined, managed.content[0]?.text);
    assert.equal(fake.widgets.length, 0, "recruit never paints a delegate panel");
    assert.equal(fake.statuses.length, 0);
  } finally {
    workspace.cleanup();
  }
});

test("a malicious target name is sanitized before it reaches the widget", async () => {
  const workspace = makeWorkspace("rteam-progress-evil-target-");
  try {
    recruitTestEmployee(workspace, "alice");
    const harness = makeHarness(workspace.root, "alice");
    const fake = makeContext("tui", workspace.root);
    const evil = "bob\n\u001b[31mRED\u0007";
    const result = await harness.tool.execute(
      "call-evil",
      { action: "delegate", target: evil, task: "do it" },
      undefined,
      undefined,
      fake.context,
    );
    // The stubbed delegation accepts any name; the point here is the display:
    // the raw tool argument must never reach the terminal.
    assert.equal(result.isError, undefined, result.content[0]?.text);
    const rendered = fake.widgets.flatMap((entry) => entry.lines ?? []).join("\n");
    assert.match(rendered, /bob RED/, rendered);
    for (const entry of fake.widgets) {
      for (const line of entry.lines ?? []) {
        assert.equal(line.includes("\u001b"), false, line);
        assert.equal(line.includes("\n"), false, line);
        assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(line), false, JSON.stringify(line));
      }
    }
    assert.equal(fake.widgets.at(-1)?.lines, undefined, "the panel is cleared afterwards");
  } finally {
    workspace.cleanup();
  }
});

test("a delegate run adds no parent-session entries and no progress to the transcript", async () => {
  const workspace = makeWorkspace("rteam-progress-entries-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice", {
      progressFor: (target) => [progressSnapshot(target, "tool", { activeTool: { name: "bash" } })],
    });
    const fake = makeContext("tui", workspace.root);
    const result = await harness.tool.execute(
      "call-entries",
      { action: "delegate", target: "bob", task: "do it" },
      undefined,
      undefined,
      fake.context,
    );
    assert.equal(result.isError, undefined, result.content[0]?.text);
    assert.deepEqual(harness.entries, [], "progress is display-only: no appendEntry at all");
    assert.equal(JSON.stringify(result).includes("rteam delegate ·"), false);
    assert.equal(fake.widgets.at(-1)?.lines, undefined);
  } finally {
    workspace.cleanup();
  }
});

test("a timeout that lands while a tool runs shows the failure and clears the panel", async () => {
  const workspace = makeWorkspace("rteam-progress-timeout-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice", {
      delegateFailTargets: ["bob"],
      delegateErrorCode: "RPC_TIMEOUT",
      // The last snapshot still carries an active tool on purpose: the display
      // must prefer the terminal state (defect fixed in the review).
      progressFor: (target) => [
        progressSnapshot(target, "tool", { activeTool: { name: "bash" } }),
        {
          ...progressSnapshot(target, "failed", { code: "RPC_TIMEOUT" }),
          activeTool: { name: "bash" },
        },
      ],
    });
    const fake = makeContext("tui", workspace.root);
    const result = await harness.tool.execute(
      "call-timeout",
      { action: "delegate", target: "bob", task: "long job", timeoutSeconds: 1 },
      undefined,
      undefined,
      fake.context,
    );
    assert.equal(result.isError, true);
    const rendered = fake.widgets.flatMap((entry) => entry.lines ?? []).join("\n");
    assert.match(rendered, /bob · failed \[RPC_TIMEOUT\]/, rendered);
    assert.equal(rendered.includes("> bash"), true, "the running tool was shown first");
    assert.equal(fake.widgets.at(-1)?.lines, undefined, "the panel is cleared after a timeout");
    assert.equal(fake.statuses.at(-1)?.text, undefined);
  } finally {
    workspace.cleanup();
  }
});

test("a mid-run compaction/restart is shown and then cleared", async () => {
  const workspace = makeWorkspace("rteam-progress-compaction-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice", {
      progressFor: (target) => [
        progressSnapshot(target, "compacting"),
        progressSnapshot(target, "restarting", { generation: 2 }),
        progressSnapshot(target, "done", { generation: 3 }),
      ],
    });
    const fake = makeContext("tui", workspace.root);
    const result = await harness.tool.execute(
      "call-compact",
      { action: "delegate", target: "bob", task: "do it" },
      undefined,
      undefined,
      fake.context,
    );
    assert.equal(result.isError, undefined, result.content[0]?.text);
    const rendered = fake.widgets.flatMap((entry) => entry.lines ?? []).join("\n");
    assert.match(rendered, /bob · compacting · gen 1/);
    assert.match(rendered, /bob · restarting · gen 2/);
    assert.match(rendered, /bob · done · gen 3/);
    assert.equal(fake.widgets.at(-1)?.lines, undefined, "the panel is cleared after a restart");
  } finally {
    workspace.cleanup();
  }
});

test("a throwing TUI widget does not break the delegation", async () => {
  const workspace = makeWorkspace("rteam-progress-tui-throws-");
  try {
    recruitTestEmployee(workspace, "alice");
    recruitTestEmployee(workspace, "bob");
    const harness = makeHarness(workspace.root, "alice", {
      uiThrows: true,
      progressFor: (target) => [progressSnapshot(target, "done")],
    });
    const fake = makeContext("tui", workspace.root, { uiThrows: true });
    const result = await harness.tool.execute(
      "call-boom",
      { action: "delegate", target: "bob", task: "do it" },
      undefined,
      undefined,
      fake.context,
    );
    assert.equal(result.isError, undefined, result.content[0]?.text);
    assert.match(result.content[0]?.text ?? "", /delegated:bob/);
  } finally {
    workspace.cleanup();
  }
});
