import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import {
  SESSION_VERSION,
  type EmployeeMetadata,
  type GenerationRecord,
  type LoadedEmployee,
  type SessionEntryLike,
  type SessionHeader,
} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { ensureDir, writeFileAtomicSync, writeJsonAtomicSync } from "./fs-utils.js";
import { generationFileName, validateGenerationIndex } from "./names.js";
import { inspectSessionFile, serializeSessionHeader } from "./generation.js";
import { employeePaths, loadEmployee, validateEmployeeMetadata } from "./employee.js";

export interface BuildGenerationOptions {
  employeeDir: string;
  workspaceRoot: string;
  oldSessionPath: string;
  oldRecord: GenerationRecord;
  newIndex: number;
  now?: Date;
  sessionId?: string;
}

export interface BuiltGeneration {
  record: GenerationRecord;
  absolutePath: string;
  header: SessionHeader;
  compactionId: string;
}

export interface CommitGenerationOptions {
  now?: Date;
  /** Remove the new file if the metadata pointer cannot be updated. Defaults to true. */
  rollbackFileOnFailure?: boolean;
}

function entryId(entry: SessionEntryLike, label: string): string {
  if (typeof entry.id !== "string" || entry.id.length === 0) {
    throw new RteamError("GENERATION_INVALID", `${label} has no id`);
  }
  return entry.id;
}

function activeBranch(entries: SessionEntryLike[]): SessionEntryLike[] {
  if (entries.length === 0) {
    throw new RteamError("GENERATION_INVALID", "Session has no entries; nothing to compact");
  }
  const byId = new Map<string, SessionEntryLike>();
  for (const entry of entries) {
    const id = entryId(entry, "session entry");
    if (byId.has(id)) {
      throw new RteamError("GENERATION_INVALID", `Duplicate session entry id ${id}`);
    }
    byId.set(id, entry);
  }
  const reversed: SessionEntryLike[] = [];
  const seen = new Set<string>();
  let current: SessionEntryLike | undefined = entries[entries.length - 1];
  while (current) {
    const id = entryId(current, "session entry");
    if (seen.has(id)) {
      throw new RteamError("GENERATION_INVALID", `Cycle in session parent chain at ${id}`);
    }
    seen.add(id);
    reversed.push(current);
    if (current.parentId === null || current.parentId === undefined) break;
    current = byId.get(current.parentId);
    if (!current) {
      throw new RteamError(
        "GENERATION_INVALID",
        `Broken session parent chain: missing entry ${String((reversed[reversed.length - 1] as SessionEntryLike).parentId)}`,
      );
    }
  }
  return reversed.reverse();
}

function isMetadataEntry(entry: SessionEntryLike): boolean {
  return entry.type === "label" || entry.type === "session_info";
}

function isSystemMessage(entry: SessionEntryLike): boolean {
  return entry.type === "message" && typeof entry.message === "object" &&
    entry.message !== null && (entry.message as { role?: unknown }).role === "system";
}

function copyEntry(entry: SessionEntryLike, parentId: string | null): SessionEntryLike {
  return { ...entry, parentId };
}

/**
 * Build a B2 generation file:
 * new header + retained messages + one compaction entry (without the old
 * systemMessage checkpoint) + entries after the compaction. The old file is
 * never modified.
 */
export function buildGenerationFromCompaction(options: BuildGenerationOptions): BuiltGeneration {
  const oldSessionPath = resolve(options.oldSessionPath);
  if (!existsSync(oldSessionPath)) {
    throw new RteamError("GENERATION_MISSING", `Old session file is missing: ${oldSessionPath}`);
  }
  const inspection = inspectSessionFile(oldSessionPath);
  const branch = activeBranch(inspection.entries);
  const compactionIndex = findLastCompactionIndex(branch);
  if (compactionIndex < 0) {
    throw new RteamError("GENERATION_INVALID", `No compaction entry on the active branch: ${oldSessionPath}`);
  }
  const compaction = branch[compactionIndex];
  if (!compaction) throw new RteamError("GENERATION_INVALID", "Compaction entry disappeared");
  const compactionId = entryId(compaction, "compaction entry");
  const firstKeptEntryId = typeof compaction.firstKeptEntryId === "string"
    ? compaction.firstKeptEntryId
    : undefined;

  let keptStart = -1;
  if (firstKeptEntryId !== undefined) {
    keptStart = branch.findIndex((entry) => entry.id === firstKeptEntryId);
  }
  const keptBefore = keptStart >= 0 ? branch.slice(keptStart, compactionIndex) : [];
  const after = branch.slice(compactionIndex + 1);

  const newIndex = validateGenerationIndex(options.newIndex);
  const now = (options.now ?? new Date()).toISOString();
  const file = generationFileName(newIndex);
  const absolutePath = join(options.employeeDir, file);
  if (existsSync(absolutePath)) {
    throw new RteamError("GENERATION_INVALID", `Refusing to overwrite existing generation ${absolutePath}`);
  }

  const header: SessionHeader = {
    type: "session",
    version: SESSION_VERSION,
    id: options.sessionId ?? randomUUID(),
    timestamp: now,
    cwd: inspection.header.cwd,
    parentSession: oldSessionPath,
  };

  let parentId: string | null = null;
  const output: SessionEntryLike[] = [];

  for (const entry of keptBefore) {
    if (isMetadataEntry(entry) || isSystemMessage(entry)) continue;
    entryId(entry, "retained entry");
    const copy = copyEntry(entry, parentId);
    output.push(copy);
    parentId = entryId(copy, "retained entry");
  }

  const retainedFirstId = output.length > 0 ? entryId(output[0] as SessionEntryLike, "retained entry") : undefined;
  const compactionCopy = copyEntry(compaction, parentId);
  delete compactionCopy.systemMessage;
  compactionCopy.firstKeptEntryId = retainedFirstId ?? compactionId;
  output.push(compactionCopy);
  parentId = compactionId;

  for (const entry of after) {
    if (isMetadataEntry(entry)) continue;
    const copy = copyEntry(entry, parentId);
    output.push(copy);
    parentId = entryId(copy, "post-compaction entry");
  }

  ensureDir(join(options.employeeDir, "sessions"));
  try {
    writeFileAtomicSync(
      absolutePath,
      [serializeSessionHeader(header), ...output.map((entry) => `${JSON.stringify(entry)}\n`)].join(""),
      { overwrite: false, mode: 0o600 },
    );
    const check = inspectSessionFile(absolutePath);
    if (check.compactionCount < 1) {
      throw new RteamError("GENERATION_INVALID", `Generated file has no compaction entry: ${absolutePath}`);
    }
  } catch (error) {
    try {
      rmSync(absolutePath, { force: true });
    } catch {
      // ignore cleanup
    }
    throw error;
  }

  return {
    record: {
      index: newIndex,
      file,
      status: "current",
      createdAt: now,
      parentFile: options.oldRecord.file,
      compactionId,
      reason: "compact",
    },
    absolutePath,
    header,
    compactionId,
  };
}

function findLastCompactionIndex(branch: SessionEntryLike[]): number {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    if (branch[index]?.type === "compaction") return index;
  }
  return -1;
}

/** Atomically archive the old generation and point employee.json at the new one. */
export function commitGeneration(
  workspaceRoot: string,
  employeeName: string,
  built: BuiltGeneration,
  options: CommitGenerationOptions = {},
): LoadedEmployee {
  const employee = loadEmployee(workspaceRoot, employeeName);
  const current = employee.metadata.generation;
  if (built.record.index !== current.current + 1) {
    throw new RteamError(
      "GENERATION_INVALID",
      `New generation index ${built.record.index} does not follow current ${current.current}`,
    );
  }
  const oldRecord = current.generations.find((record) => record.index === current.current);
  if (!oldRecord) {
    throw new RteamError("GENERATION_INVALID", `Current generation ${current.current} is not in metadata`);
  }
  if (built.record.parentFile !== oldRecord.file) {
    throw new RteamError(
      "GENERATION_INVALID",
      `New generation parent ${String(built.record.parentFile)} does not match current ${oldRecord.file}`,
    );
  }

  const now = (options.now ?? new Date()).toISOString();
  const generations = current.generations.map((record) =>
    record.index === oldRecord.index
      ? { ...record, status: "archived" as const, archivedAt: now }
      : record,
  );
  generations.push(built.record);

  const metadata: EmployeeMetadata = validateEmployeeMetadata({
    ...employee.metadata,
    updatedAt: now,
    generation: {
      current: built.record.index,
      currentFile: built.record.file,
      generations,
    },
  });

  try {
    writeJsonAtomicSync(employee.metadataPath, metadata, { overwrite: true, mode: 0o600 });
  } catch (error) {
    if (options.rollbackFileOnFailure !== false) {
      try {
        rmSync(built.absolutePath, { force: true });
      } catch {
        // ignore cleanup
      }
    }
    throw new RteamError(
      "GENERATION_INVALID",
      `Could not update generation pointer for "${employeeName}": ${asErrorMessage(error)}`,
      { cause: error },
    );
  }
  return loadEmployee(workspaceRoot, employeeName);
}

export function buildAndCommitGeneration(input: {
  workspaceRoot: string;
  employeeName: string;
  newIndex: number;
  now?: Date;
}): { built: BuiltGeneration; employee: LoadedEmployee } {
  const employee = loadEmployee(input.workspaceRoot, input.employeeName);
  const oldRecord = employee.metadata.generation.generations.find(
    (record) => record.index === employee.metadata.generation.current,
  );
  if (!oldRecord) throw new RteamError("GENERATION_INVALID", "Current generation metadata is missing");
  const now = input.now ?? new Date();
  const built = buildGenerationFromCompaction({
    employeeDir: employee.employeeDir,
    workspaceRoot: input.workspaceRoot,
    oldSessionPath: employee.currentGenerationPath,
    oldRecord,
    newIndex: input.newIndex,
    now,
  });
  const updated = commitGeneration(input.workspaceRoot, input.employeeName, built, { now });
  return { built, employee: updated };
}

/** Discover the next generation index from employee paths; helper for callers. */
export function nextGenerationIndexForEmployee(employee: LoadedEmployee): number {
  return employee.metadata.generation.current + 1;
}

/** Resolve the current session path without loading settings. */
export function currentSessionPath(workspaceRoot: string, employeeName: string): string {
  const paths = employeePaths(workspaceRoot, employeeName);
  const employee = loadEmployee(workspaceRoot, employeeName);
  return resolve(paths.employeeDir, employee.metadata.generation.currentFile);
}

export { validateGenerationIndex };
