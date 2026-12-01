import type { RpcEventRecord } from "./rpc.js";
/**
 * Display-only progress for `rteam delegate`.
 *
 * Nothing in this module is persisted, sent to a model, or returned in a tool
 * result: it turns the delegated child's RPC events into a one-line-per-target
 * summary that only the parent TUI widget/footer ever sees.
 */
/** Where one delegated employee currently is. */
export type DelegatePhase = "queued" | "starting" | "thinking" | "assistant" | "tool" | "tool_result" | "compacting" | "restarting" | "settling" | "done" | "failed" | "aborted";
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
export declare const PROGRESS_LINE_LIMIT = 120;
/**
 * Assistant text budget per target when several targets share the panel
 * (kept as a tail: the newest words are the interesting ones).
 */
export declare const PROGRESS_TEXT_LIMIT = 100;
/**
 * pi renders at most 10 `setWidget` array entries (`MAX_WIDGET_LINES`) and
 * drops the rest, so the widget never exceeds this.
 */
export declare const PROGRESS_WIDGET_MAX_LINES = 10;
/** Up to this many targets get a three-row detail block; more get one row each. */
export declare const PROGRESS_DETAIL_TARGETS = 3;
/** Default budget for the `latest:` excerpt (60–100 range). */
export declare const PROGRESS_LATEST_LIMIT = 80;
/** The excerpt is never squeezed below this, so "what is it doing" always shows. */
export declare const PROGRESS_LATEST_MIN = 24;
/** Targets rendered per widget; the rest become "+N more". */
export declare const MAX_PROGRESS_TARGETS = 5;
/** Coalescing window for token-level updates. */
export declare const DEFAULT_PROGRESS_THROTTLE_MS = 150;
/** Repaint cadence for elapsed/tool/idle counters when the child is silent. */
export declare const DEFAULT_PROGRESS_TICK_MS = 1000;
export declare const PROGRESS_WIDGET_KEY_PREFIX = "rteam-delegate-progress";
export declare const PROGRESS_STATUS_KEY_PREFIX = "rteam-delegate";
/** Sanitize + flatten without any character budget (full-text display). */
export declare function flattenProgressText(input: string): string;
/** Collapse arbitrary model/tool text into a single safe display line. */
export declare function sanitizeProgressText(input: string, limit?: number): string;
/** Keep the tail of a long line: the newest text is the interesting part. */
export declare function tailProgressText(input: string, limit?: number): string;
/**
 * Whitelisted argument hint for a running tool call. `bash` deliberately shows
 * nothing: a command line is the most likely place to leak a secret, and the
 * widget only needs to say *what kind* of work is happening.
 */
export declare function summarizeToolCall(toolName: string, args: unknown): string | undefined;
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
export declare function delegationSlot(index: number, target: string): string;
/**
 * Per-target state machine. One instance per delegated employee, so parallel
 * targets can never share mutable state.
 *
 * `message_update` is delta-only on the RPC wire, so text is accumulated per
 * `contentIndex`; `text_end` and `message_end` replace it with authoritative
 * content (a delta is never treated as a whole message).
 */
export declare class DelegateProgressReducer {
    private readonly targetName;
    private readonly slotKey;
    private readonly clock;
    private blocks;
    private phase;
    private generation;
    private activeTool;
    private lastTool;
    private code;
    private context;
    private waitMs;
    private updatedAt;
    private revision;
    private startedAt;
    private endedAt;
    private steps;
    private tools;
    constructor(target: string, options?: ProgressReducerOptions);
    /** Force a phase (and optional metadata) without an RPC event. */
    setPhase(phase: DelegatePhase, extra?: {
        code?: string;
        waitMs?: number;
        generation?: number;
    }): void;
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
    }): void;
    /** Drop buffered text and tool state (used when a new generation starts). */
    reset(extra?: {
        generation?: number;
    }): void;
    /** Feed one child RPC event. Unrelated events are ignored. */
    reduce(event: RpcEventRecord): void;
    snapshot(): TargetProgress;
    private applyMessageUpdate;
    private applyMessageEnd;
    private applyToolStart;
    private applyToolEnd;
    private appendText;
    private replaceBlock;
    private mergedText;
    private touch;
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
    setPhase(phase: DelegatePhase, extra?: {
        code?: string;
        waitMs?: number;
        generation?: number;
    }): void;
    reset(extra?: {
        generation?: number;
    }): void;
    /** Merge one context observation (see `DelegateProgressReducer.setContext`). */
    setContext(update: {
        tokens?: number | null;
        contextWindow?: number;
        percent?: number | null;
        estimated?: boolean;
    }): void;
}
export declare function createProgressReporter(target: string, options?: ProgressReporterOptions): ProgressReporter;
export declare function progressPhaseLabel(phase: DelegatePhase): string;
/** `00:42` / `02:14` / `1:02:14`: the same clock for every duration we show. */
export declare function formatClock(ms: number): string;
/** How long a target has been running (frozen at the terminal phase). */
export declare function progressElapsedMs(progress: TargetProgress, now: number): number;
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
export declare function describeTargetProgress(progress: TargetProgress): string;
/** `999` / `12.3k` / `200k` / `1.2m`: compact token counts for a narrow row. */
export declare function formatTokens(tokens: number): string;
/** `6.2%` below 10%, whole percent above (`42%`, `100%`). */
export declare function formatPercent(percent: number): string;
/**
 * `ctx 12.3k/200k 6.2%` / `ctx 12.3k` / `ctx ?/200k` / `ctx ?`.
 *
 * Never invents a window: a plugin provider without `contextWindow` shows tokens
 * only (or `?`), and `~` marks a value estimated from assistant usage rather
 * than reported by pi.
 */
export declare function describeContext(context: ContextProgress | undefined): string;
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
export declare function describeLatestExcerpt(progress: TargetProgress, limit?: number): LatestExcerpt | undefined;
/** Display form of an excerpt: text is quoted, tool/phase are shown as-is. */
export declare function formatLatestExcerpt(excerpt: LatestExcerpt): string;
/**
 * The `latest:` row used by the detail layouts (1–3 targets).
 *
 * Here the running tool already has its own row (with its duration), so the
 * excerpt shows the newest assistant text; when there is no text yet it falls
 * back to that same tool row (merged, nothing repeated) or a phase word. The
 * point is that every target always has a `latest:` line saying what it is
 * doing.
 */
export declare function describeLatestLine(progress: TargetProgress, limit?: number, now?: number): {
    text: string;
    tool: boolean;
} | undefined;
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
export declare function describeTargetSummary(progress: TargetProgress, now: number): string;
/**
 * The "what is happening right now" row:
 *
 *   `> read src/parser.ts (00:42)`   running tool + its own duration
 *   `· bash ok (00:12)`              last finished tool
 *
 * The tool name and the whitelisted argument hint are sanitized here too; raw
 * args, stderr, tool results and reasoning never reach this line.
 */
export declare function describeToolActivity(progress: TargetProgress, now: number): string | undefined;
/**
 * The latest assistant text as a quoted row.
 *
 * `full` (single-target panel) is **not** character-truncated: the user asked
 * for the complete last message, and pi word-wraps the row for us. Only the
 * multi-target panel uses the `PROGRESS_TEXT_LIMIT` tail so five targets still
 * fit in the ten-line widget budget.
 */
export declare function describeTextLine(progress: TargetProgress, full: boolean): string | undefined;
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
export declare function formatProgressWidget(targets: readonly TargetProgress[], options?: WidgetFormatOptions): string[];
/**
 * Footer: `rteam: 2 delegates · 02:14 · bob running, carol queued`.
 *
 * Per-target detail stays in the widget; the footer is a one-line overview that
 * still names who is doing what (up to three, then `+N more`).
 */
export declare function formatProgressStatus(targets: readonly TargetProgress[], now?: number): string;
/** Minimal UI surface the registry needs; both methods are optional in pi. */
export interface DelegateProgressUi {
    setWidget?(key: string, content: string[] | undefined, options?: {
        placement?: "aboveEditor" | "belowEditor";
    }): void;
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
/**
 * Per-`toolCallId` renderer.
 *
 * Keys include the tool call id, so two concurrent `rteam` calls (codemode, or
 * two targets in one message) never clear each other's panel. Rendering is
 * coalesced to `throttleMs`, except when a target changes phase, which flushes
 * immediately. Any UI exception silently disables progress for this call.
 */
export declare class DelegateProgressRegistry {
    readonly widgetKey: string;
    readonly statusKey: string;
    private readonly ui;
    private readonly clock;
    private readonly throttleMs;
    private readonly maxTargets;
    private readonly schedule;
    private readonly cancel;
    private readonly states;
    private readonly renderedPhases;
    private readonly tickMs;
    private readonly scheduleTick;
    private readonly cancelTick;
    private tickHandle;
    private lines;
    private statusText;
    private timer;
    /** True once a widget exists, so `end()` never clears a panel we never painted. */
    private painted;
    /** `mode === "tui"` and a usable `setWidget`: the only case where UI is touched. */
    private readonly allowed;
    /** Set once a UI call throws; painting stops, but clearing is still attempted. */
    private uiBroken;
    private disabled;
    constructor(options: DelegateProgressRegistryOptions);
    /** False in RPC/json/print mode, or after a UI failure. */
    get enabled(): boolean;
    /** Seed a row per target and paint immediately, so nothing looks stuck. */
    begin(targets: readonly string[]): void;
    update(progress: TargetProgress): void;
    /** Force a repaint now (also used by tests). */
    flush(): void;
    /** Clear this call's widget and footer entry. Idempotent. */
    end(): void;
    /**
     * Best-effort clear. Each call is isolated so one broken method cannot stop
     * the other, and it never throws into the caller.
     */
    private clearPanel;
    private keyForTarget;
    /**
     * Ticker: repaint every `tickMs` while at least one target is live, so the
     * elapsed/tool/idle counters never look frozen. Cleared by `end()` (which the
     * extension always calls in a `finally`).
     */
    private startTicker;
    private scheduleNextTick;
    private hasLiveTarget;
    private paint;
    private write;
}
//# sourceMappingURL=progress.d.ts.map