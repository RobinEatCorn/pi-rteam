import type {
  EmployeeListEntry,
  EmployeePermissions,
  EmployeeToolConfig,
  GenerationInspection,
  LoadedEmployee,
} from "./types.js";
import { RteamError, asErrorMessage, isRteamError } from "./errors.js";
import { join } from "node:path";
import { isPlainObject, readJsonIfExists } from "./fs-utils.js";
import { hasPermission } from "./permissions.js";
import {
  getEmployeeDetails,
  getEmployeeHistory,
  listEmployees,
  loadEmployee,
  readEmployeePermissions,
} from "./employee.js";
import {
  consultMany,
  compactEmployee,
  delegateEmployee,
  delegateMany,
  getEmployeeStatus,
  type ConsultManyResult,
  type CompactResult,
  type DelegateManyResult,
  type DelegateResult,
  type TaskRunnerOptions,
} from "./runtime.js";
import { recruitEmployee } from "./scaffold.js";
import { fireEmployee, parseModelSpec, updateEmployee } from "./operations.js";
import {
  DelegateProgressRegistry,
  type DelegateProgressUi,
  type TargetProgress,
} from "./progress.js";
import {
  DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS,
  cloneEmployeeLocked,
  fireEmployeeLocked,
  recruitEmployeeLocked,
  renameEmployeeLocked,
  updateEmployeeLocked,
} from "./management.js";
import {
  assertDelegationAllowed,
  readDelegationPath,
} from "./delegation.js";
import { parseThinkingLevel, readConfiguredBehavior, type ConfiguredBehavior } from "./thinking.js";
import { checkProtectedToolCall } from "./guard.js";
import { writeHandoff } from "./handoff.js";
import {
  compactRequestPath,
  createCompactRequest,
  writeCompactRequest,
} from "./compact-request.js";
import { RTEAM_TOOL_NAME } from "./tools.js";

/**
 * The generated employee wrapper supplies these values. The model can never
 * choose the caller identity through tool arguments.
 */
export interface RteamAgentIdentity {
  employee: string;
  workspaceRoot: string;
  companyDir: string;
  employeeDir: string;
}

export interface RteamAgentOperations {
  loadEmployee: typeof loadEmployee;
  /** Guard-only permission lookup (no generation recovery, fails closed). */
  readEmployeePermissions: typeof readEmployeePermissions;
  listEmployees: typeof listEmployees;
  getEmployeeDetails: typeof getEmployeeDetails;
  getEmployeeHistory: typeof getEmployeeHistory;
  /** Read-only live status of one employee (delegates to `rteam status`). */
  getEmployeeStatus: typeof getEmployeeStatus;
  delegateEmployee: typeof delegateEmployee;
  delegateMany: typeof delegateMany;
  consultMany: typeof consultMany;
  compactEmployee: typeof compactEmployee;
  recruitEmployee: typeof recruitEmployee;
  recruitEmployeeLocked: typeof recruitEmployeeLocked;
  updateEmployee: typeof updateEmployee;
  updateEmployeeLocked: typeof updateEmployeeLocked;
  fireEmployee: typeof fireEmployee;
  fireEmployeeLocked: typeof fireEmployeeLocked;
  renameEmployeeLocked: typeof renameEmployeeLocked;
  cloneEmployeeLocked: typeof cloneEmployeeLocked;
}
const AUTO_CONTINUE_PROMPT =
  "Your rteam session was compacted at a safe point and moved to a new generation. Continue the current task from where it left off. Do not repeat work that is already complete.";

const DEFAULT_OPERATIONS: RteamAgentOperations = {
  loadEmployee,
  readEmployeePermissions,
  listEmployees,
  getEmployeeDetails,
  getEmployeeHistory,
  getEmployeeStatus,
  delegateEmployee,
  delegateMany,
  consultMany,
  compactEmployee,
  recruitEmployee,
  recruitEmployeeLocked,
  updateEmployee,
  updateEmployeeLocked,
  fireEmployee,
  fireEmployeeLocked,
  renameEmployeeLocked,
  cloneEmployeeLocked,
};

export interface RteamAgentOptions {
  operations?: Partial<RteamAgentOperations>;
  now?: () => Date;
}

export interface RteamPiApi {
  registerTool(definition: RteamToolDefinition): void;
  on(event: string, handler: (event: any, ctx: any) => unknown): () => void;
  appendEntry(customType: string, data?: unknown): string;
  /** Present in pi >= 1.7.0; optional so custom wrappers keep compiling. */
  setModel?(model: RteamExtensionModel): Promise<boolean>;
  /** Present in pi >= 1.7.0; optional so custom wrappers keep compiling. */
  getThinkingLevel?(): string;
  /** Present in pi >= 1.7.0; optional so custom wrappers keep compiling. */
  setThinkingLevel?(level: string): void;
}

/** Minimal pi `Model` shape used by the behaviour applier. */
export interface RteamExtensionModel {
  provider: string;
  id: string;
  name?: string;
}

/** Minimal pi `ctx.modelRegistry` shape used by the behaviour applier. */
export interface RteamModelRegistry {
  find?(provider: string, modelId: string): RteamExtensionModel | undefined;
  getAvailable?(): RteamExtensionModel[];
  getAll?(): RteamExtensionModel[];
}

/**
 * `RTEAM_APPLY_BEHAVIOR=0` disables applying the employee model/thinking.
 * rteam sets it for read-only `status` runs so status never writes a session.
 * Unset means "apply" (a hand-run `pi` in the employee agentDir behaves like
 * rteam, which is what Q1=A asks for).
 */
export function behaviorApplyEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RTEAM_APPLY_BEHAVIOR !== "0";
}

export interface RteamToolContext {
  mode: "tui" | "rpc" | "json" | "print";
  cwd: string;
  ui: DelegateProgressUi & {
    notify(message: string, type?: "info" | "warning" | "error"): void;
  };
  compact(options: {
    customInstructions?: string;
    onComplete?: (result: unknown) => void;
    onError?: (error: Error) => void;
  }): void;
  abort?(): void;
  shutdown(): void;
}

export interface RteamToolDefinition {
  name: string;
  label: string;
  description: string;
  promptSnippet: string;
  promptGuidelines: string[];
  parameters: Record<string, unknown>;
  /**
   * Optional pi scheduling hint. rteam omits it so independent `rteam` calls in
   * one message (or one codemode script) can run in parallel; the employee FIFO
   * lock keeps same-employee work serialized.
   */
  executionMode?: "sequential" | "parallel";
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: ((update: unknown) => void) | undefined,
    ctx: RteamToolContext,
  ): Promise<{
    content: Array<{ type: "text"; text: string }>;
    details: Record<string, unknown>;
    isError?: boolean;
  }>;
}

const ACTIONS = [
  "list",
  "show",
  "history",
  "status",
  "delegate",
  "consult",
  "compact",
  "recruit",
  "update",
  "fire",
  "rename",
  "clone",
] as const;

const RTEAM_TOOL_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...ACTIONS, "compact_self"] },
    target: {
      anyOf: [
        { type: "string" },
        { type: "array", items: { type: "string" }, minItems: 1 },
      ],
    },
    name: { type: "string" },
    task: { type: "string" },
    expectedOutput: { type: "string" },
    question: { type: "string" },
    generation: { type: "integer", minimum: 1 },
    description: { type: "string" },
    agentsMd: { type: "string" },
    model: { type: "string" },
    thinking: { type: "string" },
    clearThinking: { type: "boolean" },
    permissions: {
      type: "object",
      additionalProperties: { type: "boolean" },
    },
    tools: {
      type: "object",
      additionalProperties: false,
      properties: {
        allow: { type: "array", items: { type: "string" } },
        deny: { type: "array", items: { type: "string" } },
        extensions: { type: "array", items: { type: "string" } },
      },
    },
    settings: { type: "object", additionalProperties: true },
    includeInactive: { type: "boolean" },
    purge: { type: "boolean" },
    confirmPurge: { type: "boolean" },
    withExtensions: { type: "boolean" },
    timeoutSeconds: { type: "number" },
    lockTimeoutSeconds: { type: "number" },
    concurrency: { type: "number" },
    maxGenerations: { type: "number" },
  },
  required: ["action"],
};

function stringParam(params: Record<string, unknown>, field: string): string | undefined {
  const value = params[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new RteamError("INVALID_INPUT", `${field} must be a string`);
  }
  return value;
}

function booleanParam(params: Record<string, unknown>, field: string): boolean | undefined {
  const value = params[field];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new RteamError("INVALID_INPUT", `${field} must be true or false`);
  }
  return value;
}

function numberParam(params: Record<string, unknown>, field: string): number | undefined {
  const value = params[field];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RteamError("INVALID_INPUT", `${field} must be a finite number`);
  }
  return value;
}

function positiveIntegerParam(
  params: Record<string, unknown>,
  field: string,
): number | undefined {
  const value = params[field];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new RteamError("INVALID_INPUT", `${field} must be a positive integer`);
  }
  return value;
}

function secondsToMs(value: number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (value <= 0) throw new RteamError("INVALID_INPUT", `${field} must be greater than zero`);
  return Math.round(value * 1000);
}

function targetValue(params: Record<string, unknown>): unknown {
  return params.target ?? params.name;
}

function targetsOf(params: Record<string, unknown>, field = "target"): string[] {
  const value = targetValue(params);
  if (typeof value === "string" && value.trim().length > 0) return [value.trim()];
  if (Array.isArray(value) && value.length > 0) {
    if (value.some((entry) => typeof entry !== "string" || entry.trim().length === 0)) {
      throw new RteamError("INVALID_INPUT", `${field} must contain non-empty employee names`);
    }
    return value.map((entry) => (entry as string).trim());
  }
  throw new RteamError("INVALID_INPUT", `${field} is required`);
}

function oneTargetOf(params: Record<string, unknown>, fallback: string, field = "target"): string {
  const value = targetValue(params);
  if (value === undefined) return fallback;
  const targets = targetsOf(params, field);
  if (targets.length !== 1) {
    throw new RteamError("INVALID_INPUT", `${field} must name exactly one employee`);
  }
  return targets[0] as string;
}

function runnerOptions(params: Record<string, unknown>, signal?: AbortSignal): TaskRunnerOptions {
  const timeoutMs = secondsToMs(numberParam(params, "timeoutSeconds"), "timeoutSeconds");
  const lockTimeoutMs = secondsToMs(numberParam(params, "lockTimeoutSeconds"), "lockTimeoutSeconds");
  const maxRestarts = numberParam(params, "maxGenerations");
  if (maxRestarts !== undefined && (!Number.isSafeInteger(maxRestarts) || maxRestarts < 1)) {
    throw new RteamError("INVALID_INPUT", "maxGenerations must be a positive integer");
  }
  return {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(lockTimeoutMs === undefined ? {} : { lockTimeoutMs }),
    ...(maxRestarts === undefined ? {} : { maxRestarts }),
    ...(signal === undefined ? {} : { signal }),
  };
}

/**
 * Management (`recruit`/`update`/`fire`) lock wait. Defaults to 30 s so a
 * management call cannot queue forever behind a long-running task; the model can
 * override it with the existing `lockTimeoutSeconds` parameter.
 */
function managementLockOptions(
  params: Record<string, unknown>,
  signal?: AbortSignal,
): { lockTimeoutMs: number; signal?: AbortSignal } {
  const lockTimeoutMs = secondsToMs(numberParam(params, "lockTimeoutSeconds"), "lockTimeoutSeconds");
  return {
    lockTimeoutMs: lockTimeoutMs ?? DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS,
    ...(signal === undefined ? {} : { signal }),
  };
}

/**
 * Delegation path of the current run: `[ancestors..., thisEmployee]`.
 * Reads `RTEAM_DELEGATION_CHAIN`, which `RpcProcess` always writes explicitly.
 */
function delegationPath(employee: string, signal: AbortSignal | undefined): string[] {
  if (signal?.aborted) {
    throw new RteamError("TASK_ABORTED", "Delegation was aborted before it started");
  }
  return readDelegationPath(process.env, employee);
}

function permissionsParam(params: Record<string, unknown>): Partial<EmployeePermissions> | undefined {
  const value = params.permissions;
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("INVALID_INPUT", "permissions must be an object");
  }
  return value as Partial<EmployeePermissions>;
}

function toolsParam(params: Record<string, unknown>): Partial<EmployeeToolConfig> | undefined {
  const value = params.tools;
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("INVALID_INPUT", "tools must be an object");
  }
  return value as Partial<EmployeeToolConfig>;
}

function requireActive(caller: LoadedEmployee): void {
  if (!caller.metadata.active) {
    throw new RteamError("EMPLOYEE_INACTIVE", `Employee "${caller.metadata.name}" is inactive`);
  }
}

function assertPermission(caller: LoadedEmployee, permission: keyof EmployeePermissions): void {
  if (!hasPermission(caller.metadata.permissions, permission)) {
    throw new RteamError(
      "PERMISSION_DENIED",
      `Employee "${caller.metadata.name}" does not have permission "${permission}"`,
    );
  }
}

function formatUsage(result: { usage: { totalTokens: number; cost: number } }): string {
  return `${result.usage.totalTokens} tokens, $${result.usage.cost.toFixed(4)}`;
}

function formatDelegateEntry(entry: DelegateManyResult): string {
  if (entry.error !== undefined) {
    const code = entry.code === undefined ? "" : ` [${entry.code}]`;
    return `Delegation to ${entry.target} failed${code}: ${entry.error}`;
  }
  return formatDelegate(entry.result as DelegateResult);
}

function formatDelegate(result: DelegateResult): string {
  const parts = [`Delegated to ${result.target} (from ${result.from}).`, result.text];
  if (result.compactSelf) {
    parts.push(`Compaction completed at the task boundary: generation ${result.generation}.`);
  }
  if (result.compactError) {
    parts.push(`Compaction request failed: ${result.compactError}`);
  }
  return parts.join("\n\n");
}

function formatConsult(results: ConsultManyResult[]): string {
  return results
    .map((entry) => {
      if (entry.error) return `${entry.target}: ERROR: ${entry.error}`;
      const result = entry.result;
      return `${entry.target}: ${result?.text ?? "(no answer)"}${
        result ? `\n[generation ${result.generation}; ${formatUsage(result)}]` : ""
      }`;
    })
    .join("\n\n");
}

function formatCompact(result: CompactResult): string {
  return `Compacted ${result.target}: generation ${result.oldGeneration} -> ${result.newGeneration}.\n${result.oldFile} -> ${result.newFile}`;
}

function formatList(entries: EmployeeListEntry[], includeInactive: boolean): string {
  const visible = entries.filter((entry) => includeInactive || entry.employee?.metadata.active !== false);
  if (visible.length === 0) return "(no employees)";
  return visible
    .map((entry) => {
      if (!entry.employee) return `${entry.name}: ERROR: ${entry.error ?? "unreadable"}`;
      const metadata = entry.employee.metadata;
      return `${metadata.name}: ${metadata.active ? "active" : "inactive"}; generation ${metadata.generation.current}; ${metadata.description || "(no description)"}`;
    })
    .join("\n");
}

function formatHistory(entries: GenerationInspection[]): string {
  return entries
    .map((entry) => {
      const record = entry.record;
      return `gen-${String(record.index).padStart(4, "0")}: ${record.status}; ${entry.exists ? "present" : "missing"}; ${entry.valid ? "valid" : "invalid"}; entries=${entry.entryCount}; compactions=${entry.compactionCount}${entry.error ? `; ${entry.error}` : ""}`;
    })
    .join("\n");
}

function formatShow(details: ReturnType<typeof getEmployeeDetails>): Record<string, unknown> {
  const employee = details.employee;
  const configured = readConfiguredBehavior(employee.settings);
  return {
    name: employee.metadata.name,
    description: employee.metadata.description,
    active: employee.metadata.active,
    configuredModel: configured.model ?? null,
    configuredThinking: configured.thinking ?? null,
    generation: employee.metadata.generation.current,
    currentFile: employee.metadata.generation.currentFile,
    permissions: employee.metadata.permissions,
    tools: details.allowlist.tools,
    resources: details.resources,
    generationCount: details.generationCount,
    totalCost: details.costScan.totalCost,
    ...(details.costScan.warnings.length === 0 ? {} : { costWarnings: details.costScan.warnings }),
  };
}

function isNoopCompactionMessage(message: string): boolean {
  return /Nothing to compact|Already compacted/i.test(message);
}

function isAbortedCompactionMessage(message: string): boolean {
  return /\baborted?\b|\bcancelled?\b/i.test(message);
}

function managedHandoff(): boolean {
  return typeof process.env.RTEAM_HANDOFF_PATH === "string" && process.env.RTEAM_HANDOFF_PATH.length > 0;
}

// =========================================================================
// Configured behaviour (employee model / thinking) — Phase 4 TG2B
// =========================================================================

function employeeSettingsPath(identity: RteamAgentIdentity): string {
  return join(identity.employeeDir, "settings.json");
}

function modelKey(model: RteamExtensionModel | undefined): string | undefined {
  if (!model || typeof model.provider !== "string" || typeof model.id !== "string") return undefined;
  return `${model.provider}/${model.id}`;
}

function listRegistryModels(registry: RteamModelRegistry | undefined): RteamExtensionModel[] {
  const models = registry?.getAvailable?.() ?? registry?.getAll?.() ?? [];
  return Array.isArray(models) ? models : [];
}

/** Resolve the configured model without ever inventing a custom/fallback model. */
function resolveConfiguredModel(
  behavior: ConfiguredBehavior,
  registry: RteamModelRegistry | undefined,
  current: RteamExtensionModel | undefined,
): { model?: RteamExtensionModel; error?: string } {
  const modelId = behavior.modelId;
  if (modelId === undefined) return {};
  if (behavior.provider !== undefined) {
    const found = registry?.find?.(behavior.provider, modelId);
    if (found) return { model: found };
    const scanned = listRegistryModels(registry).find(
      (entry) => entry.provider === behavior.provider && entry.id === modelId,
    );
    return scanned ? { model: scanned } : { error: `${behavior.provider}/${modelId}` };
  }
  // Bare model id: prefer the current provider, then a unique catalogue match.
  const sameProvider = current?.provider
    ? registry?.find?.(current.provider, modelId) ??
      listRegistryModels(registry).find((entry) => entry.provider === current.provider && entry.id === modelId)
    : undefined;
  if (sameProvider) return { model: sameProvider };
  const matches = listRegistryModels(registry).filter((entry) => entry.id === modelId);
  if (matches.length === 0) return { error: modelId };
  const only = matches[0];
  if (matches.length === 1 && only !== undefined) return { model: only };
  return { error: `${modelId} (ambiguous across ${matches.map((entry) => entry.provider).join(", ")})` };
}

export interface ApplyConfiguredBehaviorResult {
  status: "applied" | "skipped" | "failed";
  model?: string;
  thinking?: string;
  warnings: string[];
}

/**
 * Apply the employee-level model/thinking override through pi's public API.
 * Never throws: failures degrade to a warning plus "keep the current model".
 * When the model cannot be applied, thinking is not applied either (it would be
 * clamped against the wrong model); a thinking-only configuration still works.
 */
export async function applyConfiguredBehavior(options: {
  settings: Record<string, unknown>;
  registry: RteamModelRegistry | undefined;
  currentModel: RteamExtensionModel | undefined;
  api: Pick<RteamPiApi, "setModel" | "getThinkingLevel" | "setThinkingLevel">;
}): Promise<ApplyConfiguredBehaviorResult> {
  const { settings, registry, currentModel, api } = options;
  const behavior = readConfiguredBehavior(settings);
  const warnings: string[] = [];
  const result: ApplyConfiguredBehaviorResult = { status: "skipped", warnings };
  if (behavior.model === undefined && behavior.thinking === undefined) return result;

  if (behavior.model !== undefined) {
    const resolved = resolveConfiguredModel(behavior, registry, currentModel);
    if (resolved.error !== undefined) {
      const current = modelKey(currentModel) ?? "(unknown)";
      warnings.push(
        `rteam: configured model "${resolved.error}" was not found in the model catalogue; keeping ${current}.`,
      );
      return { status: "failed", warnings };
    }
    const target = resolved.model;
    if (target === undefined) return { status: "failed", warnings };
    if (modelKey(target) !== modelKey(currentModel)) {
      if (api.setModel === undefined) {
        warnings.push("rteam: this pi build cannot change the model from an extension; keeping the session model.");
        return { status: "failed", warnings };
      }
      let applied = false;
      try {
        applied = await api.setModel(target);
      } catch (error) {
        warnings.push(
          `rteam: could not switch to ${modelKey(target) ?? target.id}: ${asErrorMessage(error)}; keeping ${modelKey(currentModel) ?? "(unknown)"}.`,
        );
        return { status: "failed", warnings };
      }
      if (!applied) {
        warnings.push(
          `rteam: no credentials for ${modelKey(target) ?? target.id}; keeping ${modelKey(currentModel) ?? "(unknown)"}.`,
        );
        return { status: "failed", warnings };
      }
      const appliedKey = modelKey(target);
      if (appliedKey !== undefined) result.model = appliedKey;
    }
  }

  const wantedThinking = behavior.thinking;
  if (wantedThinking !== undefined) {
    const currentLevel = api.getThinkingLevel?.();
    if (currentLevel === wantedThinking) {
      // Already there (pi clamps to model capabilities); no write needed.
    } else if (api.setThinkingLevel === undefined) {
      warnings.push("rteam: this pi build cannot change the thinking level from an extension.");
    } else {
      try {
        api.setThinkingLevel(wantedThinking);
        result.thinking = wantedThinking;
      } catch (error) {
        warnings.push(`rteam: could not set thinking level "${wantedThinking}": ${asErrorMessage(error)}.`);
      }
    }
  }

  if (warnings.length > 0) return { ...result, status: "failed" };
  return {
    ...result,
    status: result.model !== undefined || result.thinking !== undefined ? "applied" : "skipped",
  };
}

/**
 * Read the employee settings.json defensively and apply configured behaviour.
 * Exported for tests; the extension wires it to `session_start`.
 */
export async function applyConfiguredBehaviorFromDisk(options: {
  identity: RteamAgentIdentity;
  registry: RteamModelRegistry | undefined;
  currentModel: RteamExtensionModel | undefined;
  api: Pick<RteamPiApi, "setModel" | "getThinkingLevel" | "setThinkingLevel">;
  notify: (message: string, type?: "info" | "warning" | "error") => void;
  env?: NodeJS.ProcessEnv;
}): Promise<ApplyConfiguredBehaviorResult> {
  const { identity, registry, currentModel, api, notify } = options;
  const skipped: ApplyConfiguredBehaviorResult = { status: "skipped", warnings: [] };
  if (!behaviorApplyEnabled(options.env)) return skipped;

  let settings: Record<string, unknown> = {};
  try {
    const raw = readJsonIfExists(employeeSettingsPath(identity));
    if (!isPlainObject(raw)) {
      if (raw !== undefined) {
        const warning = `rteam: ${employeeSettingsPath(identity)} is not a JSON object; keeping the session model/thinking.`;
        notify(warning, "warning");
        return { status: "failed", warnings: [warning] };
      }
      return skipped;
    }
    settings = raw;
  } catch (error) {
    const warning = `rteam: could not read ${employeeSettingsPath(identity)}: ${asErrorMessage(error)}`;
    notify(warning, "warning");
    return { status: "failed", warnings: [warning] };
  }

  const result = await applyConfiguredBehavior({ settings, registry, currentModel, api });
  for (const warning of result.warnings) notify(warning, "warning");
  return result;
}

function requestPath(identity: RteamAgentIdentity): string {
  return compactRequestPath(identity.employeeDir);
}

export function createRteamAgentExtension(
  identity: RteamAgentIdentity,
  options: RteamAgentOptions = {},
): (pi: RteamPiApi) => void {
  for (const field of ["employee", "workspaceRoot", "companyDir", "employeeDir"] as const) {
    if (typeof identity[field] !== "string" || identity[field].length === 0) {
      throw new Error(`rteam-agent identity.${field} must be a non-empty string`);
    }
  }
  const operations: RteamAgentOperations = { ...DEFAULT_OPERATIONS, ...options.operations };
  const now = options.now ?? (() => new Date());
  let pendingSelfCompact = false;
  let compactInFlight = false;
  let agentRunActive = false;
  let agentEndSeen = false;
  let handoffWritten = false;
  let lastInputText: string | undefined;
  let api: RteamPiApi | undefined;

  function appendRequest(mode: "rpc" | "tui", requestId: string): void {
    try {
      api?.appendEntry("rteam-compact-request", {
        requestId,
        mode,
        requestedAt: now().toISOString(),
      });
    } catch {
      // Custom entries are diagnostic only; the state/file is authoritative.
    }
  }

  function writeHandoffResult(
    ctx: RteamToolContext,
    record:
      | { ok: true; reason: string; compactionId?: string; continueWith?: string }
      | { ok: false; error: string },
  ): void {
    if (!managedHandoff()) {
      ctx.ui.notify(
        record.ok ? "rteam: compaction completed; continuing in this session." : `rteam: compaction failed: ${record.error}`,
        record.ok ? "info" : "error",
      );
      return;
    }
    try {
      writeHandoff(identity.employeeDir, {
        ...record,
        at: now().toISOString(),
      });
    } catch (error) {
      ctx.ui.notify(`rteam: could not write compaction handoff: ${asErrorMessage(error)}`, "error");
      return;
    }
    ctx.shutdown();
  }

  function triggerSelfCompaction(ctx: RteamToolContext): void {
    if (!pendingSelfCompact || compactInFlight) return;
    if (ctx.mode !== "tui") return;
    pendingSelfCompact = false;
    compactInFlight = true;
    try {
      ctx.compact({
        customInstructions:
          "Summarize this session so the next rteam generation can continue safely. Preserve the current task, decisions, changed files, verification results, and remaining work.",
        onError: (error) => {
          if (!compactInFlight) return;
          compactInFlight = false;
          const message = asErrorMessage(error);
          if (isNoopCompactionMessage(message)) {
            ctx.ui.notify("rteam: nothing to compact in this session.", "info");
            return;
          }
          if (isAbortedCompactionMessage(message)) {
            ctx.ui.notify("rteam: compaction was aborted; continuing.", "warning");
            return;
          }
          writeHandoffResult(ctx, { ok: false, error: message });
        },
      });
    } catch (error) {
      compactInFlight = false;
      writeHandoffResult(ctx, { ok: false, error: asErrorMessage(error) });
    }
  }

  async function scheduleSelfCompact(
    caller: LoadedEmployee,
    ctx: RteamToolContext,
  ): Promise<{ text: string; details: Record<string, unknown> }> {
    assertPermission(caller, "compactSelf");
    if (ctx.mode === "json" || ctx.mode === "print") {
      throw new RteamError(
        "PERMISSION_DENIED",
        "compact_self is only available in TUI or RPC mode; run the employee through rteam",
      );
    }
    if (ctx.mode === "tui") {
      if (compactInFlight) {
        throw new RteamError("INVALID_INPUT", "A self-compaction is already in progress");
      }
      if (!pendingSelfCompact) {
        pendingSelfCompact = true;
        appendRequest("tui", `self-${Date.now().toString(36)}`);
      }
      return {
        text: "Compaction is scheduled at the next safe point. This session will continue after the rteam wrapper performs the generation handoff.",
        details: {
          action: "compact",
          ok: true,
          caller: identity.employee,
          scheduled: true,
          target: "self",
          mode: "tui",
        },
      };
    }

    // RPC: do not call ctx.compact() from the tool or from turn_end. The
    // delegate supervisor consumes this request at the task boundary, runs
    // RPC compact, and creates the new generation without aborting the task.
    //
    // Parallel tool calls can reach this point at the same time, so the request
    // is claimed synchronously before the first `await`-free write: one queued
    // request per run, a second call is rejected instead of overwriting it.
    if (compactInFlight || pendingSelfCompact) {
      throw new RteamError("INVALID_INPUT", "A self-compaction is already queued or in progress");
    }
    pendingSelfCompact = true;
    const request = createCompactRequest(caller.metadata, "rpc", now());
    const path = requestPath(identity);
    try {
      writeCompactRequest(identity.employeeDir, request);
      appendRequest("rpc", `${request.employee}-${request.requestedAt}`);
    } catch (error) {
      pendingSelfCompact = false;
      throw error;
    }
    return {
      text: `Compaction is queued for the task boundary (${path}). The rteam delegate supervisor will compact and create the next generation after this task settles.`,
      details: {
        action: "compact",
        ok: true,
        caller: identity.employee,
        scheduled: true,
        target: "self",
        mode: "rpc",
        requestPath: path,
      },
    };
  }

  async function executeAction(
    params: Record<string, unknown>,
    ctx: RteamToolContext,
    signal?: AbortSignal,
    progress?: DelegateProgressRegistry,
  ): Promise<{ text: string; details: Record<string, unknown> }> {
    const rawAction = stringParam(params, "action");
    if (!rawAction) throw new RteamError("INVALID_INPUT", "action is required");
    const action = rawAction === "compact_self" ? "compact" : rawAction;
    if (!(ACTIONS as readonly string[]).includes(action)) {
      throw new RteamError("INVALID_INPUT", `Unknown rteam action "${rawAction}"`);
    }

    const caller = operations.loadEmployee(identity.workspaceRoot, identity.employee);
    requireActive(caller);

    if (action === "list") {
      const includeInactive = booleanParam(params, "includeInactive") === true;
      const entries = operations.listEmployees(identity.workspaceRoot);
      return {
        text: formatList(entries, includeInactive),
        details: { action, ok: true, caller: identity.employee, result: entries, includeInactive },
      };
    }

    if (action === "show") {
      const target = oneTargetOf(params, identity.employee);
      const details = operations.getEmployeeDetails(identity.workspaceRoot, target);
      return {
        text: JSON.stringify(formatShow(details), null, 2),
        details: { action, ok: true, caller: identity.employee, result: formatShow(details) },
      };
    }

    if (action === "history") {
      const target = oneTargetOf(params, identity.employee);
      const entries = operations.getEmployeeHistory(identity.workspaceRoot, target);
      return {
        text: formatHistory(entries),
        details: { action, ok: true, caller: identity.employee, target, result: entries },
      };
    }

    if (action === "status") {
      // Read-only, like list/show/history: no permission and no lock. `target`
      // is required so the caller always sees which employee the numbers
      // belong to; querying yourself is just `target: "<own name>"`.
      const target = oneTargetOf(params, "");
      if (!target) throw new RteamError("INVALID_INPUT", "target is required for status");
      const status = await operations.getEmployeeStatus(
        identity.workspaceRoot,
        target,
        runnerOptions(params, signal),
      );
      // Stable JSON: agents parse the numbers, so never reduce this to a
      // percentage string. `contextUsage` may legitimately be null/absent.
      return {
        text: JSON.stringify(status, null, 2),
        details: { action, ok: true, caller: identity.employee, target, result: status },
      };
    }

    if (action === "delegate") {
      assertPermission(caller, "delegate");
      const targets = targetsOf(params);
      if (targets.includes(identity.employee)) {
        throw new RteamError("INVALID_INPUT", "An employee cannot delegate to itself");
      }
      const task = stringParam(params, "task");
      if (!task || task.trim().length === 0) {
        throw new RteamError("INVALID_INPUT", "task is required for delegate");
      }
      const expectedOutput = stringParam(params, "expectedOutput");
      // Cycle/depth guard: the path is [..ancestors, this employee].
      const currentPath = delegationPath(identity.employee, signal);
      assertDelegationAllowed(currentPath, targets);
      // Paint a row per target before the first RPC event arrives, so a queued
      // employee is visible instead of looking stuck.
      progress?.begin(targets);
      // All targets start at once (no concurrency limit). Duplicate targets queue
      // on the employee FIFO lock, and a failure never cancels the others.
      const results: DelegateManyResult[] = await operations.delegateMany(
        identity.workspaceRoot,
        targets,
        {
          task,
          from: identity.employee,
          ...(expectedOutput === undefined ? {} : { expectedOutput }),
        },
        {
          ...runnerOptions(params, signal),
          delegationChain: currentPath,
          ...(progress === undefined
            ? {}
            : {
                onProgress: (snapshot: TargetProgress) => progress.update(snapshot),
              }),
        },
      );
      const failed = results.some((entry) => entry.error !== undefined);
      return {
        text: results.map(formatDelegateEntry).join("\n\n"),
        details: {
          action,
          ok: !failed,
          caller: identity.employee,
          chain: currentPath,
          result: results,
          ...(failed ? { errors: results.filter((entry) => entry.error !== undefined).map((entry) => ({ target: entry.target, error: entry.error, code: entry.code })) } : {}),
        },
      };
    }

    if (action === "consult") {
      assertPermission(caller, "consult");
      const targets = targetsOf(params);
      const question = stringParam(params, "question");
      if (!question || question.trim().length === 0) {
        throw new RteamError("INVALID_INPUT", "question is required for consult");
      }
      const concurrency = numberParam(params, "concurrency");
      if (concurrency !== undefined && (!Number.isSafeInteger(concurrency) || concurrency < 1)) {
        throw new RteamError("INVALID_INPUT", "concurrency must be a positive integer");
      }
      const generation = positiveIntegerParam(params, "generation");
      const results = await operations.consultMany(
        identity.workspaceRoot,
        targets,
        { question, from: identity.employee, ...(generation === undefined ? {} : { generation }) },
        {
          ...runnerOptions(params, signal),
          delegationChain: delegationPath(identity.employee, signal),
          ...(concurrency === undefined ? {} : { concurrency }),
        },
      );
      return {
        text: formatConsult(results),
        details: { action, ok: true, caller: identity.employee, result: results },
      };
    }

    if (action === "compact") {
      const target = oneTargetOf(params, "self");
      if (target === "self" || target === identity.employee) {
        const scheduled = await scheduleSelfCompact(caller, ctx);
        return scheduled;
      }
      assertPermission(caller, "compactOthers");
      const result = await operations.compactEmployee(
        identity.workspaceRoot,
        target,
        { ...runnerOptions(params, signal), delegationChain: delegationPath(identity.employee, signal) },
      );
      return {
        text: formatCompact(result),
        details: { action, ok: true, caller: identity.employee, target, result },
      };
    }

    if (action === "recruit") {
      assertPermission(caller, "manage");
      const target = oneTargetOf(params, "");
      if (!target) throw new RteamError("INVALID_INPUT", "target is required for recruit");
      const description = stringParam(params, "description");
      const agentsMd = stringParam(params, "agentsMd");
      const permissions = permissionsParam(params);
      const tools = toolsParam(params);
      const modelSpec = stringParam(params, "model");
      const model = modelSpec === undefined ? undefined : parseModelSpec(modelSpec);
      const thinkingSpec = stringParam(params, "thinking");
      const thinking = thinkingSpec === undefined ? undefined : parseThinkingLevel(thinkingSpec);
      if (booleanParam(params, "clearThinking") === true) {
        throw new RteamError("INVALID_INPUT", "clearThinking is not supported for recruit");
      }
      const result = await operations.recruitEmployeeLocked(
        {
          name: target,
          ...(description === undefined ? {} : { description }),
          ...(permissions === undefined ? {} : { permissions }),
          ...(tools === undefined ? {} : { tools }),
          ...(agentsMd === undefined ? {} : { agentsMd }),
          ...(model === undefined ? {} : { model }),
          ...(thinking === undefined ? {} : { thinking }),
        },
        {
          workspaceRoot: identity.workspaceRoot,
          ...managementLockOptions(params, signal),
        },
      );
      return {
        text: `Recruited ${target}.\nSession: ${result.sessionFile}`,
        details: {
          action,
          ok: true,
          caller: identity.employee,
          target,
          result: {
            sessionFile: result.sessionFile,
            warnings: result.warnings,
            resources: result.resources,
          },
        },
      };
    }

    if (action === "update") {
      assertPermission(caller, "manage");
      const target = oneTargetOf(params, identity.employee);
      const description = stringParam(params, "description");
      const agentsMd = stringParam(params, "agentsMd");
      const permissions = permissionsParam(params);
      const tools = toolsParam(params);
      const modelSpec = stringParam(params, "model");
      const model = modelSpec === undefined ? undefined : parseModelSpec(modelSpec);
      const thinkingSpec = stringParam(params, "thinking");
      const clearThinking = booleanParam(params, "clearThinking") === true;
      if (thinkingSpec !== undefined && clearThinking) {
        throw new RteamError("INVALID_INPUT", "Use either thinking or clearThinking, not both");
      }
      const thinking = thinkingSpec === undefined ? undefined : parseThinkingLevel(thinkingSpec);
      const settings = params.settings;
      if (settings !== undefined && (typeof settings !== "object" || settings === null || Array.isArray(settings))) {
        throw new RteamError("INVALID_INPUT", "settings must be an object");
      }
      const result = await operations.updateEmployeeLocked(identity.workspaceRoot, target, {
        ...(description === undefined ? {} : { description }),
        ...(permissions === undefined ? {} : { permissions }),
        ...(tools === undefined ? {} : { tools }),
        ...(agentsMd === undefined ? {} : { agentsMd }),
        ...(model === undefined ? {} : { model }),
        ...(thinking === undefined ? {} : { thinking }),
        ...(clearThinking ? { thinking: null } : {}),
        ...(settings === undefined ? {} : { settings: settings as Record<string, unknown> }),
      }, managementLockOptions(params, signal));
      return {
        text: [
          `Updated ${target}.`,
          `Changed: ${result.changed.length > 0 ? result.changed.join(", ") : "(no changes)"}`,
          ...result.cacheInvalidation.map((entry) => `Cache: ${entry}`),
          ...result.warnings.map((entry) => `Warning: ${entry.message}`),
        ].join("\n"),
        details: {
          action,
          ok: true,
          caller: identity.employee,
          target,
          result: {
            changed: result.changed,
            cacheInvalidation: result.cacheInvalidation,
            warnings: result.warnings,
          },
        },
      };
    }

    if (action === "rename") {
      assertPermission(caller, "manage");
      const target = oneTargetOf(params, identity.employee);
      const newName = stringParam(params, "name");
      if (newName === undefined || newName.trim().length === 0) {
        throw new RteamError("INVALID_INPUT", "rename requires name (the new employee name)");
      }
      if (target === identity.employee) {
        throw new RteamError("INVALID_INPUT", "An employee cannot rename itself", {
          hint: "Ask the operator (or another employee with manage) to rename you.",
        });
      }
      const result = await operations.renameEmployeeLocked(
        identity.workspaceRoot,
        target,
        newName.trim(),
        managementLockOptions(params, signal),
      );
      return {
        text: [
          `Renamed ${result.oldName} -> ${result.newName}.`,
          `Directory: ${result.employeeDir}`,
          `Generations: ${result.generations}`,
          ...result.warnings.map((entry) => `Warning: ${entry.message}`),
        ].join("\n"),
        details: {
          action,
          ok: true,
          caller: identity.employee,
          target,
          result: {
            oldName: result.oldName,
            newName: result.newName,
            employeeDir: result.employeeDir,
            changed: result.changed,
            warnings: result.warnings,
          },
        },
      };
    }

    if (action === "clone") {
      assertPermission(caller, "manage");
      const target = oneTargetOf(params, identity.employee);
      const newName = stringParam(params, "name");
      if (newName === undefined || newName.trim().length === 0) {
        throw new RteamError("INVALID_INPUT", "clone requires name (the new employee name)");
      }
      if (target === identity.employee) {
        // The caller holds its own employee lock, so cloning itself could only
        // fail with EMPLOYEE_BUSY; say so directly instead of leaking that.
        throw new RteamError("INVALID_INPUT", "An employee cannot clone itself", {
          hint: "Ask the operator (or another employee with manage) to clone you.",
        });
      }
      const description = stringParam(params, "description");
      const permissions = permissionsParam(params);
      const tools = toolsParam(params);
      const settings = params.settings;
      if (settings !== undefined && (typeof settings !== "object" || settings === null || Array.isArray(settings))) {
        throw new RteamError("INVALID_INPUT", "settings must be an object");
      }
      const agentsMd = stringParam(params, "agentsMd");
      const result = await operations.cloneEmployeeLocked(
        identity.workspaceRoot,
        target,
        {
          name: newName.trim(),
          ...(description === undefined ? {} : { description }),
          ...(permissions === undefined ? {} : { permissions }),
          ...(tools === undefined ? {} : { tools }),
          ...(agentsMd === undefined ? {} : { agentsMd }),
          ...(settings === undefined ? {} : { settings: settings as Record<string, unknown> }),
          ...(booleanParam(params, "withExtensions") === true ? { withExtensions: true } : {}),
        },
        managementLockOptions(params, signal),
      );
      return {
        text: [
          `Cloned ${result.source} -> ${result.name}.`,
          `Directory: ${result.employeeDir}`,
          `Session: ${result.sessionFile} (generation ${result.generation})`,
          `Copied: ${result.copied.join(", ")}`,
          ...(result.excluded.length === 0 ? [] : [`Not copied: ${result.excluded.join(", ")}`]),
          ...result.warnings.map((entry) => `Warning: ${entry.message}`),
        ].join("\n"),
        details: {
          action,
          ok: true,
          caller: identity.employee,
          target,
          result: {
            source: result.source,
            name: result.name,
            employeeDir: result.employeeDir,
            sessionFile: result.sessionFile,
            generation: result.generation,
            copied: result.copied,
            excluded: result.excluded,
            warnings: result.warnings,
          },
        },
      };
    }

    assertPermission(caller, "manage");
    const target = oneTargetOf(params, identity.employee);
    const purge = booleanParam(params, "purge") === true;
    const confirmPurge = booleanParam(params, "confirmPurge") === true;
    const result = await operations.fireEmployeeLocked(
      identity.workspaceRoot,
      target,
      { purge, confirmPurge },
      managementLockOptions(params, signal),
    );
    return {
      text: result.purged ? `Purged ${target}.` : `Fired ${target} (inactive, sessions preserved).`,
      details: { action, ok: true, caller: identity.employee, target, result },
    };
  }

  /**
   * `manage` permission of *this* employee, read from `employee.json` on every
   * tool call.
   *
   * The identity is baked into the generated wrapper (the model cannot choose
   * it), and the permission is deliberately read from disk instead of being
   * baked in as well: `rteam update --permission manage=false` must take effect
   * immediately, and any read/parse problem falls back to "no manage" so the
   * guard fails closed.
   */
  const callerMayManageCompany = (): boolean => {
    const permissions = operations.readEmployeePermissions(identity.workspaceRoot, identity.employee);
    return permissions.manage === true;
  };

  return (pi: RteamPiApi): void => {
    api = pi;

    // Phase 4: the employee's configured model/thinking is authoritative. This is
    // the single place that applies it (no --model/--thinking CLI flags anywhere).
    pi.on("session_start", async (_event: any, ctx: any) => {
      await applyConfiguredBehaviorFromDisk({
        identity,
        registry: ctx?.modelRegistry as RteamModelRegistry | undefined,
        currentModel: ctx?.model as RteamExtensionModel | undefined,
        api: pi,
        notify: (message, type) => {
          const ui = ctx?.ui;
          if (ui && typeof ui.notify === "function") ui.notify(message, type);
          else if (type === "warning" || type === "error") process.stderr.write(`${message}\n`);
        },
      });
    });

    pi.on("tool_call", async (event: any, ctx: any) => {
      return checkProtectedToolCall(event.toolName, event.input, {
        workspaceRoot: identity.workspaceRoot,
        companyDir: identity.companyDir,
        cwd: typeof ctx.cwd === "string" ? ctx.cwd : identity.workspaceRoot,
        allowCompanyWrite: callerMayManageCompany(),
      });
    });

    pi.on("turn_end", async (_event: any, ctx: any) => {
      triggerSelfCompaction(ctx as RteamToolContext);
    });

    pi.on("input", async (event: any) => {
      if (typeof event?.text === "string" && event.text.trim().length > 0) {
        lastInputText = event.text.trim().slice(0, 8_000);
      }
    });

    pi.on("agent_start", async () => {
      agentRunActive = true;
      agentEndSeen = false;
    });

    pi.on("agent_end", async () => {
      agentEndSeen = true;
    });

    pi.on("agent_settled", async (_event: any, ctx: any) => {
      triggerSelfCompaction(ctx as RteamToolContext);
      agentRunActive = false;
      agentEndSeen = false;
    });

    pi.on("session_compact", async (event: any, ctx: any) => {
      const selfCompact = compactInFlight;
      compactInFlight = false;
      if (ctx.mode !== "tui") return;
      if (!managedHandoff()) {
        if (selfCompact) {
          (ctx as RteamToolContext).ui.notify(
            "rteam: compaction completed; continuing in this session.",
            "info",
          );
        }
        return;
      }
      if (handoffWritten) return;
      handoffWritten = true;
      const compactionId =
        typeof event?.compactionEntry?.id === "string" ? event.compactionEntry.id : undefined;
      const reason =
        selfCompact
          ? "self"
          : typeof event?.reason === "string" && event.reason.length > 0
            ? event.reason
            : "auto";
      // Mid-run threshold/overflow compaction must continue the current task
      // after the wrapper restarts the TUI. A post-run compaction already has
      // its final response, so restart without submitting another prompt.
      const prePromptCompaction =
        !selfCompact &&
        !agentRunActive &&
        (event?.reason === "threshold" || event?.reason === "overflow") &&
        lastInputText !== undefined;
      const continueWith =
        selfCompact || (agentRunActive && !agentEndSeen)
          ? AUTO_CONTINUE_PROMPT
          : prePromptCompaction
            ? `${AUTO_CONTINUE_PROMPT}\n\nCurrent user request:\n${lastInputText}`
            : undefined;
      const toolContext = ctx as RteamToolContext;
      // An automatic compaction can be followed by more auto-compactions
      // before the shutdown request takes effect. Abort the current run so the
      // handoff compaction is the latest entry when the wrapper builds the
      // next generation.
      if (!selfCompact) {
        try {
          toolContext.abort?.();
        } catch {
          // The wrapper will still rebuild from the latest compaction.
        }
      }
      writeHandoffResult(toolContext, {
        ok: true,
        reason,
        ...(compactionId === undefined ? {} : { compactionId }),
        ...(continueWith === undefined ? {} : { continueWith }),
      });
    });

    pi.on("session_compact_failed", async (event: any, ctx: any) => {
      if (!compactInFlight) return;
      compactInFlight = false;
      const message =
        typeof event?.errorMessage === "string" && event.errorMessage.length > 0
          ? event.errorMessage
          : "compaction was aborted";
      if (event?.aborted === true || isAbortedCompactionMessage(message)) {
        (ctx as RteamToolContext).ui.notify("rteam: compaction was aborted; continuing.", "warning");
        return;
      }
      if (isNoopCompactionMessage(message)) {
        (ctx as RteamToolContext).ui.notify("rteam: nothing to compact in this session.", "info");
        return;
      }
      writeHandoffResult(ctx as RteamToolContext, { ok: false, error: message });
    });

    pi.on("session_shutdown", async () => {
      pendingSelfCompact = false;
      compactInFlight = false;
      agentRunActive = false;
      agentEndSeen = false;
      handoffWritten = false;
      lastInputText = undefined;
    });

    pi.registerTool({
      name: RTEAM_TOOL_NAME,
      label: "rteam",
      description:
        "Collaborate inside the rteam company. Actions: list, show, history, status, delegate, consult, compact, recruit, update, fire, rename, clone. Caller identity and permissions are enforced by rteam; the model cannot choose who it is.",
      promptSnippet:
        "Use rteam to list employees, read their live status, delegate work, consult teammates, compact sessions, or manage the company when allowed.",
      promptGuidelines: [
        "Use rteam action=list/show/history to inspect the company before delegating or consulting.",
        "Use rteam action=status with target (required, one employee) to read that employee's live context usage, tokens, model/thinking, busy state, generation and cost. It is read-only on rteam's side: it never starts a task on the target and never creates a generation.",
        "Use rteam action=delegate with target and task to hand work to another employee; the call returns when every target settled.",
        "Different employees can work in parallel: pass several targets to one delegate call, or write several independent delegate calls (for example Promise.all in codemode). Same-employee calls queue on the employee lock instead of running together.",
        "Delegation is limited to 3 levels and cannot loop back to an employee already in the current chain.",
        "Use rteam action=consult with target and question for a one-shot answer that does not write to the target session (up to 4 in parallel by default).",
        "Use rteam action=compact with target=\"self\" to request self-compaction; in RPC tasks it runs at the task boundary.",
        "Use rteam action=update with target and model/thinking to change an employee's configured model or thinking level (clearThinking removes the thinking override).",
        "Use rteam action=rename with target (current name) and name (new name) to hard-rename an idle employee; it never keeps an alias and refuses when the employee is busy.",
        "Use rteam action=clone with target (source) and name (new name) to copy an idle employee's configuration into a new employee; session history is never copied and an employee cannot clone itself.",
        "Never claim to be another employee: the caller identity comes from the rteam profile, not from tool arguments.",
      ],
      parameters: RTEAM_TOOL_SCHEMA,
      async execute(toolCallId, params, signal, _onUpdate, ctx) {
        const action = typeof params.action === "string" ? params.action : "unknown";
        // Display-only delegate progress. `ctx.mode` (not `ctx.hasUI`, which is
        // also true in RPC mode) decides: only the TUI gets a widget, so RPC /
        // json / print never emit `extension_ui_request`.
        const progress =
          ctx.mode === "tui" && typeof ctx.ui?.setWidget === "function"
            ? new DelegateProgressRegistry({
                mode: ctx.mode,
                ui: ctx.ui,
                toolCallId,
              })
            : undefined;
        try {
          const result = await executeAction(params, ctx, signal, progress);
          // Partial multi-target failures keep their successes in `text`, but the
          // call itself is still an error so the caller cannot miss it.
          const isError = result.details.ok === false ? true : undefined;
          return {
            content: [{ type: "text", text: result.text }],
            details: result.details,
            ...(isError === undefined ? {} : { isError }),
          };
        } catch (error) {
          const code = isRteamError(error) ? error.code : "TASK_FAILED";
          const message = asErrorMessage(error);
          return {
            content: [{ type: "text", text: `rteam ${action} failed [${code}]: ${message}` }],
            details: {
              action,
              ok: false,
              caller: identity.employee,
              error: message,
              code,
            },
            isError: true,
          };
        } finally {
          // Always clear, including abort, timeout and thrown errors.
          progress?.end();
        }
      },
    });
  };
}

export default createRteamAgentExtension;
