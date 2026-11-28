import { type PresentationResourceMode } from "./chat-presentation.js";
export interface ChatOptions {
    piCommand?: readonly string[];
    env?: NodeJS.ProcessEnv;
    maxRestarts?: number;
    onWait?: (elapsedMs: number) => void;
    /** Operator profile used for presentation inheritance (`--global-agent-dir`). */
    globalAgentDir?: string;
    /** When false, chat keeps the employee profile exactly as before (`--no-user-settings`). */
    inheritUserSettings?: boolean;
    /** `--no-trust-project`: force project isolation even if the operator trusts it. */
    noTrustProject?: boolean;
}
/** How chat presents the TUI, reported in `--json`. */
export interface ChatPresentationSummary {
    mode: "overlay" | "fallback" | "off";
    agentDir: string;
    resourceMode: PresentationResourceMode;
}
export interface ChatResult {
    target: string;
    exitCode: number;
    signal: NodeJS.Signals | null;
    interruptedBy: NodeJS.Signals | null;
    restarts: number;
    generation: number;
    sessionFile: string;
    presentation: ChatPresentationSummary;
}
export declare function chatEmployee(workspaceRoot: string, targetName: string, options?: ChatOptions): Promise<ChatResult>;
//# sourceMappingURL=chat.d.ts.map