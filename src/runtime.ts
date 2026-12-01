import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Diagnostic,
  type LoadedEmployee,
  type LockHandle,
  type LockOwner,
} from "./types.js";
import { RteamError, asErrorMessage, isRteamError } from "./errors.js";
import { scanEmployeeCost } from "./cost.js";
import { loadEmployee } from "./employee.js";
import { inspectGeneration } from "./generation.js";
import { agentExtensionIdentity, ensureRteamAgentExtension } from "./scaffold.js";
import { readCompactRequest, removeCompactRequest } from "./compact-request.js";
import { getLockStatus, createEmployeeLock } from "./lock.js";
import { buildAndCommitGeneration, type BuiltGeneration } from "./generation-builder.js";
import {
  RpcProcess,
  type RpcCompactionEvent,
  type RpcCompactionResult,
  type RpcEventRecord,
  type RpcRunResult,
  type RpcSessionStats,
  type RpcState,
  type RpcUsage,
} from "./rpc.js";
import { computeToolAllowlist, computeTrustedToolPolicy, type TrustedToolPolicy } from "./tools.js";
import { resolveReadOnlyTrust, resolveRpcTrust } from "./project-trust.js";
import { readConfiguredBehavior } from "./thinking.js";
import {
  createProgressReporter,
  delegationSlot,
  type ProgressReporter,
  type TargetProgress,
} from "./progress.js";

export interface TaskRunnerOptions {
  piCommand?: readonly string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  lockTimeoutMs?: number;
  /** Maximum mid-task generation restarts. Defaults to 8. */
  maxRestarts?: number;
  onWait?: (elapsedMs: number) => void;
  /**
   * Display-only progress for a delegated employee: one snapshot per visible
   * change, tagged with its target. Never persisted and never returned in a
   * result — the TUI renders it, everything else ignores it. A throwing
   * callback cannot affect the task (each emission is isolated).
   *
   * Not used by `consult`/`compact`: only `delegateEmployee` reports progress.
   */
  onProgress?: (progress: TargetProgress) => void;
  /**
   * Internal: unique slot for this delegation inside one `delegateMany` call.
   * `delegateMany` sets it per target (input index + name) so duplicate targets
   * (`["bob", "bob"]`) keep separate progress rows.
   */
  progressSlot?: string;
  /** Operator profile holding `trust.json` (`--global-agent-dir`). */
  globalAgentDir?: string;
  /** `--no-trust-project`: force project isolation for this run. */
  noTrustProject?: boolean;
  /**
   * Ancestor employees that led to this run, written to the child as
   * `RTEAM_DELEGATION_CHAIN`. `undefined`/`[]` starts a fresh chain.
   */
  delegationChain?: readonly string[];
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
  /** Number of mid-task generation restarts performed by the supervisor. */
  restarts: number;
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
  /**
   * 1-based generation index to consult. Omitted = the target's current
   * generation. Only indexes recorded in the employee metadata are accepted;
   * arbitrary session paths are never allowed.
   */
  generation?: number;
}

export interface ConsultResult {
  target: string;
  from: string;
  /** Actual generation index whose snapshot was consulted (always present). */
  generation: number;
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

/**
 * pi's context usage. Mirrors `RpcContextUsage`: `tokens`/`percent` stay `null`
 * when the current context is unknown (right after a compaction, before the next
 * assistant turn), and `percent` is absent when the model has no context window.
 */
export interface ContextUsage {
  tokens?: number | null;
  contextWindow?: number;
  percent?: number | null;
}

export interface EmployeeStatus {
  target: string;
  active: boolean;
  busy: boolean;
  lockOwner?: LockOwner;
  generation: number;
  sessionFile: string;
  recentActivity?: string;
  /** Active (session) model, as reported by pi's `get_state`. */
  model?: string;
  /** Active (session) thinking level, as reported by pi's `get_state`. */
  thinking?: string;
  /** Employee-configured model (`settings.defaultProvider/defaultModel`), display only. */
  configuredModel?: string;
  /** Employee-configured thinking (`settings.defaultThinkingLevel`), display only. */
  configuredThinking?: string;
  isStreaming?: boolean;
  isCompacting?: boolean;
  autoCompactionEnabled?: boolean;
  contextUsage?: ContextUsage;
  tokens?: RpcSessionStats["tokens"];
  /** pi's cost for the current session file only (one generation). */
  cost?: number;
  /** Deduplicated cost across every recorded generation (see src/cost.ts). */
  totalCost?: number;
  /** Non-fatal problems while summing totalCost. */
  costWarnings?: Diagnostic[];
  /** Non-fatal problems while reading context usage (never blocks status). */
  contextWarnings?: Diagnostic[];
  error?: string;
  uiWarnings: string[];
}

export interface ConsultManyResult {
  target: string;
  result?: ConsultResult;
  error?: string;
}

/**
 * Outcome of one `delegateMany` target.
 *
 * A failed target never cancels the other targets and never drops their text:
 * successes and failures are reported side by side, in input order.
 */
export interface DelegateManyResult {
  target: string;
  result?: DelegateResult;
  error?: string;
  /** rteam error code when available (`TASK_FAILED`, `LOCK_TIMEOUT`, ...). */
  code?: string;
}

const DEFAULT_TASK_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_GENERATION_RESTARTS = 8;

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

/** Report trusted-mode tool-policy warnings once per launch. */
function reportTrustedPolicy(policy: TrustedToolPolicy): void {
  for (const warning of policy.warnings) {
    process.stderr.write(`rteam: warning: ${warning.message} [${warning.code}]\n`);
  }
}

/**
 * Tool strategy for a launch.
 *
 * Non-trusted runs keep the historical strict `--tools` allowlist. Trusted runs use
 * pi's deny-only `--exclude-tools` so that project extensions registering tools at
 * runtime (unknown names) stay usable.
 */
function toolStrategy(
  employee: LoadedEmployee,
  trusted: boolean,
): { trustedTools?: { excludeTools: string[] } } {
  if (!trusted) return {};
  const policy = computeTrustedToolPolicy({ employeeTools: employee.metadata.tools });
  if (policy.errors.length > 0) {
    throw new RteamError(
      "INVALID_SETTINGS",
      `Employee "${employee.metadata.name}" has an invalid tool configuration: ${policy.errors.map((entry) => entry.message).join("; ")}`,
    );
  }
  reportTrustedPolicy(policy);
  return { trustedTools: { excludeTools: policy.excludeTools } };
}

function rpcOptions(
  employee: LoadedEmployee,
  tools: string[],
  options: TaskRunnerOptions,
  ensureExtension = true,
  applyBehavior = true,
  readOnly = false,
) {
  if (ensureExtension) {
    const extension = ensureRteamAgentExtension(
      agentExtensionIdentity(employee.workspaceRoot, employee.metadata.name),
    );
    if (extension.skippedCustom) {
      const behavior = readConfiguredBehavior(employee.settings);
      const detail =
        behavior.model === undefined && behavior.thinking === undefined
          ? ""
          : `; configured model/thinking (${behavior.model ?? "-"} / ${behavior.thinking ?? "-"}) will not be applied automatically. Restore the generated extension or clear the override`;
      process.stderr.write(
        `rteam: warning: custom extension left untouched at ${extension.path}${detail}\n`,
      );
    }
  }
  const trustOptions = {
    workspaceRoot: employee.workspaceRoot,
    ...(options.globalAgentDir === undefined ? {} : { globalAgentDir: options.globalAgentDir }),
    ...(options.noTrustProject === undefined ? {} : { noTrustProject: options.noTrustProject }),
    ...(options.env === undefined ? {} : { env: options.env }),
  } as const;
  // `status` and other read-only paths must never load project extension code.
  const trust = readOnly ? resolveReadOnlyTrust(trustOptions) : resolveRpcTrust(trustOptions);
  return {
    workspaceRoot: employee.workspaceRoot,
    companyDir: employee.companyDir,
    employeeName: employee.metadata.name,
    employeeDir: employee.employeeDir,
    sessionFile: employee.currentGenerationPath,
    tools,
    applyBehavior,
    trustFlags: trust.flags,
    ...toolStrategy(employee, trust.trusted),
    ...(options.piCommand === undefined ? {} : { piCommand: options.piCommand }),
    ...(options.env === undefined ? {} : { env: options.env }),
    delegationChain: options.delegationChain ?? [],
  } as const;
}

/**
 * `extraOnWait` is an additional lock-wait hook (progress). It is composed with
 * `options.onWait` so the caller's hook keeps running and parallel targets never
 * overwrite each other's queued row.
 */
async function acquireEmployeeLock(
  employee: LoadedEmployee,
  options: TaskRunnerOptions,
  extraOnWait?: (elapsedMs: number) => void,
): Promise<LockHandle> {
  const onWait =
    extraOnWait === undefined
      ? options.onWait
      : (elapsedMs: number): void => {
          options.onWait?.(elapsedMs);
          extraOnWait(elapsedMs);
        };
  const lock = createEmployeeLock(employee.companyDir, employee.metadata.name, {
    ...(onWait === undefined ? {} : { onWait }),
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

function addRpcUsage(target: RpcUsage, usage: RpcUsage): void {
  target.input += usage.input;
  target.output += usage.output;
  target.cacheRead += usage.cacheRead;
  target.cacheWrite += usage.cacheWrite;
  target.totalTokens += usage.totalTokens;
  target.cost += usage.cost;
}

function successfulCompactions(run: RpcRunResult): RpcCompactionEvent[] {
  return run.compactions.filter((event) => event.result !== undefined && event.aborted !== true);
}

function continuationMessage(input: DelegateInput, generation: number): string {
  return `Your session was compacted at a safe point and moved to rteam generation ${generation}.

Continue the original delegated task from where it left off. Do not repeat work that is already complete. The original task was:

${input.task.trim()}

Expected output:
${(input.expectedOutput ?? "Complete the task and reply with a concise report describing what you changed, what you verified, and any blockers.").trim()}

Work autonomously. When finished, send a final report to the caller.`;
}

interface SupervisedRunResult {
  result: RpcRunResult;
  /** True when the run was deliberately aborted at a compaction safe point. */
  interrupted: boolean;
  /** True when the compaction happened after agent_end and the task was complete. */
  terminal: boolean;
}

/**
 * Run one prompt while watching for automatic compaction. Every successful
 * compaction ends the run at that safe point so the caller can build one
 * generation. Mid-run events are followed by a continuation; post-run events
 * capture the completed final answer and terminate without restarting.
 */
async function runSupervisedPrompt(
  rpc: RpcProcess,
  message: string,
  options: TaskRunnerOptions,
): Promise<SupervisedRunResult> {
  if (options.signal?.aborted) {
    throw new RteamError("TASK_ABORTED", "RPC prompt was aborted before it started");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
  const started = Date.now();
  const startSeq = rpc.events.length;
  const debug = process.env.RTEAM_DEBUG_SUPERVISOR === "1";
  const debugLog = (...values: unknown[]): void => {
    if (debug) process.stderr.write(`rteam:supervisor ${values.map(String).join(" ")}\n`);
  };
  debugLog("start", startSeq, timeoutMs);
  const settledWaiter = rpc.waitForEvent((event) => event.type === "agent_settled", {
    afterSeq: startSeq,
    timeoutMs,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });

  let accepted: { disposition: string };
  try {
    accepted = await rpc.prompt(message, Math.min(30_000, timeoutMs));
  } catch (error) {
    settledWaiter.cancel();
    void settledWaiter.promise.catch(() => undefined);
    await rpc.abort().catch(() => undefined);
    throw error;
  }
  debugLog("prompt-response", accepted.disposition, rpc.events.length, Date.now() - started);
  if (accepted.disposition === "handled") {
    settledWaiter.cancel();
    void settledWaiter.promise.catch(() => undefined);
    return {
      result: rpc.resultSince("handled", startSeq, Date.now() - started, undefined),
      interrupted: false,
      terminal: false,
    };
  }

  // Start at the event cursor from before the prompt. If a pre-prompt
  // compaction arrived before the prompt response was observed, treat it as a
  // safe-point restart rather than silently skipping it.
  let cursor = startSeq;
  let settledEvent: RpcEventRecord | undefined;
  let interrupted = false;
  let terminal = false;
  let terminalResult: RpcRunResult | undefined;
  try {
    for (;;) {
      const elapsed = Date.now() - started;
      const remaining = timeoutMs - elapsed;
      if (remaining <= 0) {
        throw new RteamError("RPC_TIMEOUT", `Task timed out after ${timeoutMs}ms`, { hint: rpc.stderr });
      }
      const compactionWaiter = rpc.waitForEvent((event) => event.type === "compaction_end", {
        afterSeq: cursor,
        timeoutMs: remaining,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      const compactionPromise = compactionWaiter.promise.then((event) => ({
        kind: "compaction" as const,
        event,
      }));
      const settlePromise = settledWaiter.promise.then((event) => ({
        kind: "settled" as const,
        event,
      }));

      let winner: { kind: "compaction"; event: RpcEventRecord } | { kind: "settled"; event: RpcEventRecord };
      try {
        winner = await Promise.race([compactionPromise, settlePromise]);
      } catch (error) {
        compactionWaiter.cancel();
        void compactionWaiter.promise.catch(() => undefined);
        throw error;
      }

      if (winner.kind === "settled") {
        settledEvent = winner.event;
        compactionWaiter.cancel();
        void compactionWaiter.promise.catch(() => undefined);
        break;
      }

      const event = winner.event as RpcCompactionEvent;
      const index = rpc.events.indexOf(winner.event);
      cursor = index >= 0 ? index + 1 : rpc.events.length;
      debugLog(
        "compaction",
        "index=" + String(index),
        "reason=" + String(event.reason),
        "result=" + String(event.result !== undefined),
        "aborted=" + String(event.aborted),
        "error=" + String(event.errorMessage),
        "willRetry=" + String(event.willRetry),
        "events=" + String(rpc.events.length),
      );
      if (event.result === undefined || event.aborted === true || event.errorMessage !== undefined) {
        continue;
      }
      const agentEndSeen = rpc.events
        .slice(startSeq, index >= 0 ? index : rpc.events.length)
        .some((entry) => entry.type === "agent_end");
      // Every successful compaction ends this run at the safe point. The
      // caller either restarts with a continuation (mid-run) or commits the
      // final answer and stops (post-run).
      debugLog("agentEndSeen", agentEndSeen, "terminal=", agentEndSeen && event.willRetry !== true);
      interrupted = true;
      terminal = agentEndSeen && event.willRetry !== true;
      if (terminal) {
        // The final assistant response already exists. Capture it before
        // aborting so an aborted synthetic message cannot replace it.
        terminalResult = rpc.resultSince(
          accepted.disposition === "started" || accepted.disposition === "queued"
            ? accepted.disposition
            : "unknown",
          startSeq,
          Date.now() - started,
          undefined,
        );
        terminalResult.aborted = false;
      }
      try {
        await rpc.abort();
      } catch (error) {
        throw error;
      }
      if (!terminal) {
        try {
          settledEvent = await settledWaiter.promise;
        } catch (error) {
          throw error;
        }
      } else {
        // The abort still has to settle the RPC process before the caller
        // closes it; an exit is also acceptable for this terminal path.
        await settledWaiter.promise.catch(() => undefined);
      }
      break;
    }
  } catch (error) {
    await rpc.abort().catch(() => undefined);
    throw error;
  }

  return {
    result:
      terminalResult ??
      rpc.resultSince(
        accepted.disposition === "started" || accepted.disposition === "queued"
          ? accepted.disposition
          : "unknown",
        startSeq,
        Date.now() - started,
        settledEvent,
      ),
    interrupted,
    terminal,
  };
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
  // One reporter per target: parallel delegations must never share state.
  const progress = createProgressReporter(targetName, {
    ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
    ...(options.progressSlot === undefined ? {} : { slot: options.progressSlot }),
  });
  let initial: LoadedEmployee;
  let handle: LockHandle;
  try {
    if (input.task.trim().length === 0) {
      throw new RteamError("INVALID_INPUT", "Delegate task must not be empty");
    }
    initial = loadEmployee(workspaceRoot, targetName);
    assertActive(initial);
    handle = await acquireEmployeeLock(initial, options, (elapsedMs) =>
      progress.setPhase("queued", { waitMs: elapsedMs }),
    );
  } catch (error) {
    reportFailure(progress, error);
    throw error;
  }
  progress.setPhase("starting", { generation: initial.metadata.generation.current });
  let rpc: RpcProcess | undefined;
  let contextRefresher: ContextRefresher | undefined;
  try {
    // Reload after acquiring the lock: the employee may have been updated while queued.
    let employee = loadEmployee(workspaceRoot, targetName);
    assertActive(employee);
    try {
      // A request left by a crashed prior run must not be applied to this task.
      removeCompactRequest(employee.employeeDir);
    } catch {
      // Invalid stale requests are ignored here; a fresh tool call will rewrite it.
    }
    const started = Date.now();
    const from = input.from?.trim() || "human";
    const maxRestarts = options.maxRestarts ?? DEFAULT_MAX_GENERATION_RESTARTS;
    if (!Number.isSafeInteger(maxRestarts) || maxRestarts < 0) {
      throw new RteamError("INVALID_INPUT", "maxRestarts must be a non-negative integer");
    }
    let prompt = delegateMessage(input, from);
    let totalUsage: RpcUsage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: 0,
    };
    let totalCompactions = 0;
    let restarts = 0;
    let sessionFile = employee.currentGenerationPath;
    let generation = employee.metadata.generation.current;
    let finalRun: RpcRunResult | undefined;
    let finalCompactionCommitted = false;
    let terminalCompaction = false;

    for (;;) {
      const tools = allowlistFor(employee);
      let refreshContext: (() => void) | undefined;
      const active = new RpcProcess({
        ...rpcOptions(employee, tools, options),
        // Display-only: child events feed the per-target reducer. Wrapped in a
        // reducer that never throws, and `RpcProcess` isolates it as well.
        onEvent: (event) => {
          progress.reduce(event);
          // Context size only changes when a turn completes (or a compaction
          // lands), so refresh right there instead of on a timer.
          if (event.type === "message_end" || event.type === "compaction_end") refreshContext?.();
        },
      });
      rpc = active;
      // Display-only context size: one cheap probe now (so the window shows up
      // immediately) and one after every completed turn.
      contextRefresher?.stop();
      contextRefresher = createContextRefresher(active, progress);
      refreshContext = () => contextRefresher?.request();
      contextRefresher.request();
      const supervised = await runSupervisedPrompt(active, prompt, options);
      // One last look at the child's context so the final row shows pi's own
      // number instead of the usage estimate of the last turn.
      await contextRefresher?.refresh();
      addRpcUsage(totalUsage, supervised.result.usage);
      totalCompactions += successfulCompactions(supervised.result).length;

      if (supervised.interrupted) {
        await active.close();
        rpc = undefined;
        const oldGeneration = employee.metadata.generation.current;
        const committed = buildAndCommitGeneration({
          workspaceRoot,
          employeeName: targetName,
          newIndex: oldGeneration + 1,
        });
        employee = committed.employee;
        sessionFile = committed.built.absolutePath;
        generation = employee.metadata.generation.current;
        if (supervised.terminal) {
          finalRun = supervised.result;
          finalCompactionCommitted = true;
          terminalCompaction = true;
          break;
        }
        // A new generation is a new context: drop the previous buffer so old
        // text can never be presented as the current progress.
        contextRefresher?.stop();
        contextRefresher = undefined;
        progress.reset({ generation });
        progress.setPhase("restarting", { generation });
        restarts += 1;
        if (restarts > maxRestarts) {
          throw new RteamError(
            "TASK_FAILED",
            `Employee "${targetName}" exceeded the maximum of ${maxRestarts} generation restarts`,
          );
        }
        prompt = continuationMessage(input, generation);
        continue;
      }

      finalRun = supervised.result;
      break;
    }

    if (!finalRun) {
      throw new RteamError("TASK_FAILED", `Task for "${targetName}" did not produce a run result`);
    }

    let finalRpc: RpcProcess | undefined = rpc;
    const uiWarnings = [...(finalRpc?.uiWarnings ?? [])];
    const finalPostCompactions = successfulCompactions(finalRun);

    let compactSelf = false;
    let compactError: string | undefined;
    let request: ReturnType<typeof readCompactRequest>;
    try {
      request = readCompactRequest(employee.employeeDir);
    } catch (error) {
      // Invalid requests are reported but never block an otherwise successful task.
      compactError = asErrorMessage(error);
      process.stderr.write(`rteam: warning: ${compactError}\n`);
      removeCompactRequest(employee.employeeDir);
      request = undefined;
    }

    if (terminalCompaction && request) {
      // The post-run auto-compaction already satisfies a compact_self request.
      compactSelf = true;
      removeCompactRequest(employee.employeeDir);
      request = undefined;
    }

    if (finalPostCompactions.length > 0 && !finalCompactionCommitted) {
      if (!finalRpc) {
        throw new RteamError("RPC_EXITED", "Cannot commit post-run compaction after the RPC process closed");
      }
      await finalRpc.close();
      finalRpc = undefined;
      rpc = undefined;
      const oldGeneration = employee.metadata.generation.current;
      const committed = buildAndCommitGeneration({
        workspaceRoot,
        employeeName: targetName,
        newIndex: oldGeneration + 1,
      });
      employee = committed.employee;
      sessionFile = committed.built.absolutePath;
      generation = employee.metadata.generation.current;
      // Post-run auto-compaction already compacted the session; a pending
      // compact_self request is satisfied by that event.
      if (request) {
        compactSelf = true;
        removeCompactRequest(employee.employeeDir);
        request = undefined;
      }
    }

    if (request) {
      try {
        if (!finalRpc) {
          throw new RteamError("RPC_EXITED", "Cannot consume compact request after the RPC process closed");
        }
        await finalRpc.compact({
          timeoutMs: options.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS,
        });
        await finalRpc.close();
        finalRpc = undefined;
        rpc = undefined;
        const oldGeneration = employee.metadata.generation.current;
        const committed = buildAndCommitGeneration({
          workspaceRoot,
          employeeName: targetName,
          newIndex: oldGeneration + 1,
        });
        employee = committed.employee;
        sessionFile = committed.built.absolutePath;
        generation = employee.metadata.generation.current;
        totalCompactions += 1;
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

    const text = assertRunSucceeded(targetName, finalRun);
    progress.setPhase("done", { generation });
    return {
      target: targetName,
      from,
      text,
      usage: totalUsage,
      ...(finalRun.stopReason === undefined ? {} : { stopReason: finalRun.stopReason }),
      aborted: finalRun.aborted,
      sessionFile,
      generation,
      compactions: totalCompactions,
      restarts,
      ...(compactSelf ? { compactSelf } : {}),
      ...(compactError === undefined ? {} : { compactError }),
      elapsedMs: Date.now() - started,
      uiWarnings,
    };
  } catch (error) {
    reportFailure(progress, error);
    throw error;
  } finally {
    contextRefresher?.stop();
    await rpc?.close().catch(() => undefined);
    await handle.release();
  }
}

/**
 * Display-only context-size refresher.
 *
 * `get_session_stats` is safe to call while the child is running: pi starts the
 * prompt without blocking its RPC loop and `getSessionStats()` is a synchronous
 * projection over the session entries (no agent lock, no model call). Polling is
 * therefore cheap and never delays the delegation.
 *
 * When pi cannot answer (plugin provider without `contextWindow`, or the command
 * fails) we fall back to `get_state().model.contextWindow` for the window only —
 * the assistant-usage estimate inside the reducer already covers the tokens.
 * Everything here is best-effort: errors are swallowed and can never change the
 * delegate result.
 */
interface ContextRefresher {
  /** Best-effort poll, coalesced with any poll already in flight. */
  request(): void;
  /** Await one poll (used before the terminal phase, so the last number is real). */
  refresh(): Promise<void>;
  stop(): void;
}

/**
 * Probes are display-only, so they get a much shorter timeout than a real
 * command: a wedged child must never hold up the delegation's terminal phase.
 */
const CONTEXT_PROBE_TIMEOUT_MS = 5_000;

function createContextRefresher(rpc: RpcProcess, progress: ProgressReporter): ContextRefresher {
  let stopped = false;
  let queued = false;
  let chain: Promise<void> = Promise.resolve();

  const run = async (): Promise<void> => {
    try {
      const stats: RpcSessionStats = await rpc.getSessionStats({ timeoutMs: CONTEXT_PROBE_TIMEOUT_MS });
      const usage = stats.contextUsage;
      if (usage !== undefined) {
        progress.setContext({
          // `null` is pi's "unknown" (e.g. right after a compaction): propagate it
          // so the UI drops the stale number instead of showing a wrong one.
          ...(usage.tokens === undefined ? {} : { tokens: usage.tokens }),
          ...(usage.contextWindow === undefined ? {} : { contextWindow: usage.contextWindow }),
          ...(usage.percent === undefined ? {} : { percent: usage.percent }),
          estimated: false,
        });
        if (usage.contextWindow !== undefined) return;
      }
    } catch {
      // Progress must never surface an error; fall through to the state probe.
    }
    try {
      const state = await rpc.getState({ timeoutMs: CONTEXT_PROBE_TIMEOUT_MS });
      const window = state.model?.contextWindow;
      if (typeof window === "number" && Number.isFinite(window) && window > 0) {
        progress.setContext({ contextWindow: window });
      }
    } catch {
      // Same: keep the last known values.
    }
  };

  const enqueue = (): Promise<void> => {
    chain = chain
      .then(() => (stopped ? undefined : run()))
      .catch(() => undefined);
    return chain;
  };

  return {
    request(): void {
      if (stopped || queued) return;
      queued = true;
      void enqueue().finally(() => {
        queued = false;
      });
    },
    refresh(): Promise<void> {
      return enqueue();
    },
    stop(): void {
      stopped = true;
    },
  };
}

/** Classify a delegate failure for the progress row (display only). */
function reportFailure(progress: ProgressReporter, error: unknown): void {
  if (isRteamError(error) && error.code === "TASK_ABORTED") {
    progress.setPhase("aborted");
    return;
  }
  progress.setPhase("failed", isRteamError(error) ? { code: error.code } : {});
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

/**
 * Resolve which generation a consult reads.
 *
 * `requested === undefined` keeps the historical behaviour (the target's current
 * generation). An explicit index must be a safe positive integer recorded in the
 * employee metadata and must still resolve to a present, parseable session file:
 * anything else is a hard error, never a silent fallback to the current
 * generation. Only metadata-recorded paths are used, so no caller can supply an
 * arbitrary path (`record.file` is validated to be under `sessions/`).
 */
export function resolveConsultGeneration(
  employee: LoadedEmployee,
  requested: number | undefined,
): { index: number; sourcePath: string } {
  if (requested === undefined) {
    return { index: employee.metadata.generation.current, sourcePath: employee.currentGenerationPath };
  }
  if (!Number.isSafeInteger(requested) || requested < 1) {
    throw new RteamError(
      "INVALID_INPUT",
      `Generation must be a positive integer, got ${String(requested)}`,
    );
  }
  const record = employee.metadata.generation.generations.find((entry) => entry.index === requested);
  if (record === undefined) {
    throw new RteamError(
      "GENERATION_MISSING",
      `${employee.metadata.name}: generation ${requested} does not exist (available: ${employee.metadata.generation.generations
        .map((entry) => entry.index)
        .join(", ") || "none"})`,
    );
  }
  const inspection = inspectGeneration(employee.employeeDir, record);
  if (!inspection.exists) {
    throw new RteamError(
      "GENERATION_MISSING",
      `${employee.metadata.name}: generation ${requested} file is missing (${record.file})`,
    );
  }
  if (!inspection.valid) {
    throw new RteamError(
      "GENERATION_INVALID",
      `${employee.metadata.name}: generation ${requested} is not a valid session (${record.file}): ${
        inspection.error ?? "invalid session content"
      }`,
    );
  }
  return { index: record.index, sourcePath: inspection.absolutePath };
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
  const resolved = resolveConsultGeneration(employee, input.generation);
  const snapshot = snapshotSession(resolved.sourcePath);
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
      generation: resolved.index,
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

/**
 * Run one delegation per target, all at once.
 *
 * There is deliberately no concurrency limit: N targets start N pi processes.
 * Duplicate targets are not filtered either — they queue on the employee FIFO
 * lock, so the same employee still runs one task at a time. A failure is
 * captured per target (never cancels the others) and results keep the input
 * order, so callers can zip them with the requested targets.
 *
 * `options.onProgress` (display-only) is forwarded unchanged to every target;
 * each `delegateEmployee` builds its own reporter, and every snapshot carries
 * its `target`, so parallel targets never write into each other's row.
 */
export async function delegateMany(
  workspaceRoot: string,
  targetNames: readonly string[],
  input: DelegateInput,
  options: TaskRunnerOptions = {},
): Promise<DelegateManyResult[]> {
  const settled = await Promise.allSettled(
    targetNames.map((target, index) =>
      delegateEmployee(workspaceRoot, target, input, {
        ...options,
        progressSlot: delegationSlot(index, target),
      }),
    ),
  );
  return settled.map((entry, index) => {
    const target = targetNames[index] as string;
    if (entry.status === "fulfilled") return { target, result: entry.value };
    const error = entry.reason;
    return {
      target,
      error: asErrorMessage(error),
      ...(isRteamError(error) ? { code: error.code } : {}),
    };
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
    rpc = new RpcProcess(rpcOptions(employee, tools, options, false, false, true));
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
  // Display-only: what the employee is configured to use. Applying it is the
  // rteam-agent extension's job on the next authoritative start, never status.
  const configured = readConfiguredBehavior(employee.settings);
  // A local file scan: cheap next to the pi RPC probe above, and it must never
  // make status fail. `totalCost` is omitted when the scan cannot run.
  const costWarnings: Diagnostic[] = [];
  let totalCost: number | undefined;
  try {
    const scan = scanEmployeeCost(employee);
    totalCost = scan.totalCost;
    costWarnings.push(...scan.warnings);
  } catch (cause) {
    costWarnings.push({
      severity: "warning",
      code: "cost-scan-failed",
      message: `Could not sum total cost for ${targetName}: ${asErrorMessage(cause)}`,
    });
  }
  // pi returns no `contextUsage` at all when the active model has no usable
  // `contextWindow` (plugin providers may register models without it). Fall back
  // to the window from `get_state` so at least the size is visible, but never
  // invent a percentage: an unknown context is not 0%.
  const contextWarnings: Diagnostic[] = [];
  let contextUsage: ContextUsage | undefined = stats?.contextUsage;
  const stateWindow = state?.model?.contextWindow;
  const statsWindow = stats?.contextUsage?.contextWindow;
  // Only diagnose a missing window when the probe actually succeeded: if
  // `get_state`/`get_session_stats` failed (`error`), or pi answered without a
  // model/stats object, we know nothing about the model and must not claim its
  // metadata is incomplete.
  const probeComplete =
    error === undefined && state !== undefined && state.model !== undefined && stats !== undefined;
  if (contextUsage === undefined) {
    if (typeof stateWindow === "number" && Number.isFinite(stateWindow) && stateWindow > 0) {
      // Window only: no token estimate exists, so no `tokens`/`percent` key is
      // added. An unknown context is not 0%.
      contextUsage = { contextWindow: stateWindow };
    } else if (probeComplete) {
      const label = model === undefined || model.length === 0 ? "The active model" : `The active model (${model})`;
      contextWarnings.push({
        severity: "warning",
        code: "model-context-window-missing",
        message:
          `${label} does not declare contextWindow, so pi cannot report context usage. ` +
          `Add contextWindow (and maxTokens) to the provider's model definition to see a percentage.`,
      });
    }
  } else if (
    !(typeof statsWindow === "number" && Number.isFinite(statsWindow) && statsWindow > 0) &&
    typeof stateWindow === "number" &&
    Number.isFinite(stateWindow) &&
    stateWindow > 0
  ) {
    // Keep pi's tokens/percent untouched; only fill in the missing window size.
    contextUsage = { ...contextUsage, contextWindow: stateWindow };
  }

  return {
    target: targetName,
    active: employee.metadata.active,
    busy: lock.held,
    ...(lock.owner === undefined ? {} : { lockOwner: lock.owner }),
    generation: employee.metadata.generation.current,
    sessionFile: employee.currentGenerationPath,
    ...(recentActivity === undefined ? {} : { recentActivity }),
    ...(model === undefined || model.length === 0 ? {} : { model }),
    ...(typeof state?.thinkingLevel === "string" && state.thinkingLevel.length > 0
      ? { thinking: state.thinkingLevel }
      : {}),
    ...(configured.model === undefined ? {} : { configuredModel: configured.model }),
    ...(configured.thinking === undefined ? {} : { configuredThinking: configured.thinking }),
    ...(state?.isStreaming === undefined ? {} : { isStreaming: state.isStreaming }),
    ...(state?.isCompacting === undefined ? {} : { isCompacting: state.isCompacting }),
    ...(state?.autoCompactionEnabled === undefined
      ? {}
      : { autoCompactionEnabled: state.autoCompactionEnabled }),
    ...(contextUsage === undefined ? {} : { contextUsage }),
    ...(stats?.tokens === undefined ? {} : { tokens: stats.tokens }),
    ...(stats?.cost === undefined ? {} : { cost: stats.cost }),
    ...(totalCost === undefined ? {} : { totalCost }),
    ...(costWarnings.length === 0 ? {} : { costWarnings }),
    ...(contextWarnings.length === 0 ? {} : { contextWarnings }),
    ...(error === undefined ? {} : { error }),
    uiWarnings: [...(rpc?.uiWarnings ?? [])],
  };
}
