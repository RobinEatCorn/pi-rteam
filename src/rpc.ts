import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Writable } from "node:stream";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RteamError, asErrorMessage } from "./errors.js";

export interface RpcEventRecord {
  type: string;
  [key: string]: unknown;
}

export interface RpcResponseRecord {
  type: "response";
  id?: string;
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface RpcUiRequest {
  type: "extension_ui_request";
  id: string;
  method: string;
  [key: string]: unknown;
}

export type RpcRecord = RpcEventRecord | RpcResponseRecord | RpcUiRequest;

export interface RpcUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: number;
}

export interface RpcAssistantMessage {
  role: "assistant";
  content?: Array<{ type?: string; text?: string; [key: string]: unknown }>;
  stopReason?: string;
  errorMessage?: string;
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface RpcCompactionEvent {
  type: "compaction_end";
  reason?: string;
  result?: RpcCompactionResult;
  aborted?: boolean;
  willRetry?: boolean;
  errorMessage?: string;
  [key: string]: unknown;
}

export interface RpcCompactionResult {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
  usage?: Record<string, unknown>;
  details?: unknown;
  [key: string]: unknown;
}

export interface RpcRunResult {
  disposition: "started" | "queued" | "handled" | "unknown";
  text: string;
  stopReason: string | undefined;
  aborted: boolean;
  assistantMessages: RpcAssistantMessage[];
  usage: RpcUsage;
  events: RpcEventRecord[];
  compactions: RpcCompactionEvent[];
  elapsedMs: number;
}

export interface RpcState {
  model?: {
    provider?: string;
    id?: string;
    name?: string;
    contextWindow?: number;
    [key: string]: unknown;
  };
  thinkingLevel?: string;
  isStreaming?: boolean;
  isCompacting?: boolean;
  sessionFile?: string;
  sessionId?: string;
  autoCompactionEnabled?: boolean;
  messageCount?: number;
  pendingMessageCount?: number;
  [key: string]: unknown;
}

export interface RpcSessionStats {
  sessionFile?: string;
  sessionId?: string;
  userMessages?: number;
  assistantMessages?: number;
  toolCalls?: number;
  toolResults?: number;
  totalMessages?: number;
  tokens?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    total?: number;
  };
  cost?: number;
  /**
   * pi's context usage for the current projection.
   *
   * pi omits the field entirely when the active model has no usable
   * `contextWindow` (plugin-registered providers may leave it out), and returns
   * `tokens: null, percent: null` after a compaction that has no post-compaction
   * assistant usage yet. Both are "unknown", not zero, so they are preserved here
   * exactly as pi reported them.
   */
  contextUsage?: RpcContextUsage;
  [key: string]: unknown;
}

export interface RpcContextUsage {
  tokens?: number | null;
  contextWindow?: number;
  /** `null` means pi could not estimate the current context (see above). */
  percent?: number | null;
}

function waitForDrain(stream: Writable): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const onDrain = () => {
      cleanup();
      resolvePromise();
    };
    const onError = (error: Error) => {
      cleanup();
      rejectPromise(error);
    };
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

export interface RpcProcessOptions {
  workspaceRoot: string;
  companyDir: string;
  employeeName: string;
  employeeDir: string;
  sessionFile: string;
  tools: readonly string[];
  cwd?: string;
  /** Command plus optional leading args. Defaults to RTEAM_PI_BIN or "pi". */
  piCommand?: readonly string[];
  env?: NodeJS.ProcessEnv;
  /**
   * Whether the rteam-agent extension may apply the employee model/thinking.
   * `false` injects `RTEAM_APPLY_BEHAVIOR=0` so read-only runs (status) never
   * write `model_change` / `thinking_level_change` into the session.
   * Defaults to true.
   */
  applyBehavior?: boolean;
  /**
   * Trust flag(s) for pi (`["-a"]`, `["-na"]`, or `[]`). Provided by
   * `resolveRpcTrust` / `resolveReadOnlyTrust` in `project-trust.ts`.
   * Defaults to `["-na"]` (isolated) when omitted.
   */
  trustFlags?: readonly string[];
  /**
   * Trusted project mode: skip the static `--tools` allowlist and forward these
   * deny entries as `--exclude-tools` instead, so project extensions that register
   * tools at runtime stay usable.
   */
  trustedTools?: { excludeTools: readonly string[] };
  /**
   * Ancestor employees that led to this run (`RTEAM_DELEGATION_CHAIN`).
   *
   * Always written explicitly, including as an empty string: the variable must
   * never be inherited from the parent process, or a `status`/`chat`/`consult`
   * launch could silently carry an unrelated chain.
   */
  delegationChain?: readonly string[];
  commandTimeoutMs?: number;
  onStderr?: (chunk: string) => void;
  onEvent?: (event: RpcEventRecord) => void;
  onUiRequest?: (request: RpcUiRequest) => void;
}

export interface EventWaitOptions {
  afterSeq?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface EventWaiter<T = RpcEventRecord> {
  promise: Promise<T>;
  cancel(): void;
}

const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
const UI_METHODS = new Set([...DIALOG_METHODS, "notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractAssistantText(message: RpcAssistantMessage): string {
  if (!Array.isArray(message.content)) return "";
  return message.content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n")
    .trim();
}

function addUsage(target: RpcUsage, message: RpcAssistantMessage): void {
  const usage = message.usage;
  if (!isRecord(usage)) return;
  for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const) {
    const value = usage[key];
    if (typeof value === "number" && Number.isFinite(value)) target[key] += value;
  }
  const cost = usage.cost;
  if (typeof cost === "number") target.cost += cost;
  else if (isRecord(cost) && typeof cost.total === "number") target.cost += cost.total;
}

function emptyUsage(): RpcUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 };
}

function responseData<T>(data: unknown): T {
  return data as T;
}

export class RpcProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly employeeName: string;
  readonly employeeDir: string;
  readonly sessionFile: string;
  private readonly workspaceRoot: string;
  private readonly companyDir: string;
  private readonly commandTimeoutMs: number;
  private readonly onStderr: ((chunk: string) => void) | undefined;
  private readonly onEvent: ((event: RpcEventRecord) => void) | undefined;
  private readonly onUiRequest: ((request: RpcUiRequest) => void) | undefined;
  private readonly pending = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(error: unknown): void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly eventHistory: RpcEventRecord[] = [];
  private readonly eventListeners = new Set<(event: RpcEventRecord) => void>();
  private readonly exitListeners = new Set<(info: RpcExitInfo) => void>();
  private readonly uiRequestsSeen: RpcUiRequest[] = [];
  private readonly uiWarningsSeen: string[] = [];
  /**
   * Failures of the `onEvent` callback. Kept separate from `uiWarnings` on
   * purpose: progress reporting is display-only, so a broken progress callback
   * must not change (or annotate) any delegate result. Exposed for tests only.
   */
  private readonly eventCallbackErrorsSeen: string[] = [];
  private writeTail: Promise<void> = Promise.resolve();
  private readonly exitPromise: Promise<RpcExitInfo>;
  private resolveExit!: (info: RpcExitInfo) => void;
  private eventSeq = 0;
  private requestSeq = 0;
  private buffer = "";
  private closing = false;
  private exited = false;
  private exitInfo: RpcExitInfo | undefined;
  private spawnError: Error | undefined;
  private stderrText = "";

  constructor(options: RpcProcessOptions) {
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.companyDir = resolve(options.companyDir);
    this.employeeName = options.employeeName;
    this.employeeDir = resolve(options.employeeDir);
    this.sessionFile = resolve(options.sessionFile);
    this.commandTimeoutMs = options.commandTimeoutMs ?? 30_000;
    this.onStderr = options.onStderr;
    this.onEvent = options.onEvent;
    this.onUiRequest = options.onUiRequest;

    const piCommand = options.piCommand ??
      (process.env.RTEAM_PI_BIN ? [process.env.RTEAM_PI_BIN] : ["pi"]);
    if (piCommand.length === 0) {
      throw new RteamError("RPC_SPAWN_FAILED", "pi command is empty");
    }
    const [command, ...prefixArgs] = piCommand;
    if (!command) throw new RteamError("RPC_SPAWN_FAILED", "pi command is empty");

    const trustFlags = [...(options.trustFlags ?? ["-na"])];
    const args = [
      ...prefixArgs,
      "--mode",
      "rpc",
      ...trustFlags,
      "--agent-dir",
      this.employeeDir,
      "--session",
      this.sessionFile,
    ];
    if (options.trustedTools === undefined) {
      args.push("--tools", options.tools.join(","));
    } else if (options.trustedTools.excludeTools.length > 0) {
      // Trusted project mode: no static allowlist (it would hide project tools),
      // deny-only via pi's glob-capable --exclude-tools.
      args.push("--exclude-tools", options.trustedTools.excludeTools.join(","));
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...options.env,
      PI_CODING_AGENT_DIR: this.employeeDir,
      RTEAM_EMPLOYEE: this.employeeName,
      RTEAM_COMPANY_DIR: this.companyDir,
      RTEAM_WORKSPACE: this.workspaceRoot,
      RTEAM_HANDOFF_PATH: join(this.employeeDir, "sessions", "handoff.json"),
      // Always explicit: never inherit a stale value from the parent process.
      RTEAM_APPLY_BEHAVIOR: options.applyBehavior === false ? "0" : "1",
      RTEAM_DELEGATION_CHAIN: (options.delegationChain ?? []).join(","),
    };

    try {
      this.child = spawn(command, args, {
        cwd: resolve(options.cwd ?? options.workspaceRoot),
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      throw new RteamError("RPC_SPAWN_FAILED", `Cannot start pi RPC process: ${asErrorMessage(error)}`, {
        cause: error,
      });
    }

    this.exitPromise = new Promise<RpcExitInfo>((resolvePromise) => {
      this.resolveExit = resolvePromise;
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => this.handleStderr(chunk));
    this.child.stdin.on("error", (error) => {
      this.uiWarningsSeen.push(`RPC stdin error: ${asErrorMessage(error)}`);
    });
    this.child.stdout.on("error", (error) => {
      this.uiWarningsSeen.push(`RPC stdout error: ${asErrorMessage(error)}`);
    });
    this.child.stderr.on("error", (error) => {
      this.uiWarningsSeen.push(`RPC stderr error: ${asErrorMessage(error)}`);
    });
    this.child.on("error", (error) => this.handleChildError(error));
    this.child.on("exit", (code, signal) => this.handleExit(code, signal));
    this.child.on("close", (code, signal) => this.handleExit(code, signal));
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get closed(): boolean {
    return this.exited || this.closing;
  }

  get stderr(): string {
    return this.stderrText;
  }

  get uiRequests(): readonly RpcUiRequest[] {
    return this.uiRequestsSeen;
  }

  get uiWarnings(): readonly string[] {
    return this.uiWarningsSeen;
  }

  /** `onEvent` callback failures, isolated from the run result (diagnostics only). */
  get eventCallbackErrors(): readonly string[] {
    return this.eventCallbackErrorsSeen;
  }

  get events(): readonly RpcEventRecord[] {
    return this.eventHistory;
  }

  get exit(): Promise<RpcExitInfo> {
    return this.exitPromise;
  }

  async send<T = unknown>(
    command: Record<string, unknown> & { type: string },
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.exited || this.closing) {
      throw new RteamError("RPC_EXITED", `Cannot send ${command.type}: pi RPC process is closed`, {
        hint: this.stderrTail(),
      });
    }
    const id = typeof command.id === "string" ? command.id : `rteam-${++this.requestSeq}`;
    const timeoutMs = options.timeoutMs ?? this.commandTimeoutMs;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(
          new RteamError("RPC_TIMEOUT", `Timeout waiting for RPC command "${command.type}"`, {
            hint: this.stderrTail(),
          }),
        );
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: resolvePromise as (value: unknown) => void,
        reject: rejectPromise,
        timer,
      });
    });
    // The pending promise can reject while enqueueWrite is still awaiting
    // backpressure (for example on spawn failure). Keep that rejection handled;
    // the caller still receives it through the returned promise.
    void promise.catch(() => undefined);

    try {
      await this.enqueueWrite({ ...command, id });
    } catch (error) {
      const entry = this.pending.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(id);
      }
      throw error;
    }
    return promise;
  }

  async getState(options: { timeoutMs?: number } = {}): Promise<RpcState> {
    const data = await this.send({ type: "get_state" }, options);
    return responseData<RpcState>(data);
  }

  async getMessages(): Promise<unknown[]> {
    const data = await this.send({ type: "get_messages" });
    if (!isRecord(data) || !Array.isArray(data.messages)) return [];
    return data.messages;
  }

  async getSessionStats(options: { timeoutMs?: number } = {}): Promise<RpcSessionStats> {
    const data = await this.send({ type: "get_session_stats" }, options);
    return responseData<RpcSessionStats>(data);
  }

  async setAutoCompaction(enabled: boolean): Promise<void> {
    await this.send({ type: "set_auto_compaction", enabled });
  }

  async compact(options: { customInstructions?: string; timeoutMs?: number } = {}): Promise<RpcCompactionResult> {
    const data = await this.send(
      {
        type: "compact",
        ...(options.customInstructions === undefined
          ? {}
          : { customInstructions: options.customInstructions }),
      },
      { timeoutMs: options.timeoutMs ?? 600_000 },
    );
    return responseData<RpcCompactionResult>(data);
  }

  async abort(): Promise<void> {
    await this.send({ type: "abort" }, { timeoutMs: 10_000 });
  }

  async prompt(message: string, timeoutMs = 30_000): Promise<{ disposition: string }> {
    const data = await this.send({ type: "prompt", message }, { timeoutMs });
    const disposition = isRecord(data) && typeof data.disposition === "string" ? data.disposition : "unknown";
    return { disposition };
  }

  /**
   * Wait for the run that follows a prompt to settle. Subscribe before sending
   * the prompt so a fast completion cannot be missed.
   */
  async promptAndSettle(
    message: string,
    options: { timeoutMs?: number; signal?: AbortSignal; acceptanceTimeoutMs?: number } = {},
  ): Promise<RpcRunResult> {
    if (options.signal?.aborted) {
      throw new RteamError("TASK_ABORTED", "RPC prompt was aborted before it started");
    }
    const started = Date.now();
    const startSeq = this.eventSeq;
    const waiter = this.waitForEvent((event) => event.type === "agent_settled", {
      afterSeq: startSeq,
      timeoutMs: options.timeoutMs ?? 600_000,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });

    let accepted: { disposition: string };
    try {
      accepted = await this.prompt(message, options.acceptanceTimeoutMs ?? 30_000);
    } catch (error) {
      waiter.cancel();
      void waiter.promise.catch(() => undefined);
      throw error;
    }
    if (accepted.disposition === "handled") {
      waiter.cancel();
      void waiter.promise.catch(() => undefined);
      return this.resultSince("handled", startSeq, Date.now() - started, undefined);
    }

    try {
      const settled = await waiter.promise;
      return this.resultSince(
        accepted.disposition === "started" || accepted.disposition === "queued"
          ? accepted.disposition
          : "unknown",
        startSeq,
        Date.now() - started,
        settled,
      );
    } catch (error) {
      // A timeout/abort must not leave a model run alive behind the caller.
      await this.abort().catch(() => undefined);
      throw error;
    }
  }

  waitForEvent(
    predicate: (event: RpcEventRecord) => boolean,
    options: EventWaitOptions = {},
  ): EventWaiter {
    const afterSeq = options.afterSeq ?? this.eventSeq;
    const existing = this.eventHistory.slice(afterSeq).find(predicate);
    if (existing) {
      return {
        promise: Promise.resolve(existing),
        cancel: () => undefined,
      };
    }

    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    let resolvePromise!: (event: RpcEventRecord) => void;
    let rejectPromise!: (error: unknown) => void;
    const cleanup = () => {
      settled = true;
      if (timer) clearTimeout(timer);
      this.eventListeners.delete(onEvent);
      this.exitListeners.delete(onExit);
      if (onAbort && options.signal) options.signal.removeEventListener("abort", onAbort);
    };
    const finish = (event: RpcEventRecord) => {
      if (settled) return;
      cleanup();
      resolvePromise(event);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      cleanup();
      rejectPromise(error);
    };
    const onEvent = (event: RpcEventRecord) => {
      if (predicate(event)) finish(event);
    };
    const onExit = (info: RpcExitInfo) => {
      fail(
        new RteamError(
          "RPC_EXITED",
          `pi RPC process exited before ${options.timeoutMs === undefined ? "the expected event" : "settling"} (${formatExit(info)})`,
          { hint: this.stderrTail() },
        ),
      );
    };
    const promise = new Promise<RpcEventRecord>((resolvePromiseFn, rejectPromiseFn) => {
      resolvePromise = resolvePromiseFn;
      rejectPromise = rejectPromiseFn;
    });
    this.eventListeners.add(onEvent);
    this.exitListeners.add(onExit);

    if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        fail(
          new RteamError("RPC_TIMEOUT", `Timeout waiting for pi RPC event (${options.timeoutMs}ms)`, {
            hint: this.stderrTail(),
          }),
        );
      }, options.timeoutMs);
      timer.unref();
    }
    if (options.signal) {
      if (options.signal.aborted) {
        fail(new RteamError("TASK_ABORTED", "RPC event wait was aborted"));
      } else {
        onAbort = () => fail(new RteamError("TASK_ABORTED", "RPC event wait was aborted"));
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    return { promise, cancel: () => fail(new RteamError("TASK_ABORTED", "RPC event wait cancelled")) };
  }

  async close(graceMs = 2_000): Promise<void> {
    if (this.exitInfo) return;
    this.closing = true;
    try {
      if (!this.child.stdin.destroyed) this.child.stdin.end();
    } catch {
      // ignore
    }
    const exited = await Promise.race([
      this.exitPromise.then(() => true),
      delay(graceMs).then(() => false),
    ]);
    if (!exited && !this.exited) {
      this.child.kill("SIGTERM");
      const terminated = await Promise.race([
        this.exitPromise.then(() => true),
        delay(1_000).then(() => false),
      ]);
      if (!terminated && !this.exited) this.child.kill("SIGKILL");
    }
    await this.exitPromise.catch(() => undefined);
  }

  private enqueueWrite(record: Record<string, unknown>): Promise<void> {
    const line = `${JSON.stringify(record)}\n`;
    this.writeTail = this.writeTail.then(async () => {
      if (this.spawnError) {
        throw new RteamError("RPC_SPAWN_FAILED", `pi RPC process error: ${this.spawnError.message}`, {
          cause: this.spawnError,
        });
      }
      if (this.child.stdin.destroyed || !this.child.stdin.writable) {
        throw new RteamError("RPC_EXITED", "pi RPC stdin is closed");
      }
      const ok = this.child.stdin.write(line, "utf8");
      if (!ok) {
        await Promise.race([
          waitForDrain(this.child.stdin),
          this.exitPromise.then(() => {
            throw new RteamError("RPC_EXITED", "pi RPC process exited while writing a command");
          }),
        ]);
      }
    });
    return this.writeTail;
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      let record: unknown;
      try {
        record = JSON.parse(line) as unknown;
      } catch (error) {
        this.uiWarningsSeen.push(`Malformed RPC stdout record: ${asErrorMessage(error)}`);
        continue;
      }
      if (!isRecord(record) || typeof record.type !== "string") {
        this.uiWarningsSeen.push("Malformed RPC stdout record: missing type");
        continue;
      }
      this.handleRecord(record as RpcRecord);
    }
  }

  private handleRecord(record: RpcRecord): void {
    if (record.type === "response") {
      const id = typeof record.id === "string" ? record.id : undefined;
      if (!id) {
        this.uiWarningsSeen.push(`RPC response without id for ${record.command}`);
        return;
      }
      const entry = this.pending.get(id);
      if (!entry) {
        this.uiWarningsSeen.push(`Unmatched RPC response: ${record.command}`);
        return;
      }
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (record.success) entry.resolve(record.data);
      else {
        entry.reject(
          new RteamError("RPC_COMMAND_FAILED", `pi RPC command "${record.command}" failed: ${record.error ?? "unknown error"}`),
        );
      }
      return;
    }

    if (record.type === "extension_ui_request") {
      this.handleUiRequest(record as RpcUiRequest);
      return;
    }

    const event = record as RpcEventRecord;
    this.eventSeq += 1;
    this.eventHistory.push(event);
    try {
      this.onEvent?.(event);
    } catch (error) {
      // Isolate the callback: a throwing `onEvent` (progress, telemetry) must
      // never interrupt stdout processing or the prompt/abort state machine.
      this.eventCallbackErrorsSeen.push(asErrorMessage(error));
    }
    for (const listener of this.eventListeners) listener(event);
  }

  private handleUiRequest(request: RpcUiRequest): void {
    if (typeof request.id !== "string" || typeof request.method !== "string") return;
    this.uiRequestsSeen.push(request);
    // `notify` is fire-and-forget; surface it as a warning so headless callers
    // (delegate/consult/compact/status) are not blind to extension warnings.
    if (request.method === "notify" && typeof request.message === "string" && request.message.trim().length > 0) {
      this.uiWarningsSeen.push(request.message);
    }
    try {
      this.onUiRequest?.(request);
    } catch (error) {
      this.uiWarningsSeen.push(`Extension UI callback failed: ${asErrorMessage(error)}`);
    }
    if (DIALOG_METHODS.has(request.method)) {
      this.uiWarningsSeen.push(
        `Auto-cancelled extension dialog "${request.method}"${typeof request.title === "string" ? ` (${request.title})` : ""}`,
      );
      void this.enqueueWrite({
        type: "extension_ui_response",
        id: request.id,
        cancelled: true,
      }).catch((error) => {
        this.uiWarningsSeen.push(`Could not cancel extension dialog: ${asErrorMessage(error)}`);
      });
      return;
    }
    if (!UI_METHODS.has(request.method)) {
      this.uiWarningsSeen.push(`Ignored unknown extension UI method "${request.method}"`);
    }
  }

  private handleStderr(chunk: string): void {
    this.stderrText += chunk;
    if (this.stderrText.length > 64_000) this.stderrText = this.stderrText.slice(-64_000);
    this.onStderr?.(chunk);
  }

  private handleChildError(error: Error): void {
    this.spawnError = error;
    this.stderrText += `\npi RPC spawn error: ${error.message}\n`;
    this.failPending(new RteamError("RPC_SPAWN_FAILED", `pi RPC process error: ${error.message}`, { cause: error }));
    // A failed spawn may emit "close" but not "exit" on every platform.
    this.handleExit(null, null);
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    const info: RpcExitInfo = { code, signal, stderr: this.stderrText };
    this.exitInfo = info;
    const error = new RteamError(
      "RPC_EXITED",
      `pi RPC process exited (${formatExit(info)})`,
      { hint: this.stderrTail() },
    );
    this.failPending(error);
    for (const listener of this.exitListeners) listener(info);
    this.exitListeners.clear();
    this.resolveExit(info);
  }

  private failPending(error: unknown): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  private stderrTail(): string {
    const tail = this.stderrText.trim();
    return tail.length === 0 ? "" : tail.slice(-2_000);
  }

  /**
   * Build a run result from already-seen events. The supervisor uses this to
   * keep partial usage after intentionally aborting a run at a compaction
   * safe point.
   */
  resultSince(
    disposition: RpcRunResult["disposition"],
    startSeq: number,
    elapsedMs: number,
    settled: RpcEventRecord | undefined,
  ): RpcRunResult {
    const events = this.eventHistory.slice(startSeq);
    const assistantMessages = events
      .filter((event) => event.type === "message_end")
      .map((event) => (isRecord(event.message) ? (event.message as RpcAssistantMessage) : undefined))
      .filter((message): message is RpcAssistantMessage => message?.role === "assistant");
    const usage = emptyUsage();
    for (const message of assistantMessages) addUsage(usage, message);
    const last = assistantMessages[assistantMessages.length - 1];
    const text = last ? extractAssistantText(last) : "";
    const compactions = events
      .filter((event): event is RpcCompactionEvent => event.type === "compaction_end")
      .filter((event) => event.result !== undefined || event.errorMessage !== undefined);
    return {
      disposition,
      text,
      stopReason: last?.stopReason,
      aborted: settled?.aborted === true || last?.stopReason === "aborted",
      assistantMessages,
      usage,
      events,
      compactions,
      elapsedMs,
    };
  }
}

export interface RpcExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

export function formatExit(info: RpcExitInfo): string {
  if (info.signal) return `signal ${info.signal}`;
  return `code ${info.code ?? "unknown"}`;
}
