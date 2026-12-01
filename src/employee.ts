import { existsSync, lstatSync, readdirSync, readlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  EMPLOYEE_FILE,
  EMPLOYEE_SCHEMA_VERSION,
  type EmployeeListEntry,
  type EmployeeMetadata,
  type EmployeePermissions,
  type EmployeeToolConfig,
  type GenerationInspection,
  type GenerationRecord,
  type LoadedEmployee,
  type ResourceInfo,
  type ToolAllowlistResult,
} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { companyPaths } from "./company.js";
import {
  isPlainObject,
  readJsonFile,
  readJsonIfExists,
  readTextFile,
  readTextFileIfExists,
  writeJsonAtomicSync,
} from "./fs-utils.js";
import { assertGenerationFile } from "./names.js";
import { validateEmployeeName } from "./names.js";
import { DEFAULT_PERMISSIONS, validatePermissions } from "./permissions.js";
import { validateToolConfig, computeToolAllowlist } from "./tools.js";
import { inspectGeneration, inspectSessionFile } from "./generation.js";
import { scanEmployeeCost, type EmployeeCostScan } from "./cost.js";

export interface EmployeePaths {
  workspaceRoot: string;
  companyDir: string;
  employeeDir: string;
  metadataPath: string;
  settingsPath: string;
  agentsPath: string;
  sessionsDir: string;
  skillsDir: string;
  extensionsDir: string;
}

export function employeePaths(workspaceRoot: string, name: string): EmployeePaths {
  const paths = companyPaths(workspaceRoot);
  const employeeDir = join(paths.employeesDir, validateEmployeeName(name));
  return {
    workspaceRoot: paths.workspaceRoot,
    companyDir: paths.companyDir,
    employeeDir,
    metadataPath: join(employeeDir, EMPLOYEE_FILE),
    settingsPath: join(employeeDir, "settings.json"),
    agentsPath: join(employeeDir, "AGENTS.md"),
    sessionsDir: join(employeeDir, "sessions"),
    skillsDir: join(employeeDir, "skills"),
    extensionsDir: join(employeeDir, "extensions"),
  };
}

function recordOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("EMPLOYEE_INVALID", `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function stringOf(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new RteamError("EMPLOYEE_INVALID", `${field} must be a string`);
  }
  return value;
}

function isoOf(value: unknown, field: string): string {
  const text = stringOf(value, field);
  if (Number.isNaN(Date.parse(text))) {
    throw new RteamError("EMPLOYEE_INVALID", `${field} must be an ISO timestamp`);
  }
  return text;
}

function booleanOf(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new RteamError("EMPLOYEE_INVALID", `${field} must be true or false`);
  }
  return value;
}

function validateGenerationRecord(value: unknown, field: string): GenerationRecord {
  const record = recordOf(value, field);
  const index = Number(record.index);
  if (!Number.isSafeInteger(index) || index < 1) {
    throw new RteamError("EMPLOYEE_INVALID", `${field}.index must be a positive integer`);
  }
  const file = assertGenerationFile(stringOf(record.file, `${field}.file`));
  const status = record.status;
  if (status !== "current" && status !== "archived") {
    throw new RteamError("EMPLOYEE_INVALID", `${field}.status must be current or archived`);
  }
  const reason = record.reason;
  if (reason !== "initial" && reason !== "compact" && reason !== "import" && reason !== "repair") {
    throw new RteamError("EMPLOYEE_INVALID", `${field}.reason is invalid`);
  }
  const parentFile = record.parentFile;
  if (parentFile !== undefined && parentFile !== null && typeof parentFile !== "string") {
    throw new RteamError("EMPLOYEE_INVALID", `${field}.parentFile must be a string or null`);
  }
  if (typeof parentFile === "string") assertGenerationFile(parentFile);
  const compactionId = record.compactionId;
  if (compactionId !== undefined && compactionId !== null && typeof compactionId !== "string") {
    throw new RteamError("EMPLOYEE_INVALID", `${field}.compactionId must be a string or null`);
  }
  return {
    index,
    file,
    status,
    createdAt: isoOf(record.createdAt, `${field}.createdAt`),
    ...(record.archivedAt === undefined ? {} : { archivedAt: isoOf(record.archivedAt, `${field}.archivedAt`) }),
    ...(parentFile === undefined ? {} : { parentFile: parentFile as string | null }),
    ...(compactionId === undefined ? {} : { compactionId: compactionId as string | null }),
    reason,
  };
}

export function validateEmployeeMetadata(value: unknown, expectedName?: string): EmployeeMetadata {
  const record = recordOf(value, EMPLOYEE_FILE);
  if (record.schemaVersion !== EMPLOYEE_SCHEMA_VERSION) {
    throw new RteamError(
      "EMPLOYEE_INVALID",
      `${EMPLOYEE_FILE}.schemaVersion must be ${EMPLOYEE_SCHEMA_VERSION}, got ${String(record.schemaVersion)}`,
    );
  }
  const name = validateEmployeeName(stringOf(record.name, `${EMPLOYEE_FILE}.name`));
  if (expectedName !== undefined && name !== expectedName) {
    throw new RteamError(
      "EMPLOYEE_INVALID",
      `${EMPLOYEE_FILE}.name "${name}" does not match employee directory "${expectedName}"`,
    );
  }

  const generationRecord = recordOf(record.generation, `${EMPLOYEE_FILE}.generation`);
  const current = Number(generationRecord.current);
  if (!Number.isSafeInteger(current) || current < 1) {
    throw new RteamError("EMPLOYEE_INVALID", `${EMPLOYEE_FILE}.generation.current must be a positive integer`);
  }
  const currentFile = assertGenerationFile(
    stringOf(generationRecord.currentFile, `${EMPLOYEE_FILE}.generation.currentFile`),
  );
  if (!Array.isArray(generationRecord.generations) || generationRecord.generations.length === 0) {
    throw new RteamError("EMPLOYEE_INVALID", `${EMPLOYEE_FILE}.generation.generations must be a non-empty array`);
  }
  const generations = generationRecord.generations.map((entry, index) =>
    validateGenerationRecord(entry, `${EMPLOYEE_FILE}.generation.generations[${index}]`),
  );
  const indexes = new Set<number>();
  const files = new Set<string>();
  for (const generation of generations) {
    if (indexes.has(generation.index)) {
      throw new RteamError("EMPLOYEE_INVALID", `Duplicate generation index ${generation.index}`);
    }
    if (files.has(generation.file)) {
      throw new RteamError("EMPLOYEE_INVALID", `Duplicate generation file ${generation.file}`);
    }
    indexes.add(generation.index);
    files.add(generation.file);
  }
  const currentRecord = generations.find((generation) => generation.index === current);
  if (!currentRecord) {
    throw new RteamError("EMPLOYEE_INVALID", `Current generation ${current} is not in generations`);
  }
  if (currentRecord.file !== currentFile) {
    throw new RteamError(
      "EMPLOYEE_INVALID",
      `generation.currentFile (${currentFile}) does not match generation ${current} (${currentRecord.file})`,
    );
  }
  if (currentRecord.status !== "current") {
    throw new RteamError("EMPLOYEE_INVALID", `Current generation ${current} must have status "current"`);
  }
  for (const generation of generations) {
    if (generation.index !== current && generation.status !== "archived") {
      throw new RteamError(
        "EMPLOYEE_INVALID",
        `Generation ${generation.index} is not current but has status "${generation.status}"`,
      );
    }
  }

  const permissions = validatePermissions(record.permissions);
  const tools = validateToolConfig(record.tools);
  const runtime = record.runtime === undefined ? undefined : validateRuntime(record.runtime);
  const firedAt = record.firedAt === undefined || record.firedAt === null
    ? record.firedAt
    : isoOf(record.firedAt, `${EMPLOYEE_FILE}.firedAt`);

  return {
    schemaVersion: EMPLOYEE_SCHEMA_VERSION,
    name,
    description: stringOf(record.description, `${EMPLOYEE_FILE}.description`),
    createdAt: isoOf(record.createdAt, `${EMPLOYEE_FILE}.createdAt`),
    updatedAt: isoOf(record.updatedAt, `${EMPLOYEE_FILE}.updatedAt`),
    active: booleanOf(record.active, `${EMPLOYEE_FILE}.active`),
    ...(firedAt === undefined ? {} : { firedAt }),
    generation: { current, currentFile, generations },
    permissions,
    tools,
    ...(runtime === undefined ? {} : { runtime }),
  };
}

function validateRuntime(value: unknown): NonNullable<EmployeeMetadata["runtime"]> {
  const record = recordOf(value, `${EMPLOYEE_FILE}.runtime`);
  const lastActiveAt = record.lastActiveAt;
  if (lastActiveAt !== undefined && lastActiveAt !== null && typeof lastActiveAt !== "string") {
    throw new RteamError("EMPLOYEE_INVALID", `${EMPLOYEE_FILE}.runtime.lastActiveAt must be a string or null`);
  }
  if (typeof lastActiveAt === "string" && Number.isNaN(Date.parse(lastActiveAt))) {
    throw new RteamError("EMPLOYEE_INVALID", `${EMPLOYEE_FILE}.runtime.lastActiveAt must be an ISO timestamp`);
  }
  const lastError = record.lastError;
  if (lastError !== undefined && lastError !== null) {
    const errorRecord = recordOf(lastError, `${EMPLOYEE_FILE}.runtime.lastError`);
    return {
      ...(lastActiveAt === undefined ? {} : { lastActiveAt: lastActiveAt as string | null }),
      lastError: {
        message: stringOf(errorRecord.message, `${EMPLOYEE_FILE}.runtime.lastError.message`),
        at: isoOf(errorRecord.at, `${EMPLOYEE_FILE}.runtime.lastError.at`),
      },
    };
  }
  return { ...(lastActiveAt === undefined ? {} : { lastActiveAt: lastActiveAt as string | null }) };
}

/**
 * Read only the permission block of an employee's `employee.json`.
 *
 * This is what the tool-call guard uses, so it deliberately avoids
 * `loadEmployee`: that path validates settings and generations and can even
 * repair a broken profile, and a tool call must never trigger writes or throw
 * while it is being authorized. Any problem (missing file, invalid JSON, bad
 * permission value, invalid name) falls back to `DEFAULT_PERMISSIONS`, where
 * `manage` is off — the guard fails closed.
 */
export function readEmployeePermissions(workspaceRoot: string, name: string): EmployeePermissions {
  try {
    const paths = employeePaths(workspaceRoot, name);
    const raw = readJsonIfExists(paths.metadataPath);
    if (!isPlainObject(raw)) return { ...DEFAULT_PERMISSIONS };
    const permissions = raw.permissions;
    if (!isPlainObject(permissions)) return { ...DEFAULT_PERMISSIONS };
    return validatePermissions(permissions);
  } catch {
    return { ...DEFAULT_PERMISSIONS };
  }
}

export function readEmployeeMetadata(employeeDir: string, expectedName?: string): EmployeeMetadata {
  const metadataPath = join(employeeDir, EMPLOYEE_FILE);
  if (!existsSync(metadataPath)) {
    throw new RteamError("EMPLOYEE_NOT_FOUND", `No ${EMPLOYEE_FILE} in ${employeeDir}`, {
      hint: "The employee profile is incomplete; re-run recruit or restore the file.",
    });
  }
  return validateEmployeeMetadata(readJsonFile(metadataPath), expectedName);
}

function validateSettings(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("INVALID_SETTINGS", `${path} must contain a JSON object`);
  }
  return value as Record<string, unknown>;
}

interface CurrentGenerationRecovery {
  metadata: EmployeeMetadata;
  message: string;
}

/**
 * If employee.json points at a missing or invalid generation, move the
 * current pointer back to the newest usable generation. The broken record is
 * retained as archived so its file can be restored later. This prevents a
 * crash between generation-file creation and pointer update from bricking the
 * employee.
 */
function recoverCurrentGeneration(
  paths: EmployeePaths,
  metadata: EmployeeMetadata,
): CurrentGenerationRecovery | undefined {
  const current = metadata.generation.current;
  const currentRecord = metadata.generation.generations.find((record) => record.index === current);
  if (!currentRecord) return undefined;
  const currentPath = resolve(paths.employeeDir, currentRecord.file);
  if (existsSync(currentPath)) return undefined;

  const candidates = [...metadata.generation.generations]
    .filter((record) => record.index !== current)
    .sort((left, right) => right.index - left.index);
  const fallback = candidates.find((record) => {
    const inspection = inspectGeneration(paths.employeeDir, record);
    return inspection.exists && inspection.valid;
  });
  if (!fallback) {
    throw new RteamError(
      "GENERATION_MISSING",
      `Current generation file is missing or invalid: ${currentPath}`,
      { hint: "No other valid generation is available; restore a session file or repair employee.json." },
    );
  }

  const now = new Date().toISOString();
  const message =
    `Current generation ${current} (${currentRecord.file}) is missing or invalid; ` +
    `fell back to generation ${fallback.index} (${fallback.file})`;
  const generations = metadata.generation.generations.map((record) => {
    if (record.index === current) return { ...record, status: "archived" as const, archivedAt: now };
    if (record.index === fallback.index) {
      const currentRecordCopy = { ...record, status: "current" as const };
      delete currentRecordCopy.archivedAt;
      return currentRecordCopy;
    }
    return record;
  });
  const updated = validateEmployeeMetadata({
    ...metadata,
    updatedAt: now,
    generation: {
      current: fallback.index,
      currentFile: fallback.file,
      generations,
    },
    runtime: {
      ...(metadata.runtime ?? {}),
      lastError: { message, at: now },
    },
  });
  try {
    writeJsonAtomicSync(paths.metadataPath, updated, { overwrite: true, mode: 0o600 });
  } catch (error) {
    throw new RteamError(
      "GENERATION_INVALID",
      `Could not repair current generation pointer for ${paths.employeeDir}: ${asErrorMessage(error)}`,
      { cause: error },
    );
  }
  return { metadata: updated, message };
}

export function loadEmployee(workspaceRoot: string, name: string): LoadedEmployee {
  const paths = employeePaths(workspaceRoot, name);
  if (!existsSync(paths.employeeDir)) {
    throw new RteamError("EMPLOYEE_NOT_FOUND", `Employee "${name}" does not exist`, {
      hint: "Use `rteam list` to see employees.",
    });
  }
  let metadata = readEmployeeMetadata(paths.employeeDir, paths.employeeDir.split(/[\\/]/).pop());
  const recovery = recoverCurrentGeneration(paths, metadata);
  const recoveryWarning = recovery?.message;
  if (recovery) metadata = recovery.metadata;
  const settings = existsSync(paths.settingsPath)
    ? validateSettings(readJsonFile(paths.settingsPath), paths.settingsPath)
    : {};
  const currentGenerationPath = resolve(paths.employeeDir, metadata.generation.currentFile);
  if (!existsSync(currentGenerationPath)) {
    throw new RteamError(
      "GENERATION_MISSING",
      `Current generation file is missing: ${currentGenerationPath}`,
      { hint: "Restore it or repair employee.json to point at an existing generation." },
    );
  }
  const warnings = [];
  if (recoveryWarning !== undefined) {
    warnings.push({
      severity: "warning" as const,
      code: "generation-fallback",
      message: recoveryWarning,
    });
  }
  if (!existsSync(paths.agentsPath)) {
    warnings.push({
      severity: "warning" as const,
      code: "agents-missing",
      message: `${paths.agentsPath} is missing; the employee will have no profile instructions`,
    });
  }
  return {
    workspaceRoot: paths.workspaceRoot,
    companyDir: paths.companyDir,
    employeeDir: paths.employeeDir,
    metadataPath: paths.metadataPath,
    settingsPath: paths.settingsPath,
    agentsPath: paths.agentsPath,
    currentGenerationPath,
    metadata,
    settings,
    warnings,
  };
}

export function listEmployeeNames(workspaceRoot: string): string[] {
  const paths = companyPaths(workspaceRoot);
  if (!existsSync(paths.employeesDir)) return [];
  return readdirSync(paths.employeesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .filter((name) => /^[a-z][a-z0-9_-]{0,31}$/.test(name))
    .sort();
}

export function listEmployees(workspaceRoot: string): EmployeeListEntry[] {
  return listEmployeeNames(workspaceRoot).map((name) => {
    try {
      return { name, employee: loadEmployee(workspaceRoot, name) };
    } catch (error) {
      return { name, error: asErrorMessage(error) };
    }
  });
}

export function getEmployeeHistory(workspaceRoot: string, name: string): GenerationInspection[] {
  const paths = employeePaths(workspaceRoot, name);
  if (!existsSync(paths.employeeDir)) {
    throw new RteamError("EMPLOYEE_NOT_FOUND", `Employee "${name}" does not exist`);
  }
  const metadata = readEmployeeMetadata(paths.employeeDir, name);
  return metadata.generation.generations.map((record) => inspectGeneration(paths.employeeDir, record));
}

export function describeResource(employeeDir: string, name: "auth.json" | "models.json"): ResourceInfo {
  const path = join(employeeDir, name);
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      let target: string | undefined;
      try {
        target = readlinkSync(path);
      } catch {
        target = undefined;
      }
      return { name, exists: true, kind: "symlink", ...(target === undefined ? {} : { target }) };
    }
    if (stat.isFile()) return { name, exists: true, kind: "file" };
    return { name, exists: true, kind: "other" };
  } catch {
    return { name, exists: false, kind: "missing" };
  }
}

export interface EmployeeDetails {
  employee: LoadedEmployee;
  allowlist: ToolAllowlistResult;
  resources: ResourceInfo[];
  currentGeneration: GenerationInspection;
  generationCount: number;
  sessionEntryCount: number;
  /** Deduplicated cost across every recorded generation (see src/cost.ts). */
  costScan: EmployeeCostScan;
}

export function getEmployeeDetails(workspaceRoot: string, name: string): EmployeeDetails {
  const employee = loadEmployee(workspaceRoot, name);
  const allowlist = computeToolAllowlist({
    settings: employee.settings,
    employeeTools: employee.metadata.tools,
  });
  const currentRecord = employee.metadata.generation.generations.find(
    (generation) => generation.index === employee.metadata.generation.current,
  );
  const currentGeneration = currentRecord
    ? inspectGeneration(employee.employeeDir, currentRecord)
    : {
        record: {
          index: employee.metadata.generation.current,
          file: employee.metadata.generation.currentFile,
          status: "current" as const,
          createdAt: employee.metadata.createdAt,
          reason: "initial" as const,
        },
        absolutePath: employee.currentGenerationPath,
        exists: false,
        size: 0,
        valid: false,
        entryCount: 0,
        compactionCount: 0,
        error: "current generation record missing",
      };
  const session = currentGeneration.valid ? inspectSessionFile(employee.currentGenerationPath) : undefined;
  const resources = [
    describeResource(employee.employeeDir, "auth.json"),
    describeResource(employee.employeeDir, "models.json"),
  ];
  return {
    employee,
    allowlist,
    resources,
    currentGeneration,
    generationCount: employee.metadata.generation.generations.length,
    sessionEntryCount: session?.entries.length ?? currentGeneration.entryCount,
    // Never fatal: a broken generation only adds warnings.
    costScan: scanEmployeeCost(employee),
  };
}

export function readAgentsFile(employeeDir: string): string | undefined {
  return readTextFileIfExists(join(employeeDir, "AGENTS.md"));
}

export function readAgentsFileOrThrow(employeeDir: string): string {
  return readTextFile(join(employeeDir, "AGENTS.md"));
}

// Re-exported for callers that need the normalized permissions without loading settings.
export function permissionsOf(metadata: EmployeeMetadata): EmployeePermissions {
  return metadata.permissions;
}

export function toolsOf(metadata: EmployeeMetadata): EmployeeToolConfig {
  return metadata.tools;
}
