import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type LoadedEmployee,
  type LockHandle,
  type LockOwner,
} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { loadEmployee } from "./employee.js";
import { agentExtensionIdentity, ensureRteamAgentExtension } from "./scaffold.js";
import { readCompactRequest, removeCompactRequest } from "./compact-request.js";
import { getLockStatus, createEmployeeLock } from "./lock.js";
import { buildAndCommitGeneration, type BuiltGeneration } from "./generation-builder.js";
import {
  RpcProcess,
  type RpcCompactionResult,
  type RpcRunResult,
  type RpcSessionStats,
  type RpcState,
  type RpcUsage,
} from "./rpc.js";
import { computeToolAllowlist } from "./tools.js";

export interface TaskRunnerOptions {
  piCommand?: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  lockTimeoutMs?: number;
  onWait?: (elapsedMs: number) => void;
}

export interface DelegateInput {
  task: string;
  from?: string;
  expectedOutput?: string;
}

export interface DelegateResult {
  target: string;
  from: string;
  text: string;
  usage: RpcUsage;
  stopReason?: string;
  aborted: boolean;
  sessionFile: string;
  generation: number;
  compactions: number;
  /** True when a compact_self request was consumed at the task boundary. */
  compactSelf?: boolean;
  /** Present when a compact_self request was consumed but failed. */
  compactError?: string;
  elapsedMs: number;
  uiWarnings: string[];
}

export interface ConsultInput {
  question: string;
  from?: string;
}

export interface ConsultResult {
  target: string;
  from: string;
  text: string;
  usage: RpcUsage;
  stopReason?: string;
  aborted: boolean;
  elapsedMs: number;
  uiWarnings: string[];
}

export interface CompactResult {
  target: string;
  oldGeneration: number;
  newGeneration: number;
  oldFile: string;
  newFile: string;
  compaction: RpcCompactionResult;
  built: BuiltGeneration;
  elapsedMs: number;
}

export interface ContextUsage {
  tokens?: number;
  contextWindow?: number;
  percent?: number;
}

export interface EmployeeStatus {
  target: string;
  active: boolean;
  busy: boolean;
  lockOwner?: LockOwner;
  generation: number;
  sessionFile: string;
  recentActivity?: string;
  model?: string;
  isStreaming?: boolean;
  isCompacting?: boolean;
  autoCompactionEnabled?: boolean;
  contextUsage?: ContextUsage;
  tokens?: RpcSessionStats["tokens"];
  cost?: number;
  error?: string;
  uiWarnings: string[];
}

export interface ConsultManyResult {
  target: string;
  result?: ConsultResult;
  error?: string;
}

const DEFAULT_TASK_TIMEOUT_MS = 600_000;

function assertActive(employee: LoadedEmployee): void {
  if (!employee.metadata.active) {
    throw new RteamError("EMPLOYEE_INACTIVE", `Employee "${employee.metadata.name}" is inactive`);
  }
}

function allowlistFor(employee: LoadedEmployee): string[] {
  const allowlist = computeToolAllowlist({
    settings: employee.settings,
    employeeTools: employee.metadata.tools,
  });
  if (allowlist.errors.length > 0) {
    throw new RteamError(
      "INVALID_SETTINGS",
      `Employee "${employee.metadata.name}" has an invalid tool configuration: ${allowlist.errors.map((entry) => entry.message).join("; ")}`,
    );
  }
  for (const warning of allowlist.warnings) {
    // Warnings are not fatal, but making them visible prevents silent tool loss.
    process.stderr.write(`rteam: warning: ${warning.message} [${warning.code}]\n`);
  }
  return allowlist.tools;
}

function rpcOptions(
  employee: LoadedEmployee,
  tools: string[],
  options: TaskRunnerOptions,
  ensureExtension = true,
) {
  if (ensureExtension) {
    const extension = ensureRteamAgentExtension(
      agentExtensionIdentity(employee.workspaceRoot, employee.metadata.name),
    );
    if (extension.skippedCustom) {
      process.stderr.write(`rteam: warning: custom extension left untouched at ${extension.path}\n`);
    }
  }
  return {
    workspaceRoot: employee.workspaceRoot,
    companyDir: employee.companyDir,
    employeeName: employee.metadata.name,
    employeeDir: employee.employeeDir,
    sessionFile: employee.currentGenerationPath,
    tools,
    ...(options.piCommand === undefined ? {} : { piCommand: options.piCommand }),
    ...(options.env === undefined ? {} : { env: options.env }),
  } as const;
}

async function acquireEmployeeLock(
  employee: LoadedEmployee,
  options: TaskRunnerOptions,
): Promise<LockHandle> {
  const lock = createEmployeeLock(employee.companyDir, employee.metadata.name, {
    ...(options.onWait === undefined ? {} : { onWait: options.onWait }),
  });
  return lock.acquire({
    ...(options.lockTimeoutMs === undefined ? {} : { timeoutMs: options.lockTimeoutMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

function delegateMessage(input: DelegateInput, from: string): string {
  return `You are receiving a delegated task from ${from} through rteam.

Task:
${input.task.trim()}

Expected output:
${(input.expectedOutput ?? "Complete the task and reply with a concise report describing what you changed, what you verified, and any blockers.").trim()}

Work autonomously. When finished, send a final report to the caller. Do not ask the caller to perform the task for you.`;
}

function consultMessage(input: ConsultInput, from: string): string {
  return `This is a one-shot consultation from ${from} through rteam.

Use only your existing context, memory, and experience. Do not use tools, do not inspect the workspace, do not write files, and do not start a multi-step investigation. Answer the question in a single response, with any assumptions or uncertainty stated briefly.

Question:
${input.question.trim()}`;
}

function assertRunSucceeded(target: string, run: RpcRunResult): string {
  if (run.aborted) {
    throw new RteamError("TASK_ABORTED", `Task for "${target}" was aborted`);
  }
  if (run.stopReason === "error") {
    const message = run.assistantMessages[run.assistantMessages.length - 1]?.errorMessage;
    throw new RteamError(
      "TASK_FAILED",
      `Task for "${target}" failed${message ? `: ${message}` : ""}`,
    );
  }
  if (run.stopReason === "length") {
    throw new RteamError("TASK_FAILED", `Task for "${target}" was truncated by the model length limit`);
  }
  if (run.text.length === 0) {
    throw new RteamError("TASK_FAILED", `Task for "${target}" produced no final assistant text`);
  }
  return run.text;
}

export async function delegateEmployee(
  workspaceRoot: string,
  targetName: string,
  input: DelegateInput,
  options: TaskRunnerOptions = {},
): Promise<DelegateResult> {
  if (input.task.trim().length === 0) {
    throw new RteamError("INVALID_INPUT", "Delegate task must not be empty");
  }
  const initial = loadEmployee(workspaceRoot, targetName);
  assertActive(initial);
  const handle = await acquireEmployeeLock(initial, options);
  let rpc: RpcProcess | undefined;
  try {
    // Reload after acquiring the lock: the employee may have been updated while queued.
    const employee = loadEmployee(workspaceRoot, targetName);
    assertActive(employee);
    try {
      // A request left by a crashed prior run must not be applied to this task.
      removeCompactRequest(employee.employeeDir);
    } catch {
      // Invalid stale requests are ignored here; a fresh tool call will rewrite it.
    }
    const tools = allowlistFor(employee);
    const started = Date.now();
    rpc = new RpcProcess(rpcOptions(employee, tools, options));
    const from = input.from?.trim() || "human";
    const run = await rpc.promptAndSettle(delegateMessage(input, from), {
      timeoutMs: options.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const text = assertRunSucceeded(targetName, run);

    let sessionFile = employee.currentGenerationPath;
    let generation = employee.metadata.generation.current;
    let compactions = run.compactions.length;
    let compactSelf = false;
    let compactError: string | undefined;
    let request: ReturnType<typeof readCompactRequest>;
    try {
      request = readCompactRequest(employee.employeeDir);
    } catch (error) {
      compactError = asErrorMessage(error);
      removeCompactRequest(employee.employeeDir);
      request = undefined;
    }
    if (request) {
      try {
        await rpc.compact({
          timeoutMs: options.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
        });
        await rpc.close();
        const oldGeneration = employee.metadata.generation.current;
        const committed = buildAndCommitGeneration({
          workspaceRoot,
          employeeName: targetName,
          newIndex: oldGeneration + 1,
        });
        sessionFile = committed.built.absolutePath;
        generation = committed.employee.metadata.generation.current;
        compactions += 1;
        compactSelf = true;
      } catch (error) {
        const message = asErrorMessage(error);
        // A tiny or already-compacted session is a benign no-op, not a task failure.
        if (!/Nothing to compact|Already compacted/i.test(message)) {
          compactError = message;
        }
      } finally {
        removeCompactRequest(employee.employeeDir);
      }
    }

    return {
      target: targetName,
      from,
      text,
      usage: run.usage,
      ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
      aborted: run.aborted,
      sessionFile,
      generation,
      compactions,
      ...(compactSelf ? { compactSelf } : {}),
      ...(compactError === undefined ? {} : { compactError }),
      elapsedMs: Date.now() - started,
      uiWarnings: [...rpc.uiWarnings],
    };
  } finally {
    await rpc?.close().catch(() => undefined);
    await handle.release();
  }
}

export function snapshotSession(source: string): { directory: string; file: string } {
  const directory = mkdtempSync(join(tmpdir(), "rteam-consult-"));
  const file = join(directory, "session.jsonl");
  try {
    const text = readFileSync(source, "utf8");
    const lastNewline = text.lastIndexOf("\n");
    const complete = lastNewline >= 0 ? text.slice(0, lastNewline + 1) : `${text}\n`;
    writeFileSync(file, complete, { flag: "wx", mode: 0o600 });
    return { directory, file };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function consultEmployee(
  workspaceRoot: string,
  targetName: string,
  input: ConsultInput,
  options: TaskRunnerOptions = {},
): Promise<ConsultResult> {
  if (input.question.trim().length === 0) {
    throw new RteamError("INVALID_INPUT", "Consult question must not be empty");
  }
  const employee = loadEmployee(workspaceRoot, targetName);
  assertActive(employee);
  const tools = allowlistFor(employee);
  const snapshot = snapshotSession(employee.currentGenerationPath);
  let rpc: RpcProcess | undefined;
  try {
    const started = Date.now();
    rpc = new RpcProcess({
      ...rpcOptions(employee, tools, options),
      sessionFile: snapshot.file,
    });
    const from = input.from?.trim() || "human";
    const run = await rpc.promptAndSettle(consultMessage(input, from), {
      timeoutMs: options.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const text = assertRunSucceeded(targetName, run);
    return {
      target: targetName,
      from,
      text,
      usage: run.usage,
      ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
      aborted: run.aborted,
      elapsedMs: Date.now() - started,
      uiWarnings: [...rpc.uiWarnings],
    };
  } finally {
    await rpc?.close().catch(() => undefined);
    rmSync(snapshot.directory, { recursive: true, force: true });
  }
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await fn(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function consultMany(
  workspaceRoot: string,
  targetNames: readonly string[],
  input: ConsultInput,
  options: TaskRunnerOptions & { concurrency?: number } = {},
): Promise<ConsultManyResult[]> {
  return mapLimit(targetNames, options.concurrency ?? 4, async (target) => {
    try {
      return { target, result: await consultEmployee(workspaceRoot, target, input, options) };
    } catch (error) {
      return { target, error: asErrorMessage(error) };
    }
  });
}

export async function compactEmployee(
  workspaceRoot: string,
  targetName: string,
  options: TaskRunnerOptions = {},
): Promise<CompactResult> {
  const initial = loadEmployee(workspaceRoot, targetName);
  assertActive(initial);
  const handle = await acquireEmployeeLock(initial, options);
  let rpc: RpcProcess | undefined;
  try {
    const employee = loadEmployee(workspaceRoot, targetName);
    assertActive(employee);
    const tools = allowlistFor(employee);
    const started = Date.now();
    rpc = new RpcProcess(rpcOptions(employee, tools, options));
    const compaction = await rpc.compact({
      timeoutMs: options.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
    });
    await rpc.close();
    const oldGeneration = employee.metadata.generation.current;
    const oldFile = employee.metadata.generation.currentFile;
    const { built, employee: updated } = buildAndCommitGeneration({
      workspaceRoot,
      employeeName: targetName,
      newIndex: oldGeneration + 1,
    });
    return {
      target: targetName,
      oldGeneration,
      newGeneration: updated.metadata.generation.current,
      oldFile,
      newFile: built.record.file,
      compaction,
      built,
      elapsedMs: Date.now() - started,
    };
  } finally {
    await rpc?.close().catch(() => undefined);
    await handle.release();
  }
}

export async function getEmployeeStatus(
  workspaceRoot: string,
  targetName: string,
  options: TaskRunnerOptions = {},
): Promise<EmployeeStatus> {
  const employee = loadEmployee(workspaceRoot, targetName);
  const lock = getLockStatus(employee.companyDir, targetName);
  let recentActivity: string | undefined;
  try {
    recentActivity = statSync(employee.currentGenerationPath).mtime.toISOString();
  } catch {
    recentActivity = undefined;
  }
  let rpc: RpcProcess | undefined;
  let state: RpcState | undefined;
  let stats: RpcSessionStats | undefined;
  let error: string | undefined;
  try {
    const tools = allowlistFor(employee);
    rpc = new RpcProcess(rpcOptions(employee, tools, options, false));
    const [stateResult, statsResult] = await Promise.all([
      rpc.getState(),
      rpc.getSessionStats(),
    ]);
    state = stateResult;
    stats = statsResult;
  } catch (cause) {
    error = asErrorMessage(cause);
  } finally {
    await rpc?.close().catch(() => undefined);
  }
  const model = state?.model
    ? [state.model.provider, state.model.id].filter((value) => typeof value === "string" && value.length > 0).join("/")
    : undefined;
  return {
    target: targetName,
    active: employee.metadata.active,
    busy: lock.held,
    ...(lock.owner === undefined ? {} : { lockOwner: lock.owner }),
    generation: employee.metadata.generation.current,
    sessionFile: employee.currentGenerationPath,
    ...(recentActivity === undefined ? {} : { recentActivity }),
    ...(model === undefined || model.length === 0 ? {} : { model }),
    ...(state?.isStreaming === undefined ? {} : { isStreaming: state.isStreaming }),
    ...(state?.isCompacting === undefined ? {} : { isCompacting: state.isCompacting }),
    ...(state?.autoCompactionEnabled === undefined
      ? {}
      : { autoCompactionEnabled: state.autoCompactionEnabled }),
    ...(stats?.contextUsage === undefined ? {} : { contextUsage: stats.contextUsage }),
    ...(stats?.tokens === undefined ? {} : { tokens: stats.tokens }),
    ...(stats?.cost === undefined ? {} : { cost: stats.cost }),
    ...(error === undefined ? {} : { error }),
    uiWarnings: [...(rpc?.uiWarnings ?? [])],
  };
}
