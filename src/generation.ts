import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  SESSION_VERSION,
  type GenerationInspection,
  type GenerationRecord,
  type SessionEntryLike,
  type SessionHeader,
} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { ensureDir, writeFileAtomicSync } from "./fs-utils.js";
import { assertGenerationFile, generationFileName, validateGenerationIndex } from "./names.js";

export interface CreateSessionHeaderOptions {
  id?: string;
  timestamp?: string;
  parentSession?: string;
}

export function createSessionHeader(
  workspaceRoot: string,
  options: CreateSessionHeaderOptions = {},
): SessionHeader {
  const header: SessionHeader = {
    type: "session",
    version: SESSION_VERSION,
    id: options.id ?? randomUUID(),
    timestamp: options.timestamp ?? new Date().toISOString(),
    cwd: workspaceRoot,
  };
  if (options.parentSession !== undefined) header.parentSession = options.parentSession;
  return header;
}

export function serializeSessionHeader(header: SessionHeader): string {
  return `${JSON.stringify(header)}\n`;
}

export function validateSessionHeader(value: unknown, source = "session"): SessionHeader {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("GENERATION_INVALID", `${source} header must be a JSON object`);
  }
  const record = value as Record<string, unknown>;
  if (record.type !== "session") {
    throw new RteamError("GENERATION_INVALID", `${source} header.type must be "session"`);
  }
  if (record.version !== SESSION_VERSION) {
    throw new RteamError(
      "GENERATION_INVALID",
      `${source} header.version must be ${SESSION_VERSION}, got ${String(record.version)}`,
    );
  }
  for (const field of ["id", "timestamp", "cwd"] as const) {
    if (typeof record[field] !== "string" || record[field].length === 0) {
      throw new RteamError("GENERATION_INVALID", `${source} header.${field} must be a non-empty string`);
    }
  }
  if (record.parentSession !== undefined && typeof record.parentSession !== "string") {
    throw new RteamError("GENERATION_INVALID", `${source} header.parentSession must be a string`);
  }
  return {
    type: "session",
    version: SESSION_VERSION,
    id: record.id as string,
    timestamp: record.timestamp as string,
    cwd: record.cwd as string,
    ...(typeof record.parentSession === "string" ? { parentSession: record.parentSession } : {}),
  };
}

export function readSessionHeader(path: string): SessionHeader {
  const text = readFileSync(path, "utf8");
  const firstLine = text.split("\n", 1)[0] ?? "";
  let value: unknown;
  try {
    value = JSON.parse(firstLine) as unknown;
  } catch (error) {
    throw new RteamError("GENERATION_INVALID", `${path} has an invalid session header: ${asErrorMessage(error)}`, {
      cause: error,
    });
  }
  return validateSessionHeader(value, path);
}

export interface SessionFileInspection {
  header: SessionHeader;
  entries: SessionEntryLike[];
  invalidLines: number;
  compactionCount: number;
  lastEntryTimestamp?: string;
}

/** Parse a v3 session file line-by-line; malformed lines are counted, not silently ignored. */
export function inspectSessionFile(path: string): SessionFileInspection {
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");
  let header: SessionHeader | undefined;
  const entries: SessionEntryLike[] = [];
  let invalidLines = 0;
  let compactionCount = 0;
  let lastEntryTimestamp: string | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined || line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch {
      invalidLines += 1;
      continue;
    }
    if (index === 0) {
      header = validateSessionHeader(value, path);
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      invalidLines += 1;
      continue;
    }
    const entry = value as SessionEntryLike;
    if (typeof entry.type !== "string") {
      invalidLines += 1;
      continue;
    }
    entries.push(entry);
    if (entry.type === "compaction") compactionCount += 1;
    if (typeof entry.timestamp === "string") lastEntryTimestamp = entry.timestamp;
  }

  if (!header) {
    throw new RteamError("GENERATION_INVALID", `${path} is empty or has no session header`);
  }
  return {
    header,
    entries,
    invalidLines,
    compactionCount,
    ...(lastEntryTimestamp === undefined ? {} : { lastEntryTimestamp }),
  };
}

export interface InitialGeneration {
  record: GenerationRecord;
  file: string;
  header: SessionHeader;
}

export function createInitialGeneration(input: {
  employeeDir: string;
  workspaceRoot: string;
  index?: number;
  now?: Date;
  id?: string;
}): InitialGeneration {
  const index = validateGenerationIndex(input.index ?? 1);
  const file = generationFileName(index);
  const path = join(input.employeeDir, file);
  ensureDir(join(input.employeeDir, "sessions"));
  const timestamp = (input.now ?? new Date()).toISOString();
  const header = createSessionHeader(input.workspaceRoot, {
    timestamp,
    ...(input.id === undefined ? {} : { id: input.id }),
  });
  writeFileAtomicSync(path, serializeSessionHeader(header), { overwrite: false, mode: 0o600 });
  return {
    record: {
      index,
      file,
      status: "current",
      createdAt: timestamp,
      parentFile: null,
      compactionId: null,
      reason: "initial",
    },
    file,
    header,
  };
}

export function inspectGeneration(employeeDir: string, record: GenerationRecord): GenerationInspection {
  const file = assertGenerationFile(record.file);
  const absolutePath = join(employeeDir, file);
  if (!existsSync(absolutePath)) {
    return {
      record,
      absolutePath,
      exists: false,
      size: 0,
      valid: false,
      entryCount: 0,
      compactionCount: 0,
      error: "generation file is missing",
    };
  }
  try {
    const size = statSync(absolutePath).size;
    const inspection = inspectSessionFile(absolutePath);
    return {
      record,
      absolutePath,
      exists: true,
      size,
      valid: inspection.invalidLines === 0,
      header: inspection.header,
      entryCount: inspection.entries.length,
      compactionCount: inspection.compactionCount,
      ...(inspection.lastEntryTimestamp === undefined
        ? {}
        : { lastEntryTimestamp: inspection.lastEntryTimestamp }),
      ...(inspection.invalidLines === 0
        ? {}
        : { error: `${inspection.invalidLines} malformed line(s)` }),
    };
  } catch (error) {
    return {
      record,
      absolutePath,
      exists: true,
      size: 0,
      valid: false,
      entryCount: 0,
      compactionCount: 0,
      error: asErrorMessage(error),
    };
  }
}
