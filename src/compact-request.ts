import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { EmployeeMetadata } from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { readJsonIfExists, writeJsonAtomicSync } from "./fs-utils.js";

export const COMPACT_REQUEST_FILE = "compact-request.json";
export const COMPACT_REQUEST_SCHEMA_VERSION = 1 as const;

export interface CompactRequest {
  schemaVersion: typeof COMPACT_REQUEST_SCHEMA_VERSION;
  employee: string;
  requestedAt: string;
  reason: "self";
  mode: "rpc" | "tui";
}

/** The rteam-agent extension and the RPC delegate supervisor share this path. */
export function compactRequestPath(employeeDir: string): string {
  return join(employeeDir, "sessions", COMPACT_REQUEST_FILE);
}

function parseCompactRequest(value: unknown, path: string): CompactRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("COMPACT_REQUEST_INVALID", `${path} must contain a JSON object`);
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== COMPACT_REQUEST_SCHEMA_VERSION) {
    throw new RteamError(
      "COMPACT_REQUEST_INVALID",
      `${path}.schemaVersion must be ${COMPACT_REQUEST_SCHEMA_VERSION}`,
    );
  }
  if (typeof record.employee !== "string" || record.employee.length === 0) {
    throw new RteamError("COMPACT_REQUEST_INVALID", `${path}.employee must be a non-empty string`);
  }
  if (typeof record.requestedAt !== "string" || Number.isNaN(Date.parse(record.requestedAt))) {
    throw new RteamError("COMPACT_REQUEST_INVALID", `${path}.requestedAt must be an ISO timestamp`);
  }
  if (record.reason !== "self") {
    throw new RteamError("COMPACT_REQUEST_INVALID", `${path}.reason must be "self"`);
  }
  if (record.mode !== "rpc" && record.mode !== "tui") {
    throw new RteamError("COMPACT_REQUEST_INVALID", `${path}.mode must be "rpc" or "tui"`);
  }
  return {
    schemaVersion: COMPACT_REQUEST_SCHEMA_VERSION,
    employee: record.employee,
    requestedAt: record.requestedAt,
    reason: "self",
    mode: record.mode,
  };
}

export function readCompactRequest(employeeDir: string): CompactRequest | undefined {
  const path = compactRequestPath(employeeDir);
  const value = readJsonIfExists(path);
  if (value === undefined) return undefined;
  return parseCompactRequest(value, path);
}

export function writeCompactRequest(employeeDir: string, request: CompactRequest): string {
  const path = compactRequestPath(employeeDir);
  try {
    writeJsonAtomicSync(path, request, { overwrite: true, mode: 0o600 });
    return path;
  } catch (error) {
    throw new RteamError(
      "COMPACT_REQUEST_INVALID",
      `Could not write compact request ${path}: ${asErrorMessage(error)}`,
      { cause: error },
    );
  }
}

export function removeCompactRequest(employeeDir: string): void {
  const path = compactRequestPath(employeeDir);
  if (!existsSync(path)) return;
  try {
    rmSync(path, { force: true });
  } catch (error) {
    throw new RteamError(
      "COMPACT_REQUEST_INVALID",
      `Could not remove compact request ${path}: ${asErrorMessage(error)}`,
      { cause: error },
    );
  }
}

export function createCompactRequest(
  metadata: Pick<EmployeeMetadata, "name">,
  mode: CompactRequest["mode"],
  now = new Date(),
): CompactRequest {
  return {
    schemaVersion: COMPACT_REQUEST_SCHEMA_VERSION,
    employee: metadata.name,
    requestedAt: now.toISOString(),
    reason: "self",
    mode,
  };
}
