export declare const HANDOFF_FILE = "handoff.json";
export interface HandoffRecord {
    ok: boolean;
    reason?: string;
    compactionId?: string;
    /** Prompt to submit in the restarted TUI when a run was interrupted. */
    continueWith?: string;
    at?: string | number;
    error?: string;
}
/** The extension and the chat wrapper share this path (also via RTEAM_HANDOFF_PATH). */
export declare function handoffPath(employeeDir: string): string;
export declare function readHandoff(employeeDir: string): HandoffRecord | undefined;
export declare function writeHandoff(employeeDir: string, record: HandoffRecord): string;
export declare function removeHandoff(employeeDir: string): void;
//# sourceMappingURL=handoff.d.ts.map