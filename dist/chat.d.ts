export interface ChatOptions {
    piCommand?: readonly string[];
    env?: NodeJS.ProcessEnv;
    maxRestarts?: number;
    onWait?: (elapsedMs: number) => void;
}
export interface ChatResult {
    target: string;
    exitCode: number;
    signal: NodeJS.Signals | null;
    interruptedBy: NodeJS.Signals | null;
    restarts: number;
    generation: number;
    sessionFile: string;
}
export declare function chatEmployee(workspaceRoot: string, targetName: string, options?: ChatOptions): Promise<ChatResult>;
//# sourceMappingURL=chat.d.ts.map