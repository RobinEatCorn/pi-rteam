import { type LockOwner } from "./types.js";
import { type BuiltGeneration } from "./generation-builder.js";
import { type RpcCompactionResult, type RpcSessionStats, type RpcUsage } from "./rpc.js";
export interface TaskRunnerOptions {
    piCommand?: readonly string[];
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    lockTimeoutMs?: number;
    /** Maximum mid-task generation restarts. Defaults to 8. */
    maxRestarts?: number;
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
    cost?: number;
    error?: string;
    uiWarnings: string[];
}
export interface ConsultManyResult {
    target: string;
    result?: ConsultResult;
    error?: string;
}
export declare function delegateEmployee(workspaceRoot: string, targetName: string, input: DelegateInput, options?: TaskRunnerOptions): Promise<DelegateResult>;
export declare function snapshotSession(source: string): {
    directory: string;
    file: string;
};
export declare function consultEmployee(workspaceRoot: string, targetName: string, input: ConsultInput, options?: TaskRunnerOptions): Promise<ConsultResult>;
export declare function consultMany(workspaceRoot: string, targetNames: readonly string[], input: ConsultInput, options?: TaskRunnerOptions & {
    concurrency?: number;
}): Promise<ConsultManyResult[]>;
export declare function compactEmployee(workspaceRoot: string, targetName: string, options?: TaskRunnerOptions): Promise<CompactResult>;
export declare function getEmployeeStatus(workspaceRoot: string, targetName: string, options?: TaskRunnerOptions): Promise<EmployeeStatus>;
//# sourceMappingURL=runtime.d.ts.map