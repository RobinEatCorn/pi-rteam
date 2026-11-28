/** Typed errors let the CLI print actionable messages without stack traces. */
export type RteamErrorCode = "COMPANY_NOT_FOUND" | "COMPANY_NOT_INITIALIZED" | "COMPANY_ALREADY_INITIALIZED" | "COMPANY_INVALID" | "EMPLOYEE_NOT_FOUND" | "EMPLOYEE_ALREADY_EXISTS" | "EMPLOYEE_INVALID" | "EMPLOYEE_INACTIVE" | "EMPLOYEE_BUSY" | "EMPLOYEE_EXTENSION_CUSTOM" | "PERMISSION_DENIED" | "INVALID_NAME" | "INVALID_INPUT" | "INVALID_SETTINGS" | "GENERATION_INVALID" | "GENERATION_MISSING" | "PATH_OUTSIDE_COMPANY" | "PATH_PROTECTED" | "SKILL_NOT_FOUND" | "SKILL_INVALID" | "SKILL_ALREADY_EXISTS" | "PURGE_CONFIRMATION_REQUIRED" | "ATOMIC_WRITE_FAILED" | "LOCK_TIMEOUT" | "RPC_SPAWN_FAILED" | "RPC_COMMAND_FAILED" | "RPC_TIMEOUT" | "RPC_EXITED" | "RPC_PROTOCOL_ERROR" | "DELEGATION_CYCLE" | "DELEGATION_DEPTH_EXCEEDED" | "DELEGATION_CHAIN_INVALID" | "TASK_FAILED" | "TASK_ABORTED" | "TASK_TIMEOUT" | "HANDOFF_INVALID" | "COMPACT_REQUEST_INVALID";
export declare class RteamError extends Error {
    readonly code: RteamErrorCode;
    readonly hint?: string;
    constructor(code: RteamErrorCode, message: string, options?: {
        cause?: unknown;
        hint?: string;
    });
}
export declare function isRteamError(error: unknown): error is RteamError;
export declare function asErrorMessage(error: unknown): string;
export declare function asErrorCode(error: unknown): string | undefined;
//# sourceMappingURL=errors.d.ts.map