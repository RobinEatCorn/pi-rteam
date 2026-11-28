/** Typed errors let the CLI print actionable messages without stack traces. */

export type RteamErrorCode =
  | "COMPANY_NOT_FOUND"
  | "COMPANY_NOT_INITIALIZED"
  | "COMPANY_ALREADY_INITIALIZED"
  | "COMPANY_INVALID"
  | "EMPLOYEE_NOT_FOUND"
  | "EMPLOYEE_ALREADY_EXISTS"
  | "EMPLOYEE_INVALID"
  | "EMPLOYEE_INACTIVE"
  | "EMPLOYEE_BUSY"
  | "EMPLOYEE_EXTENSION_CUSTOM"
  | "PERMISSION_DENIED"
  | "INVALID_NAME"
  | "INVALID_INPUT"
  | "INVALID_SETTINGS"
  | "GENERATION_INVALID"
  | "GENERATION_MISSING"
  | "PATH_OUTSIDE_COMPANY"
  | "PATH_PROTECTED"
  | "SKILL_NOT_FOUND"
  | "SKILL_INVALID"
  | "SKILL_ALREADY_EXISTS"
  | "PURGE_CONFIRMATION_REQUIRED"
  | "ATOMIC_WRITE_FAILED"
  | "LOCK_TIMEOUT"
  | "RPC_SPAWN_FAILED"
  | "RPC_COMMAND_FAILED"
  | "RPC_TIMEOUT"
  | "RPC_EXITED"
  | "RPC_PROTOCOL_ERROR"
  | "DELEGATION_CYCLE"
  | "DELEGATION_DEPTH_EXCEEDED"
  | "DELEGATION_CHAIN_INVALID"
  | "TASK_FAILED"
  | "TASK_ABORTED"
  | "TASK_TIMEOUT"
  | "HANDOFF_INVALID"
  | "COMPACT_REQUEST_INVALID";

export class RteamError extends Error {
  readonly code: RteamErrorCode;
  readonly hint?: string;

  constructor(code: RteamErrorCode, message: string, options?: { cause?: unknown; hint?: string }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "RteamError";
    this.code = code;
    if (options?.hint !== undefined) this.hint = options.hint;
  }
}

export function isRteamError(error: unknown): error is RteamError {
  return error instanceof RteamError;
}

export function asErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function asErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}
