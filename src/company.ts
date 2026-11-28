import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import {
  COMPANY_DIR_NAME,
  COMPANY_FILE,
  COMPANY_SCHEMA_VERSION,
  type CompanyMetadata,
  type InitCompanyResult,
} from "./types.js";
import { RteamError } from "./errors.js";
import { ensureDir, readJsonFile, writeJsonAtomicSync } from "./fs-utils.js";

export interface CompanyPaths {
  workspaceRoot: string;
  companyDir: string;
  companyFile: string;
  employeesDir: string;
}

export function companyPaths(workspaceRoot: string): CompanyPaths {
  const root = resolve(workspaceRoot);
  const companyDir = join(root, COMPANY_DIR_NAME);
  return {
    workspaceRoot: root,
    companyDir,
    companyFile: join(companyDir, COMPANY_FILE),
    employeesDir: join(companyDir, "employees"),
  };
}

function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isInitialized(companyDir: string): boolean {
  return existsSync(join(companyDir, COMPANY_FILE));
}

/**
 * Walk from startDir to the filesystem root and return the workspace containing
 * an initialized .rteam directory. A .rteam directory without company.json is
 * treated as a broken company rather than silently skipping a level.
 */
export function findCompanyRoot(startDir: string = process.cwd()): CompanyPaths {
  let current = resolve(startDir);
  if (!isDirectory(current)) current = dirname(current);

  for (;;) {
    const candidate = join(current, COMPANY_DIR_NAME);
    if (existsSync(candidate)) {
      if (!isDirectory(candidate)) {
        throw new RteamError(
          "COMPANY_INVALID",
          `${candidate} exists but is not a directory`,
          { hint: "Remove or rename it, then run `rteam init`." },
        );
      }
      if (!isInitialized(candidate)) {
        throw new RteamError(
          "COMPANY_NOT_INITIALIZED",
          `${candidate} exists but is missing ${COMPANY_FILE}`,
          { hint: "Remove the empty directory or run `rteam init` in this workspace." },
        );
      }
      validateCompanyMetadata(readJsonFile(join(candidate, COMPANY_FILE)), join(candidate, COMPANY_FILE));
      return companyPaths(current);
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  throw new RteamError(
    "COMPANY_NOT_FOUND",
    "No rteam company found in this workspace or any parent directory",
    { hint: "Run `rteam init` in the workspace root." },
  );
}

export function discoverOrThrow(startDir: string = process.cwd()): CompanyPaths {
  return findCompanyRoot(startDir);
}

export function validateCompanyMetadata(value: unknown, source = "company.json"): CompanyMetadata {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("COMPANY_INVALID", `${source} must contain a JSON object`);
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== COMPANY_SCHEMA_VERSION) {
    throw new RteamError(
      "COMPANY_INVALID",
      `${source} has unsupported schemaVersion ${String(record.schemaVersion)}; expected ${COMPANY_SCHEMA_VERSION}`,
    );
  }
  for (const field of ["createdAt", "updatedAt"] as const) {
    if (typeof record[field] !== "string" || Number.isNaN(Date.parse(record[field]))) {
      throw new RteamError("COMPANY_INVALID", `${source}.${field} must be an ISO timestamp`);
    }
  }
  return {
    schemaVersion: COMPANY_SCHEMA_VERSION,
    createdAt: record.createdAt as string,
    updatedAt: record.updatedAt as string,
  };
}

export function loadCompany(workspaceRoot: string): CompanyMetadata {
  const paths = companyPaths(workspaceRoot);
  if (!existsSync(paths.companyFile)) {
    throw new RteamError(
      "COMPANY_NOT_INITIALIZED",
      `No ${COMPANY_FILE} at ${paths.companyDir}`,
      { hint: "Run `rteam init`." },
    );
  }
  return validateCompanyMetadata(readJsonFile(paths.companyFile), paths.companyFile);
}

export function readCompanyAt(companyDir: string): CompanyMetadata {
  return validateCompanyMetadata(readJsonFile(join(companyDir, COMPANY_FILE)), join(companyDir, COMPANY_FILE));
}

export interface InitCompanyOptions {
  /** Defaults to process.cwd(). */
  workspaceRoot?: string;
  /** Timestamp override for deterministic tests. */
  now?: Date;
}

/**
 * Create .rteam/company.json and the employees directory.
 *
 * Existing initialized companies are rejected rather than silently overwritten.
 * An empty .rteam directory is accepted for convenience after an interrupted
 * init; a non-empty directory without company.json is rejected.
 */
export function initCompany(options: InitCompanyOptions = {}): InitCompanyResult {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
  const paths = companyPaths(workspaceRoot);
  const now = (options.now ?? new Date()).toISOString();

  if (existsSync(paths.companyDir)) {
    if (!isDirectory(paths.companyDir)) {
      throw new RteamError("COMPANY_INVALID", `${paths.companyDir} exists but is not a directory`);
    }
    if (isInitialized(paths.companyDir)) {
      throw new RteamError(
        "COMPANY_ALREADY_INITIALIZED",
        `rteam company already initialized at ${paths.companyDir}`,
        { hint: "Use `rteam list` or remove .rteam manually if you really want to start over." },
      );
    }
    if (readdirSync(paths.companyDir).length > 0) {
      throw new RteamError(
        "COMPANY_NOT_INITIALIZED",
        `${paths.companyDir} exists but is not an initialized company and is not empty`,
        { hint: "Remove .rteam manually if it is safe to do so." },
      );
    }
    // An empty .rteam directory is safe to replace atomically.
    rmdirSync(paths.companyDir);
  }

  const tmp = join(workspaceRoot, `.rteam.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    mkdirSync(tmp, { recursive: false });
    ensureDir(join(tmp, "employees"));
    const metadata: CompanyMetadata = {
      schemaVersion: COMPANY_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
    };
    writeJsonAtomicSync(join(tmp, COMPANY_FILE), metadata, { overwrite: false });
    renameSync(tmp, paths.companyDir);
    return { workspaceRoot, companyDir: paths.companyDir, metadata, created: true };
  } catch (error) {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // best effort
    }
    throw error;
  }
}

/** Idempotent initialization used by tests and future `rteam init --yes`. */
export function ensureCompany(options: InitCompanyOptions = {}): InitCompanyResult {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
  const paths = companyPaths(workspaceRoot);
  if (existsSync(paths.companyFile)) {
    return {
      workspaceRoot,
      companyDir: paths.companyDir,
      metadata: loadCompany(workspaceRoot),
      created: false,
    };
  }
  return initCompany(options);
}
