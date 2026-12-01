import { type ChildProcessWithoutNullStreams } from "node:child_process";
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
    content?: Array<{
        type?: string;
        text?: string;
        [key: string]: unknown;
    }>;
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
    trustedTools?: {
        excludeTools: readonly string[];
    };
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
export declare class RpcProcess {
    readonly child: ChildProcessWithoutNullStreams;
    readonly employeeName: string;
    readonly employeeDir: string;
    readonly sessionFile: string;
    private readonly workspaceRoot;
    private readonly companyDir;
    private readonly commandTimeoutMs;
    private readonly onStderr;
    private readonly onEvent;
    private readonly onUiRequest;
    private readonly pending;
    private readonly eventHistory;
    private readonly eventListeners;
    private readonly exitListeners;
    private readonly uiRequestsSeen;
    private readonly uiWarningsSeen;
    /**
     * Failures of the `onEvent` callback. Kept separate from `uiWarnings` on
     * purpose: progress reporting is display-only, so a broken progress callback
     * must not change (or annotate) any delegate result. Exposed for tests only.
     */
    private readonly eventCallbackErrorsSeen;
    private writeTail;
    private readonly exitPromise;
    private resolveExit;
    private eventSeq;
    private requestSeq;
    private buffer;
    private closing;
    private exited;
    private exitInfo;
    private spawnError;
    private stderrText;
    constructor(options: RpcProcessOptions);
    get pid(): number | undefined;
    get closed(): boolean;
    get stderr(): string;
    get uiRequests(): readonly RpcUiRequest[];
    get uiWarnings(): readonly string[];
    /** `onEvent` callback failures, isolated from the run result (diagnostics only). */
    get eventCallbackErrors(): readonly string[];
    get events(): readonly RpcEventRecord[];
    get exit(): Promise<RpcExitInfo>;
    send<T = unknown>(command: Record<string, unknown> & {
        type: string;
    }, options?: {
        timeoutMs?: number;
    }): Promise<T>;
    getState(options?: {
        timeoutMs?: number;
    }): Promise<RpcState>;
    getMessages(): Promise<unknown[]>;
    getSessionStats(options?: {
        timeoutMs?: number;
    }): Promise<RpcSessionStats>;
    setAutoCompaction(enabled: boolean): Promise<void>;
    compact(options?: {
        customInstructions?: string;
        timeoutMs?: number;
    }): Promise<RpcCompactionResult>;
    abort(): Promise<void>;
    prompt(message: string, timeoutMs?: number): Promise<{
        disposition: string;
    }>;
    /**
     * Wait for the run that follows a prompt to settle. Subscribe before sending
     * the prompt so a fast completion cannot be missed.
     */
    promptAndSettle(message: string, options?: {
        timeoutMs?: number;
        signal?: AbortSignal;
        acceptanceTimeoutMs?: number;
    }): Promise<RpcRunResult>;
    waitForEvent(predicate: (event: RpcEventRecord) => boolean, options?: EventWaitOptions): EventWaiter;
    close(graceMs?: number): Promise<void>;
    private enqueueWrite;
    private handleStdout;
    private handleRecord;
    private handleUiRequest;
    private handleStderr;
    private handleChildError;
    private handleExit;
    private failPending;
    private stderrTail;
    /**
     * Build a run result from already-seen events. The supervisor uses this to
     * keep partial usage after intentionally aborting a run at a compaction
     * safe point.
     */
    resultSince(disposition: RpcRunResult["disposition"], startSeq: number, elapsedMs: number, settled: RpcEventRecord | undefined): RpcRunResult;
}
export interface RpcExitInfo {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
}
export declare function formatExit(info: RpcExitInfo): string;
//# sourceMappingURL=rpc.d.ts.map