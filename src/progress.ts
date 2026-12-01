import type { RpcEventRecord } from "./rpc.js";

/**
 * Display-only progress for `rteam delegate`.
 *
 * Nothing in this module is persisted, sent to a model, or returned in a tool
 * result: it turns the delegated child's RPC events into a one-line-per-target
 * summary that only the parent TUI widget/footer ever sees.
 */

/** Where one delegated employee currently is. */
export type DelegatePhase =
  | "queued"
  | "starting"
  | "thinking"
  | "assistant"
  | "tool"
  | "tool_result"
  | "compacting"
  | "restarting"
  | "settling"
  | "done"
  | "failed"
  | "aborted";

/** A tool call that is currently running in the delegated child. */
export interface ActiveToolProgress {
  id?: string;
  name: string;
  /** Whitelisted, sanitized argument hint (never the raw args JSON). */
  summary?: string;
  /** Local clock when the tool started; drives `(00:42)` in the widget. */
  startedAt?: number;
}

/** The most recent finished tool call. */
export interface FinishedToolProgress {
  name: string;
  ok: boolean;
  durationMs?: number;
}

/**
 * How much of the child's context window is in use.
 *
 * `tokens`/`contextWindow`/`percent` mirror pi's own
 * `get_session_stats().contextUsage` when it is available. When pi cannot report
 * it (plugin provider without `contextWindow`, or no assistant usage yet) the
 * fields are simply absent — rteam never invents a window (no 128000 fallback).
 */
export interface ContextProgress {
  /** Best known context tokens; `undefined` means "unknown". */
  tokens?: number;
  /** The model's context window, only when pi actually knows one. */
  contextWindow?: number;
  /** 0..100, computed from tokens/window (or pi's own value). */
  percent?: number;
  /**
   * True when `tokens` came from the latest assistant `message_end` usage
   * instead of pi's session projection: the same quantity pi uses, but without
   * the trailing-message estimate, so it is an approximation.
   */
  estimated?: boolean;
}

/**
 * Immutable snapshot of one target's progress. Runtime emits snapshots; the
 * extension registry only formats them, so no mutable state is shared between
 * targets (and none is shared with the parent session).
 */
export interface TargetProgress {
  target: string;
  /**
   * Unique key for this delegation within one tool call. Two delegations to the
   * same employee (`["bob", "bob"]`) get different slots so both rows survive.
   */
  slot?: string;
  phase: DelegatePhase;
  generation: number;
  /**
   * Latest assistant text: sanitized, flattened to one line, **not**
   * character-truncated (only the 16K buffer guard applies). Reasoning is never
   * included.
   */
  text: string;
  /** Clock when this delegation started (drives the elapsed column). */
  startedAt: number;
  /** Clock when it reached a terminal phase; freezes the elapsed column. */
  endedAt?: number;
  /** Assistant messages started so far (the `step` counter). */
  steps: number;
  /** `tool_execution_start` events so far (the `tools` counter). */
  tools: number;
  /** Context window usage of the delegated employee (see `ContextProgress`). */
  context?: ContextProgress;
  activeTool?: ActiveToolProgress;
  lastTool?: FinishedToolProgress;
  /** Failure code, e.g. `RPC_TIMEOUT`. */
  code?: string;
  /** How long the target waited for its employee lock (queued phase). */
  waitMs?: number;
  updatedAt: number;
  /** Bumped on every visible change (diagnostics and tests). */
  revision: number;
}

/**
 * Longest summary/tool line we hand to the TUI. Text rows are deliberately
 * exempt: the latest assistant text is never cut by us (see
 * `describeTextLine`), only word-wrapped by pi.
 */
export const PROGRESS_LINE_LIMIT = 120;
/**
 * Assistant text budget per target when several targets share the panel
 * (kept as a tail: the newest words are the interesting ones).
 */
export const PROGRESS_TEXT_LIMIT = 100;
/**
 * pi renders at most 10 `setWidget` array entries (`MAX_WIDGET_LINES`) and
 * drops the rest, so the widget never exceeds this.
 */
export const PROGRESS_WIDGET_MAX_LINES = 10;
/** Up to this many targets get a three-row detail block; more get one row each. */
export const PROGRESS_DETAIL_TARGETS = 3;
/** Default budget for the `latest:` excerpt (60–100 range). */
export const PROGRESS_LATEST_LIMIT = 80;
/** The excerpt is never squeezed below this, so "what is it doing" always shows. */
export const PROGRESS_LATEST_MIN = 24;
/** Upper bound used when a compact row has spare room. */
const PROGRESS_LATEST_MAX = 100;
/**
 * Memory guard for the assistant buffer. Display never truncates below this,
 * and the counter documents the only bound we apply to the full text.
 */
const ASSISTANT_BUFFER_LIMIT = 16_384;
/** Targets rendered per widget; the rest become "+N more". */
export const MAX_PROGRESS_TARGETS = 5;
/** Coalescing window for token-level updates. */
export const DEFAULT_PROGRESS_THROTTLE_MS = 150;
/** Repaint cadence for elapsed/tool/idle counters when the child is silent. */
export const DEFAULT_PROGRESS_TICK_MS = 1000;
export const PROGRESS_WIDGET_KEY_PREFIX = "rteam-delegate-progress";
export const PROGRESS_STATUS_KEY_PREFIX = "rteam-delegate";

const ANSI_PATTERN = /\u001b\[[0-9;?<=>!]*[ -/]*[@-~]/g;
const CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029]/g;

/**
 * Best-effort secret redaction. It cannot cover every provider's token format,
 * which is why the widget never shows raw tool args, tool results or thinking.
 */
const REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-***"],
  [/\bgh[pousr]_[A-Za-z0-9]{10,}/g, "gh*_***"],
  [/\bgithub_pat_[A-Za-z0-9_]{10,}/g, "github_pat_***"],
  [/\bAKIA[0-9A-Z]{12,}/g, "AKIA***"],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}/g, "xox***"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, "Bearer ***"],
  [/((?:password|passwd|secret|token|api[_-]?key|authorization)\s*[=:]\s*)\S+/gi, "$1***"],
];

/** Strip ANSI/control characters, redact secrets and collapse to one line. */
function sanitizeCore(input: string): string {
  if (typeof input !== "string" || input.length === 0) return "";
  let text = input.replace(ANSI_PATTERN, " ").replace(CONTROL_PATTERN, " ");
  for (const [pattern, replacement] of REDACTIONS) text = text.replace(pattern, replacement);
  return text.replace(/\s+/g, " ").trim();
}

/** Sanitize + flatten without any character budget (full-text display). */
export function flattenProgressText(input: string): string {
  return sanitizeCore(input);
}

/** Collapse arbitrary model/tool text into a single safe display line. */
export function sanitizeProgressText(input: string, limit = PROGRESS_LINE_LIMIT): string {
  return truncateHead(sanitizeCore(input), limit);
}

/** Keep the tail of a long line: the newest text is the interesting part. */
export function tailProgressText(input: string, limit = PROGRESS_LINE_LIMIT): string {
  const chars = Array.from(sanitizeCore(input));
  if (chars.length <= limit) return chars.join("");
  return `…${chars.slice(chars.length - limit + 1).join("")}`;
}

function truncateHead(text: string, limit: number): string {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  return `${chars.slice(0, limit - 1).join("")}…`;
}

/**
 * Whitelisted argument hint for a running tool call. `bash` deliberately shows
 * nothing: a command line is the most likely place to leak a secret, and the
 * widget only needs to say *what kind* of work is happening.
 */
export function summarizeToolCall(toolName: string, args: unknown): string | undefined {
  const name = toolName.toLowerCase();
  if (name === "bash" || name === "shell") return undefined;
  const record = isRecord(args) ? args : undefined;
  if (record === undefined) return undefined;
  if (name === "rteam") {
    const action = stringField(record, "action");
    const target = stringField(record, "target");
    if (action !== undefined && target !== undefined) return sanitizeProgressText(`${action} ${target}`, 60);
    if (action !== undefined) return sanitizeProgressText(action, 60);
    return undefined;
  }
  const path = stringField(record, "path") ?? stringField(record, "file_path") ?? stringField(record, "filePath");
  if (path !== undefined) return sanitizePath(path);
  const pattern = stringField(record, "pattern") ?? stringField(record, "glob");
  if (pattern !== undefined) return sanitizeProgressText(pattern, 60);
  return undefined;
}

/** Keep at most the last two path segments so home directories never leak. */
function sanitizePath(path: string): string {
  const segments = path.split(/[\\/]+/).filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  const tail = segments.slice(-2).join("/");
  return sanitizeProgressText(tail.length > 0 ? tail : path, 60);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A finite, non-negative integer or `undefined`. */
function saneCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

function sanePercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(100, value);
}

/**
 * Context tokens of one assistant message, mirroring pi's
 * `calculateContextTokens(usage)`.
 */
function usageTokenCount(usage: unknown): number | undefined {
  if (!isRecord(usage)) return undefined;
  const total = numberOf(usage.totalTokens);
  if (total !== undefined && total > 0) return Math.round(total);
  const parts = [numberOf(usage.input), numberOf(usage.output), numberOf(usage.cacheRead), numberOf(usage.cacheWrite)];
  const sum = parts.reduce<number>((acc, part) => acc + (part ?? 0), 0);
  return sum > 0 ? Math.round(sum) : undefined;
}

/** Newline-joined text blocks of an assistant message (authoritative content). */
function assistantTextOf(message: Record<string, unknown>): string {
  const content = message.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .filter((text) => text.length > 0)
    .join("\n")
    .trim();
}

export interface ProgressReducerOptions {
  now?: () => number;
  generation?: number;
  /** Unique key for this delegation inside one tool call (see `TargetProgress`). */
  slot?: string;
}

/**
 * Slot for the n-th delegation of `target` in one `delegate` call. The runtime
 * and the UI registry both derive it from the input index, so duplicate targets
 * (`["bob", "bob"]`) can never collapse into a single row.
 */
export function delegationSlot(index: number, target: string): string {
  return `${index}:${target}`;
}

/**
 * Per-target state machine. One instance per delegated employee, so parallel
 * targets can never share mutable state.
 *
 * `message_update` is delta-only on the RPC wire, so text is accumulated per
 * `contentIndex`; `text_end` and `message_end` replace it with authoritative
 * content (a delta is never treated as a whole message).
 */
export class DelegateProgressReducer {
  private readonly targetName: string;
  private readonly slotKey: string | undefined;
  private readonly clock: () => number;
  private blocks = new Map<number, string>();
  private phase: DelegatePhase = "queued";
  private generation: number;
  private activeTool: ActiveToolProgress | undefined;
  private lastTool: FinishedToolProgress | undefined;
  private code: string | undefined;
  private context: ContextProgress | undefined;
  private waitMs: number | undefined;
  private updatedAt: number;
  private revision = 0;
  private startedAt: number;
  private endedAt: number | undefined;
  private steps = 0;
  private tools = 0;

  constructor(target: string, options: ProgressReducerOptions = {}) {
    this.targetName = target;
    this.slotKey = options.slot;
    this.clock = options.now ?? Date.now;
    this.generation = options.generation ?? 1;
    this.updatedAt = this.clock();
    this.startedAt = this.updatedAt;
  }

  /** Force a phase (and optional metadata) without an RPC event. */
  setPhase(
    phase: DelegatePhase,
    extra: { code?: string; waitMs?: number; generation?: number } = {},
  ): void {
    this.phase = phase;
    if (extra.generation !== undefined) this.generation = extra.generation;
    if (extra.waitMs !== undefined) this.waitMs = extra.waitMs;
    if (extra.code !== undefined) this.code = extra.code;
    // A terminal state ends any tool that was still running: a timeout or abort
    // mid-tool must not keep presenting `tool: bash` as the current activity.
    if (isTerminalPhase(phase)) {
      this.activeTool = undefined;
      // Freeze the elapsed column at the moment the outcome landed.
      this.endedAt = this.endedAt ?? this.clock();
    }
    this.touch();
  }

  /**
   * Merge one context observation.
   *
   * `tokens: null` means "unknown again" (pi says so after a compaction, and the
   * next assistant turn refills it), while `undefined` means "leave it alone".
   * A known `contextWindow` is never dropped by a later partial update and is
   * never fabricated: a plugin provider without one simply stays window-less.
   */
  setContext(update: {
    tokens?: number | null;
    contextWindow?: number;
    percent?: number | null;
    estimated?: boolean;
  }): void {
    const current = this.context ?? {};
    const tokens =
      update.tokens === undefined
        ? current.tokens
        : update.tokens === null
          ? undefined
          : saneCount(update.tokens);
    const contextWindow =
      update.contextWindow === undefined
        ? current.contextWindow
        : (saneCount(update.contextWindow) ?? current.contextWindow);
    // The percentage is always derived (or taken from the caller in this very
    // update), never inherited: a stale percentage would misreport new tokens.
    let percent =
      update.percent === undefined || update.percent === null ? undefined : sanePercent(update.percent);
    if (percent === undefined && tokens !== undefined && contextWindow !== undefined) {
      percent = sanePercent((tokens / contextWindow) * 100);
    }
    // "Unknown tokens" also means "unknown percentage and unknown provenance".
    const estimated = tokens === undefined ? undefined : (update.estimated ?? current.estimated);
    const next: ContextProgress = {
      ...(tokens === undefined ? {} : { tokens }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(percent === undefined ? {} : { percent }),
      ...(estimated === undefined ? {} : { estimated }),
    };
    const unchanged =
      current.tokens === next.tokens &&
      current.contextWindow === next.contextWindow &&
      current.percent === next.percent &&
      current.estimated === next.estimated;
    this.context = next.tokens === undefined && next.contextWindow === undefined ? undefined : next;
    if (!unchanged) this.touch();
  }

  /** Drop buffered text and tool state (used when a new generation starts). */
  reset(extra: { generation?: number } = {}): void {
    this.blocks.clear();
    this.activeTool = undefined;
    this.lastTool = undefined;
    // A generation restart follows a compaction, so the previous context size is
    // meaningless; the window is a model property and stays.
    this.setContext({ tokens: null, estimated: false });
    if (extra.generation !== undefined) this.generation = extra.generation;
    this.touch();
  }

  /** Feed one child RPC event. Unrelated events are ignored. */
  reduce(event: RpcEventRecord): void {
    switch (event.type) {
      case "agent_start":
        this.setPhase("thinking");
        return;
      case "message_start": {
        // Only an assistant message owns the text buffer. pi also emits
        // `message_start` for user / toolResult / custom messages; clearing on
        // those would wipe the assistant text we are currently showing.
        const message = event.message;
        const role = isRecord(message) && typeof message.role === "string" ? message.role : undefined;
        if (role !== "assistant") return;
        // One assistant message = one step. Counters are cumulative across
        // generations and never reset by `reset()`, so a restarted target keeps
        // showing its real amount of work.
        this.steps += 1;
        this.blocks.clear();
        this.touch();
        return;
      }
      case "message_update":
        this.applyMessageUpdate(event);
        return;
      case "message_end":
        this.applyMessageEnd(event);
        return;
      case "tool_execution_start":
        this.applyToolStart(event);
        return;
      case "tool_execution_end":
        this.applyToolEnd(event);
        return;
      case "compaction_start":
      case "compaction_end":
        this.setPhase("compacting");
        return;
      case "agent_settled":
        this.setPhase("settling");
        return;
      default:
        return;
    }
  }

  snapshot(): TargetProgress {
    return {
      target: this.targetName,
      ...(this.slotKey === undefined ? {} : { slot: this.slotKey }),
      phase: this.phase,
      generation: this.generation,
      // Full latest assistant text: the widget decides how much room it gets.
      text: flattenProgressText(this.mergedText()),
      startedAt: this.startedAt,
      steps: this.steps,
      tools: this.tools,
      ...(this.endedAt === undefined ? {} : { endedAt: this.endedAt }),
      ...(this.context === undefined ? {} : { context: { ...this.context } }),
      ...(this.activeTool === undefined ? {} : { activeTool: { ...this.activeTool } }),
      ...(this.lastTool === undefined ? {} : { lastTool: { ...this.lastTool } }),
      ...(this.code === undefined ? {} : { code: this.code }),
      ...(this.waitMs === undefined ? {} : { waitMs: this.waitMs }),
      updatedAt: this.updatedAt,
      revision: this.revision,
    };
  }

  private applyMessageUpdate(event: RpcEventRecord): void {
    const inner = event.assistantMessageEvent;
    if (!isRecord(inner)) return;
    const kind = typeof inner.type === "string" ? inner.type : "";
    const contentIndex = numberOf(inner.contentIndex) ?? 0;
    if (kind === "text_delta") {
      const delta = stringField(inner, "delta");
      if (delta !== undefined) {
        this.appendText(contentIndex, delta);
        this.setPhase("assistant");
      }
      return;
    }
    if (kind === "text_end") {
      const content = typeof inner.content === "string" ? inner.content : undefined;
      if (content !== undefined) {
        this.replaceBlock(contentIndex, content);
        this.setPhase(content.trim().length > 0 ? "assistant" : "thinking");
      }
      return;
    }
    if (kind.startsWith("thinking") || kind.startsWith("toolcall") || kind === "text_start") {
      // Reasoning text is never buffered or shown, only the phase is.
      this.setPhase("thinking");
    }
  }

  private applyMessageEnd(event: RpcEventRecord): void {
    const message = event.message;
    if (!isRecord(message) || message.role !== "assistant") return;
    // Fallback for context size: pi's own projection may be unavailable (plugin
    // provider, or a failed `get_session_stats`), but every assistant message
    // carries usage. `calculateContextTokens` in pi is
    // `totalTokens || input + output + cacheRead + cacheWrite`, which is exactly
    // what we mirror here — minus pi's trailing-message estimate, hence
    // `estimated: true` (the next successful poll upgrades it).
    const usageTokens = usageTokenCount(message.usage);
    if (usageTokens !== undefined) this.setContext({ tokens: usageTokens, estimated: true });
    const text = assistantTextOf(message);
    this.blocks.clear();
    if (text.length > 0) {
      this.blocks.set(0, text);
      this.setPhase("assistant");
      return;
    }
    // A tool-call-only assistant message: keep the current phase, drop the text.
    this.touch();
  }

  private applyToolStart(event: RpcEventRecord): void {
    // Tool names come from the child; sanitize before they can reach the TUI.
    const name = sanitizeProgressText(stringField(event, "toolName") ?? this.activeTool?.name ?? "tool", 40);
    const id = stringField(event, "toolCallId");
    const summary = summarizeToolCall(name, event.args);
    this.tools += 1;
    this.activeTool = {
      name,
      startedAt: this.clock(),
      ...(id === undefined ? {} : { id }),
      ...(summary === undefined ? {} : { summary }),
    };
    this.setPhase("tool");
  }

  private applyToolEnd(event: RpcEventRecord): void {
    const name = sanitizeProgressText(stringField(event, "toolName") ?? this.activeTool?.name ?? "tool", 40);
    const durationMs = numberOf(event.durationMs);
    this.activeTool = undefined;
    this.lastTool = {
      name,
      ok: event.isError !== true,
      ...(durationMs === undefined ? {} : { durationMs }),
    };
    this.setPhase("tool_result");
  }

  private appendText(contentIndex: number, delta: string): void {
    const current = this.blocks.get(contentIndex) ?? "";
    const next = `${current}${delta}`;
    this.blocks.set(contentIndex, next.length > ASSISTANT_BUFFER_LIMIT ? next.slice(-ASSISTANT_BUFFER_LIMIT) : next);
  }

  private replaceBlock(contentIndex: number, text: string): void {
    this.blocks.set(
      contentIndex,
      text.length > ASSISTANT_BUFFER_LIMIT ? text.slice(-ASSISTANT_BUFFER_LIMIT) : text,
    );
  }

  private mergedText(): string {
    if (this.blocks.size === 0) return "";
    const indexes = [...this.blocks.keys()].sort((a, b) => a - b);
    return indexes.map((index) => this.blocks.get(index) ?? "").filter((text) => text.length > 0).join(" ");
  }

  private touch(): void {
    this.revision += 1;
    this.updatedAt = this.clock();
  }
}

export interface ProgressReporterOptions extends ProgressReducerOptions {
  onProgress?: (progress: TargetProgress) => void;
}

/**
 * Thin adapter between `delegateEmployee` and the UI layer.
 *
 * Every emission is isolated: a progress callback (or a formatting bug) must
 * never change the delegate's result, so failures are swallowed here. The
 * callback also receives snapshots only, never the reducer itself.
 */
export interface ProgressReporter {
  readonly reducer: DelegateProgressReducer;
  reduce(event: RpcEventRecord): void;
  setPhase(phase: DelegatePhase, extra?: { code?: string; waitMs?: number; generation?: number }): void;
  reset(extra?: { generation?: number }): void;
  /** Merge one context observation (see `DelegateProgressReducer.setContext`). */
  setContext(update: {
    tokens?: number | null;
    contextWindow?: number;
    percent?: number | null;
    estimated?: boolean;
  }): void;
}

export function createProgressReporter(
  target: string,
  options: ProgressReporterOptions = {},
): ProgressReporter {
  const reducer = new DelegateProgressReducer(target, options);
  const emit = (): void => {
    if (options.onProgress === undefined) return;
    try {
      options.onProgress(reducer.snapshot());
    } catch {
      // Display-only: never let progress failure surface anywhere.
    }
  };
  return {
    reducer,
    reduce(event) {
      reducer.reduce(event);
      emit();
    },
    setPhase(phase, extra) {
      reducer.setPhase(phase, extra);
      emit();
    },
    reset(extra) {
      reducer.reset(extra);
      emit();
    },
    setContext(update) {
      reducer.setContext(update);
      emit();
    },
  };
}

/** Phases that end a delegation; nothing after them is "current activity". */
function isTerminalPhase(phase: DelegatePhase): boolean {
  return phase === "done" || phase === "failed" || phase === "aborted";
}

/** Human word for a phase (`current activity`, not the internal name). */
const PHASE_LABELS: Readonly<Record<DelegatePhase, string>> = Object.freeze({
  queued: "queued",
  starting: "starting",
  thinking: "thinking",
  assistant: "running",
  tool: "running",
  tool_result: "running",
  compacting: "compacting",
  restarting: "restarting",
  settling: "settling",
  done: "done",
  failed: "failed",
  aborted: "aborted",
});

export function progressPhaseLabel(phase: DelegatePhase): string {
  return PHASE_LABELS[phase] ?? phase;
}

/** `00:42` / `02:14` / `1:02:14`: the same clock for every duration we show. */
export function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "00:00";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** How long a target has been running (frozen at the terminal phase). */
export function progressElapsedMs(progress: TargetProgress, now: number): number {
  const end = progress.endedAt ?? now;
  const startedAt = Number.isFinite(progress.startedAt) ? progress.startedAt : progress.updatedAt;
  return Math.max(0, end - startedAt);
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 1000)}s`;
}

/**
 * The single line that describes one target, in display priority order:
 *
 * 1. a terminal state (`done`/`failed`/`aborted`),
 * 2. a tool that is running right now,
 * 3. the most recent finished tool,
 * 4. the latest assistant text,
 * 5. a plain phase label (`queued`, `compacting`, `thinking`, ...).
 *
 * Terminal first: a timeout or abort that lands while a tool is still running
 * must report the outcome, not the tool.
 *
 * Every field that reaches this line is sanitized here as well as at the source:
 * employee names, tool names and failure codes all come from outside rteam.
 */
export function describeTargetProgress(progress: TargetProgress): string {
  if (progress.phase === "done") return "done";
  if (progress.phase === "failed") {
    const code = progress.code === undefined ? undefined : sanitizeProgressText(progress.code, 40);
    return code === undefined || code.length === 0 ? "failed" : `failed [${code}]`;
  }
  if (progress.phase === "aborted") return "aborted";
  if (progress.activeTool !== undefined) {
    const name = sanitizeProgressText(progress.activeTool.name, 40);
    const summary = progress.activeTool.summary === undefined ? "" : ` ${sanitizeProgressText(progress.activeTool.summary, 60)}`;
    return `tool: ${name}${summary}`;
  }
  if (progress.lastTool !== undefined) {
    const status = progress.lastTool.ok ? "ok" : "error";
    const took = progress.lastTool.durationMs === undefined ? "" : ` (${formatDuration(progress.lastTool.durationMs)})`;
    return `tool: ${sanitizeProgressText(progress.lastTool.name, 40)} ${status}${took}`;
  }
  if (progress.text.length > 0) return `"${tailProgressText(progress.text, PROGRESS_TEXT_LIMIT)}"`;
  switch (progress.phase) {
    case "queued":
      return progress.waitMs === undefined ? "queued" : `queued ${formatDuration(progress.waitMs)}`;
    case "starting":
      return "starting";
    case "thinking":
      return "thinking";
    case "assistant":
      return "responding";
    case "compacting":
      return "compacting";
    case "restarting":
      return `restarting (generation ${progress.generation})`;
    case "settling":
      return "settling";
    default:
      return progress.phase;
  }
}

/** `999` / `12.3k` / `200k` / `1.2m`: compact token counts for a narrow row. */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return "?";
  if (tokens < 1000) return String(Math.round(tokens));
  if (tokens < 1_000_000) return `${scale(tokens / 1000)}k`;
  return `${scale(tokens / 1_000_000)}m`;
}

function scale(value: number): string {
  // One decimal below 100 (12.3k), whole numbers above (200k).
  return value < 100 ? String(Math.round(value * 10) / 10) : String(Math.round(value));
}

/** `6.2%` below 10%, whole percent above (`42%`, `100%`). */
export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent) || percent < 0) return "?";
  const clamped = Math.min(100, percent);
  return clamped < 10 ? `${Math.round(clamped * 10) / 10}%` : `${Math.round(clamped)}%`;
}

/**
 * `ctx 12.3k/200k 6.2%` / `ctx 12.3k` / `ctx ?/200k` / `ctx ?`.
 *
 * Never invents a window: a plugin provider without `contextWindow` shows tokens
 * only (or `?`), and `~` marks a value estimated from assistant usage rather
 * than reported by pi.
 */
export function describeContext(context: ContextProgress | undefined): string {
  const tokens = context?.tokens;
  const window = context?.contextWindow;
  if (tokens === undefined && window === undefined) return "ctx ?";
  const tokenLabel = tokens === undefined ? "?" : `${context?.estimated === true ? "~" : ""}${formatTokens(tokens)}`;
  if (window === undefined) return `ctx ${tokenLabel}`;
  // Derive the percentage when the source only gave tokens + window.
  const percent = context?.percent ?? (tokens === undefined || window <= 0 ? undefined : (tokens / window) * 100);
  const percentLabel = percent === undefined ? "" : ` ${formatPercent(percent)}`;
  return `ctx ${tokenLabel}/${formatTokens(window)}${percentLabel}`;
}

/** What kind of content a `latest:` excerpt shows. */
export type LatestExcerptKind = "text" | "tool" | "phase";

export interface LatestExcerpt {
  kind: LatestExcerptKind;
  /** Sanitized, single-line, already truncated to the requested budget. */
  text: string;
}

/**
 * The short "what is it doing right now" excerpt every layout must show.
 *
 * Priority: the latest assistant text (tail: the newest words), then the tool
 * action/result summary (never a command line, args, stderr or result body),
 * then a plain phase word. `undefined` only for a target that has not started
 * yet (`queued`/`starting`) or already settled without any text.
 */
export function describeLatestExcerpt(
  progress: TargetProgress,
  limit = PROGRESS_LATEST_LIMIT,
): LatestExcerpt | undefined {
  if (progress.phase === "tool" && progress.activeTool !== undefined) {
    const name = sanitizeProgressText(progress.activeTool.name, 40);
    const summary =
      progress.activeTool.summary === undefined ? "" : ` ${sanitizeProgressText(progress.activeTool.summary, 60)}`;
    return { kind: "tool", text: truncateHead(`> ${name}${summary}`, limit) };
  }
  if (progress.phase === "tool_result" && progress.lastTool !== undefined) {
    const status = progress.lastTool.ok ? "ok" : "error";
    return { kind: "tool", text: truncateHead(`· ${sanitizeProgressText(progress.lastTool.name, 40)} ${status}`, limit) };
  }
  if (progress.text.length > 0) return { kind: "text", text: tailProgressText(progress.text, limit) };
  switch (progress.phase) {
    case "thinking":
      return { kind: "phase", text: "thinking" };
    case "compacting":
      return { kind: "phase", text: "compacting" };
    case "restarting":
      return { kind: "phase", text: `restarting (generation ${progress.generation})` };
    case "settling":
      return { kind: "phase", text: "settling" };
    case "queued":
      return { kind: "phase", text: "waiting for the employee lock" };
    case "starting":
      return { kind: "phase", text: "launching pi" };
    default:
      // done / failed / aborted without text: the summary row already says it.
      return undefined;
  }
}

/** Display form of an excerpt: text is quoted, tool/phase are shown as-is. */
export function formatLatestExcerpt(excerpt: LatestExcerpt): string {
  return excerpt.kind === "text" ? `"${excerpt.text}"` : excerpt.text;
}

/**
 * The `latest:` row used by the detail layouts (1–3 targets).
 *
 * Here the running tool already has its own row (with its duration), so the
 * excerpt shows the newest assistant text; when there is no text yet it falls
 * back to that same tool row (merged, nothing repeated) or a phase word. The
 * point is that every target always has a `latest:` line saying what it is
 * doing.
 */
export function describeLatestLine(
  progress: TargetProgress,
  limit = PROGRESS_LATEST_LIMIT,
  now = progress.updatedAt,
): { text: string; tool: boolean } | undefined {
  if (progress.text.length > 0) {
    return { text: `latest: "${tailProgressText(progress.text, limit)}"`, tool: false };
  }
  const activity = describeToolActivity(progress, now);
  if (activity !== undefined) return { text: `latest: ${activity}`, tool: true };
  const excerpt = describeLatestExcerpt(progress, limit);
  if (excerpt === undefined) return undefined;
  return { text: `latest: ${formatLatestExcerpt(excerpt)}`, tool: false };
}

/**
 * Rich one-line summary for the widget, without the target name:
 *
 *   `running · gen 1 · 00:42 · step 7 · tools 5 · idle 00:03`
 *
 * `elapsed` covers the whole delegation, `step`/`tools` are the per-target
 * counters of the reducer (assistant messages and `tool_execution_start`), and
 * `idle` is the time since the last event — all three come from the injected
 * clock so the 1s ticker can advance them without any child event.
 */
export function describeTargetSummary(progress: TargetProgress, now: number): string {
  const parts: string[] = [];
  if (progress.phase === "failed" && progress.code !== undefined) {
    const code = sanitizeProgressText(progress.code, 40);
    parts.push(code.length === 0 ? "failed" : `failed [${code}]`);
  } else {
    parts.push(progressPhaseLabel(progress.phase));
  }
  parts.push(`gen ${progress.generation}`);
  parts.push(formatClock(progressElapsedMs(progress, now)));
  parts.push(describeContext(progress.context));
  if (progress.steps > 0 || progress.tools > 0) {
    parts.push(`step ${progress.steps}`);
    parts.push(`tools ${progress.tools}`);
  }
  // "idle" only makes sense once the target is actually working: a queued row
  // would just repeat its own waiting time.
  if (!isTerminalPhase(progress.phase) && progress.phase !== "queued" && progress.phase !== "starting") {
    const idle = now - progress.updatedAt;
    if (Number.isFinite(idle) && idle >= 1000) parts.push(`idle ${formatClock(idle)}`);
  }
  return parts.join(" · ");
}

/**
 * The "what is happening right now" row:
 *
 *   `> read src/parser.ts (00:42)`   running tool + its own duration
 *   `· bash ok (00:12)`              last finished tool
 *
 * The tool name and the whitelisted argument hint are sanitized here too; raw
 * args, stderr, tool results and reasoning never reach this line.
 */
export function describeToolActivity(progress: TargetProgress, now: number): string | undefined {
  if (isTerminalPhase(progress.phase)) return undefined;
  if (progress.activeTool !== undefined) {
    const name = sanitizeProgressText(progress.activeTool.name, 40);
    const summary =
      progress.activeTool.summary === undefined ? "" : ` ${sanitizeProgressText(progress.activeTool.summary, 60)}`;
    const startedAt = progress.activeTool.startedAt;
    const took = typeof startedAt === "number" && Number.isFinite(startedAt) ? ` (${formatClock(now - startedAt)})` : "";
    return `> ${name}${summary}${took}`;
  }
  if (progress.lastTool !== undefined) {
    const status = progress.lastTool.ok ? "ok" : "error";
    const took =
      progress.lastTool.durationMs === undefined ? "" : ` (${formatClock(progress.lastTool.durationMs)})`;
    return `· ${sanitizeProgressText(progress.lastTool.name, 40)} ${status}${took}`;
  }
  return undefined;
}

/**
 * The latest assistant text as a quoted row.
 *
 * `full` (single-target panel) is **not** character-truncated: the user asked
 * for the complete last message, and pi word-wraps the row for us. Only the
 * multi-target panel uses the `PROGRESS_TEXT_LIMIT` tail so five targets still
 * fit in the ten-line widget budget.
 */
export function describeTextLine(progress: TargetProgress, full: boolean): string | undefined {
  const text = full
    ? flattenProgressText(progress.text)
    : tailProgressText(progress.text, PROGRESS_TEXT_LIMIT);
  if (text.length === 0) return undefined;
  return `"${text}"`;
}

function padTargetName(name: string, width: number): string {
  const chars = Array.from(name);
  const clipped = chars.length > width ? `${chars.slice(0, Math.max(0, width - 1)).join("")}…` : name;
  return clipped.padEnd(width, " ");
}

/**
 * Sanitized, duplicate-aware labels. A target name arrives straight from a tool
 * argument, so it is flattened to one line here before it can reach a terminal.
 */
function targetLabels(targets: readonly TargetProgress[]): string[] {
  const occurrences = new Map<string, number>();
  return targets.map((progress) => {
    const base = sanitizeProgressText(progress.target, 40);
    const key = base.length === 0 ? "?" : base;
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    return occurrence === 1 ? key : `${key} #${occurrence}`;
  });
}

export interface WidgetFormatOptions {
  /** Targets rendered individually; the rest become `+N more`. */
  maxTargets?: number;
  /** Hard cap on array entries (never above `PROGRESS_WIDGET_MAX_LINES`). */
  maxLines?: number;
  /** Injected clock, so the ticker's elapsed columns are testable. */
  now?: number;
  nameWidth?: number;
}

/**
 * Rows for one target in the detailed (1–3 targets) layout.
 *
 *   `<name> · running · gen 1 · 02:14 · ctx 12.3k/200k 6.2% · step 7 · tools 6`
 *   `> read src/parser.ts (00:42)`
 *   `latest: "…re-entrancy guard in parseExpression…"`
 *
 * A single target additionally gets the **complete** assistant text row (`full`),
 * in which case the short excerpt would only repeat it and is skipped.
 */
function detailRows(progress: TargetProgress, label: string, now: number, full: boolean): string[] {
  const rows = [truncateHead(`  ${label} · ${describeTargetSummary(progress, now)}`, PROGRESS_LINE_LIMIT)];
  if (full) {
    const tool = describeToolActivity(progress, now);
    if (tool !== undefined) rows.push(truncateHead(`  ${tool}`, PROGRESS_LINE_LIMIT));
    const text = describeTextLine(progress, true);
    // Text rows are never truncated: pi word-wraps them.
    if (text !== undefined) rows.push(`  ${text}`);
    return rows;
  }
  // 2–3 targets share the budget: exactly one excerpt row per target, always
  // present. When the tool *is* the latest content the row carries its duration,
  // so nothing is repeated.
  const latest = describeLatestLine(progress, PROGRESS_LATEST_LIMIT, now);
  if (latest === undefined) return rows;
  if (!latest.tool) {
    const tool = describeToolActivity(progress, now);
    if (tool !== undefined) rows.push(truncateHead(`  ${tool}`, PROGRESS_LINE_LIMIT));
  }
  rows.push(truncateHead(`  ${latest.text}`, PROGRESS_LINE_LIMIT));
  return rows;
}

/**
 * One row for one target in the compact (4+ targets) layout.
 *
 *   `bob   running · 02:14 · s7 t6 · ctx 12.3k/200k 6.2% · > read src/parser.ts (00:42)`
 *   `carol editing · 00:03 · s2 t1 · ctx 4.3k/200k 2.2% · "…editing the tokenizer now"`
 *
 * Context and a "what is it doing" item are **required**; only the metrics
 * (`gen`, `s/t`, `idle`) are optional, and they are dropped first when the row
 * gets tight. The excerpt keeps whatever width is left, never below
 * `PROGRESS_LATEST_MIN`.
 */
function compactRow(progress: TargetProgress, label: string, now: number, nameWidth: number): string {
  const head = `  ${padTargetName(label, nameWidth)} ${progressPhaseLabel(progress.phase)}`;
  const elapsed = formatClock(progressElapsedMs(progress, now));
  const context = describeContext(progress.context);
  const metricsBefore: string[] = [];
  if (progress.generation > 1) metricsBefore.push(`gen ${progress.generation}`);
  const metricsAfter: string[] = [];
  if (progress.steps > 0 || progress.tools > 0) metricsAfter.push(`s${progress.steps} t${progress.tools}`);
  if (!isTerminalPhase(progress.phase) && progress.phase !== "queued" && progress.phase !== "starting") {
    const idle = now - progress.updatedAt;
    if (Number.isFinite(idle) && idle >= 10_000) metricsAfter.push(`idle ${formatClock(idle)}`);
  }
  const separator = " · ";
  const assemble = (withMetrics: boolean): string =>
    [
      head,
      ...(withMetrics ? metricsBefore : []),
      elapsed,
      ...(withMetrics ? metricsAfter : []),
      context,
    ].join(separator);

  // A running/last tool keeps its duration here; otherwise the excerpt is the
  // latest assistant text (or a phase word). Never both: the row is one line.
  const activity = describeToolActivity(progress, now);
  const excerpt = describeLatestExcerpt(progress, PROGRESS_LATEST_MAX);
  const useActivity = activity !== undefined && (excerpt === undefined || excerpt.kind === "tool");
  if (!useActivity && excerpt === undefined) return truncateHead(assemble(true), PROGRESS_LINE_LIMIT);
  const quoted = !useActivity && excerpt?.kind === "text";
  const overhead = separator.length + (quoted ? 2 : 0) + PROGRESS_LATEST_MIN;

  let base = assemble(true);
  if (Array.from(base).length + overhead > PROGRESS_LINE_LIMIT) base = assemble(false);
  if (Array.from(base).length + overhead > PROGRESS_LINE_LIMIT) {
    base = [head, elapsed, context].join(separator);
  }
  const room = PROGRESS_LINE_LIMIT - Array.from(base).length - separator.length - (quoted ? 2 : 0);
  if (useActivity && activity !== undefined) {
    return truncateHead(`${base}${separator}${truncateHead(activity, Math.max(PROGRESS_LATEST_MIN, room))}`, PROGRESS_LINE_LIMIT);
  }
  const budget = Math.max(PROGRESS_LATEST_MIN, Math.min(PROGRESS_LATEST_MAX, room));
  const trimmed = describeLatestExcerpt(progress, budget) ?? excerpt;
  if (trimmed === undefined) return truncateHead(base, PROGRESS_LINE_LIMIT);
  return truncateHead(`${base}${separator}${formatLatestExcerpt(trimmed)}`, PROGRESS_LINE_LIMIT);
}

/** Whole-call wall clock: from the earliest target start to now (or its end). */
function headerElapsed(targets: readonly TargetProgress[], now: number): number {
  if (targets.length === 0) return 0;
  const starts = targets.map((progress) =>
    Number.isFinite(progress.startedAt) ? progress.startedAt : progress.updatedAt,
  );
  return Math.max(0, now - Math.min(...starts));
}

function clampRows(rows: string[], maxLines: number): string[] {
  if (rows.length <= maxLines) return rows;
  const last = rows[rows.length - 1] ?? "";
  const tail = last.startsWith("  +") ? last : undefined;
  const body = tail === undefined ? rows.slice(1) : rows.slice(1, -1);
  const budget = Math.max(0, maxLines - 1 - (tail === undefined ? 0 : 1));
  const trimmed = [rows[0] ?? "", ...body.slice(0, budget)];
  if (tail !== undefined) trimmed.push(tail);
  return trimmed;
}

/**
 * Build the multi-line widget.
 *
 * Layout is chosen from the number of targets so every row is genuinely useful
 * and the array never exceeds pi's ten-entry cap:
 *
 * - 1 target: summary + tool + the **complete** latest assistant text;
 * - 2–3 targets: a three-row block each (summary / tool / text tail);
 * - 4–5 targets: one compact row each;
 * - more than five: the rest collapse into `+N more`.
 */
export function formatProgressWidget(
  targets: readonly TargetProgress[],
  options: WidgetFormatOptions = {},
): string[] {
  const now = options.now ?? Date.now();
  const maxTargets = options.maxTargets ?? MAX_PROGRESS_TARGETS;
  const maxLines = Math.max(2, Math.min(options.maxLines ?? PROGRESS_WIDGET_MAX_LINES, PROGRESS_WIDGET_MAX_LINES));
  const total = targets.length;
  const shown = targets.slice(0, Math.max(1, maxTargets));
  const labels = targetLabels(shown);
  const nameWidth =
    options.nameWidth ?? Math.min(14, Math.max(4, ...labels.map((label) => Array.from(label).length)));
  const header = `rteam delegate · ${total} target${total === 1 ? "" : "s"} · ${formatClock(headerElapsed(targets, now))}`;
  const rows: string[] = [header];
  if (total <= PROGRESS_DETAIL_TARGETS) {
    // A lone target is the only case where the full text fits comfortably.
    const full = total === 1;
    shown.forEach((progress, index) => {
      rows.push(...detailRows(progress, labels[index] ?? "?", now, full));
    });
  } else {
    shown.forEach((progress, index) => {
      rows.push(compactRow(progress, labels[index] ?? "?", now, nameWidth));
    });
  }
  if (total > maxTargets) rows.push(`  +${total - maxTargets} more`);
  return clampRows(rows, maxLines);
}

/**
 * Footer: `rteam: 2 delegates · 02:14 · bob running, carol queued`.
 *
 * Per-target detail stays in the widget; the footer is a one-line overview that
 * still names who is doing what (up to three, then `+N more`).
 */
export function formatProgressStatus(targets: readonly TargetProgress[], now = Date.now()): string {
  const total = targets.length;
  if (total === 0) return "rteam: delegate starting…";
  const names = targets.slice(0, 3).map((progress) => {
    const name = sanitizeProgressText(progress.target, 20);
    const phase =
      progress.phase === "failed" && progress.code !== undefined
        ? `failed [${sanitizeProgressText(progress.code, 20)}]`
        : progressPhaseLabel(progress.phase);
    return `${name} ${phase}`;
  });
  if (total > 3) names.push(`+${total - 3} more`);
  const line = `rteam: ${total} delegate${total === 1 ? "" : "s"} · ${formatClock(headerElapsed(targets, now))} · ${names.join(", ")}`;
  return truncateHead(line, PROGRESS_LINE_LIMIT);
}

/** Minimal UI surface the registry needs; both methods are optional in pi. */
export interface DelegateProgressUi {
  setWidget?(
    key: string,
    content: string[] | undefined,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void;
  setStatus?(key: string, text: string | undefined): void;
}

export interface DelegateProgressRegistryOptions {
  /** pi's `ctx.mode`. Only `"tui"` renders anything. */
  mode: string;
  ui?: DelegateProgressUi;
  toolCallId: string;
  now?: () => number;
  throttleMs?: number;
  maxTargets?: number;
  /**
   * Repaint cadence for elapsed/tool/idle counters. `0` disables the ticker
   * (tests that only exercise throttling use that).
   */
  tickMs?: number;
  /** Timer injection, so tests can drive coalescing deterministically. */
  schedule?: (run: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  /** Separate injection for the ticker (defaults to `schedule`/`cancel`). */
  scheduleTick?: (run: () => void, ms: number) => unknown;
  cancelTick?: (handle: unknown) => void;
}

function defaultSchedule(run: () => void, ms: number): unknown {
  const timer = setTimeout(run, ms);
  // Never keep the event loop alive just for a progress repaint.
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/**
 * Per-`toolCallId` renderer.
 *
 * Keys include the tool call id, so two concurrent `rteam` calls (codemode, or
 * two targets in one message) never clear each other's panel. Rendering is
 * coalesced to `throttleMs`, except when a target changes phase, which flushes
 * immediately. Any UI exception silently disables progress for this call.
 */
export class DelegateProgressRegistry {
  readonly widgetKey: string;
  readonly statusKey: string;
  private readonly ui: DelegateProgressUi | undefined;
  private readonly clock: () => number;
  private readonly throttleMs: number;
  private readonly maxTargets: number;
  private readonly schedule: (run: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private readonly states = new Map<string, TargetProgress>();
  private readonly renderedPhases = new Map<string, DelegatePhase>();
  private readonly tickMs: number;
  private readonly scheduleTick: (run: () => void, ms: number) => unknown;
  private readonly cancelTick: (handle: unknown) => void;
  private tickHandle: unknown = undefined;
  private lines: string[] = [];
  private statusText = "";
  private timer: unknown = undefined;
  /** True once a widget exists, so `end()` never clears a panel we never painted. */
  private painted = false;
  /** `mode === "tui"` and a usable `setWidget`: the only case where UI is touched. */
  private readonly allowed: boolean;
  /** Set once a UI call throws; painting stops, but clearing is still attempted. */
  private uiBroken = false;
  private disabled: boolean;

  constructor(options: DelegateProgressRegistryOptions) {
    this.widgetKey = `${PROGRESS_WIDGET_KEY_PREFIX}:${options.toolCallId}`;
    this.statusKey = `${PROGRESS_STATUS_KEY_PREFIX}:${options.toolCallId}`;
    this.clock = options.now ?? Date.now;
    this.throttleMs = options.throttleMs ?? DEFAULT_PROGRESS_THROTTLE_MS;
    this.maxTargets = options.maxTargets ?? MAX_PROGRESS_TARGETS;
    this.schedule = options.schedule ?? defaultSchedule;
    this.cancel = options.cancel ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
    this.tickMs = options.tickMs ?? DEFAULT_PROGRESS_TICK_MS;
    this.scheduleTick = options.scheduleTick ?? this.schedule;
    this.cancelTick = options.cancelTick ?? this.cancel;
    // `ctx.hasUI` is true in RPC mode too, and there `setWidget` would emit an
    // `extension_ui_request`; only the TUI may be touched.
    this.allowed = options.mode === "tui" && typeof options.ui?.setWidget === "function";
    this.disabled = !this.allowed;
    this.ui = options.ui;
  }

  /** False in RPC/json/print mode, or after a UI failure. */
  get enabled(): boolean {
    return !this.disabled;
  }

  /** Seed a row per target and paint immediately, so nothing looks stuck. */
  begin(targets: readonly string[]): void {
    const now = this.clock();
    targets.forEach((target, index) => {
      const key = delegationSlot(index, target);
      if (this.states.has(key)) return;
      this.states.set(key, {
        target,
        slot: key,
        phase: "queued",
        generation: 1,
        text: "",
        startedAt: now,
        steps: 0,
        tools: 0,
        updatedAt: now,
        revision: 0,
      });
    });
    this.flush();
    // Elapsed / tool duration / idle must keep moving while the child is silent
    // (a long `bash` run emits nothing for minutes).
    this.startTicker();
  }

  update(progress: TargetProgress): void {
    if (this.disabled) return;
    // Snapshot without a slot (single delegations, older callers): reuse the
    // row that `begin()` seeded for this target instead of adding a second one.
    const key = progress.slot ?? this.keyForTarget(progress.target);
    // Always store the resolved slot, so a snapshot without one cannot create a
    // second row (and repaint) on every update.
    this.states.set(key, progress.slot === undefined ? { ...progress, slot: key } : progress);
    // A restart can make a settled panel live again.
    this.startTicker();
    const phaseChanged = this.renderedPhases.get(key) !== progress.phase;
    if (phaseChanged) {
      // A phase change is worth an immediate repaint (tool start/end,
      // queued→running, done/failed); token-level text just coalesces.
      this.flush();
      return;
    }
    if (this.timer !== undefined) return;
    this.timer = this.schedule(() => {
      this.timer = undefined;
      this.paint();
    }, this.throttleMs);
    this.renderedPhases.set(key, progress.phase);
  }

  /** Force a repaint now (also used by tests). */
  flush(): void {
    if (this.timer !== undefined) {
      this.cancel(this.timer);
      this.timer = undefined;
    }
    this.paint();
  }

  /** Clear this call's widget and footer entry. Idempotent. */
  end(): void {
    if (this.timer !== undefined) {
      this.cancel(this.timer);
      this.timer = undefined;
    }
    if (this.tickHandle !== undefined) {
      this.cancelTick(this.tickHandle);
      this.tickHandle = undefined;
    }
    // A failed paint may still have left something on screen, so remember it
    // before the state is dropped.
    const hadPanel = this.painted || this.uiBroken;
    this.states.clear();
    this.renderedPhases.clear();
    this.lines = [];
    this.statusText = "";
    this.painted = false;
    // Non-delegate actions (`list`, `show`, ...) never paint, so they must not
    // emit a clear either: outside a delegation this stays a pure no-op.
    // After a UI failure we still try once: a half-drawn panel would otherwise
    // stay on screen for the rest of the session.
    if (hadPanel) this.clearPanel();
  }

  /**
   * Best-effort clear. Each call is isolated so one broken method cannot stop
   * the other, and it never throws into the caller.
   */
  private clearPanel(): void {
    const ui = this.ui;
    if (!this.allowed || ui === undefined) return;
    try {
      ui.setWidget?.(this.widgetKey, undefined, { placement: "aboveEditor" });
    } catch {
      // Nothing more we can do; progress is already disabled.
    }
    try {
      ui.setStatus?.(this.statusKey, undefined);
    } catch {
      // Same.
    }
  }

  private keyForTarget(target: string): string {
    for (const [key, state] of this.states) {
      if (state.target === target) return key;
    }
    return target;
  }

  /**
   * Ticker: repaint every `tickMs` while at least one target is live, so the
   * elapsed/tool/idle counters never look frozen. Cleared by `end()` (which the
   * extension always calls in a `finally`).
   */
  private startTicker(): void {
    if (!this.allowed || this.uiBroken || this.tickMs <= 0 || this.tickHandle !== undefined) return;
    this.scheduleNextTick();
  }

  private scheduleNextTick(): void {
    this.tickHandle = this.scheduleTick(() => {
      this.tickHandle = undefined;
      if (!this.allowed || this.uiBroken) return;
      this.paint();
      if (this.hasLiveTarget()) this.scheduleNextTick();
    }, this.tickMs);
  }

  private hasLiveTarget(): boolean {
    for (const state of this.states.values()) {
      if (!isTerminalPhase(state.phase)) return true;
    }
    return false;
  }

  private paint(): void {
    if (!this.allowed || this.uiBroken) return;
    const now = this.clock();
    const targets = [...this.states.values()];
    const lines = formatProgressWidget(targets, { maxTargets: this.maxTargets, now });
    const status = formatProgressStatus(targets, now);
    // Record the rendered phases even when the text did not change, so the next
    // update is judged against what is actually on screen.
    for (const progress of targets) this.renderedPhases.set(progress.slot ?? progress.target, progress.phase);
    if (sameLines(lines, this.lines) && status === this.statusText) return;
    this.lines = lines;
    this.statusText = status;
    this.write(lines);
  }

  private write(lines: string[] | undefined): void {
    const ui = this.ui;
    if (ui === undefined || !this.allowed || this.uiBroken) return;
    try {
      ui.setWidget?.(this.widgetKey, lines, { placement: "aboveEditor" });
      ui.setStatus?.(this.statusKey, lines === undefined ? undefined : this.statusText);
      this.painted = lines !== undefined;
    } catch {
      // A broken TUI must not break a running delegation.
      this.uiBroken = true;
      this.disabled = true;
      this.painted = false;
      this.clearPanel();
    }
  }
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((line, index) => line === b[index]);
}
