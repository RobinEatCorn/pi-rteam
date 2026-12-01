import { type Diagnostic, type LoadedEmployee, type LockOwner } from "./types.js";
import { type BuiltGeneration } from "./generation-builder.js";
import { type RpcCompactionResult, type RpcSessionStats, type RpcUsage } from "./rpc.js";
import { type TargetProgress } from "./progress.js";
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
export declare function delegateEmployee(workspaceRoot: string, targetName: string, input: DelegateInput, options?: TaskRunnerOptions): Promise<DelegateResult>;
export declare function snapshotSession(source: string): {
    directory: string;
    file: string;
};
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
export declare function resolveConsultGeneration(employee: LoadedEmployee, requested: number | undefined): {
    index: number;
    sourcePath: string;
};
export declare function consultEmployee(workspaceRoot: string, targetName: string, input: ConsultInput, options?: TaskRunnerOptions): Promise<ConsultResult>;
export declare function consultMany(workspaceRoot: string, targetNames: readonly string[], input: ConsultInput, options?: TaskRunnerOptions & {
    concurrency?: number;
}): Promise<ConsultManyResult[]>;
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
export declare function delegateMany(workspaceRoot: string, targetNames: readonly string[], input: DelegateInput, options?: TaskRunnerOptions): Promise<DelegateManyResult[]>;
export declare function compactEmployee(workspaceRoot: string, targetName: string, options?: TaskRunnerOptions): Promise<CompactResult>;
export declare function getEmployeeStatus(workspaceRoot: string, targetName: string, options?: TaskRunnerOptions): Promise<EmployeeStatus>;
//# sourceMappingURL=runtime.d.ts.map