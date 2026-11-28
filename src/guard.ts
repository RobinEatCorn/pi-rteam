import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { COMPANY_DIR_NAME } from "./types.js";
import { relativeInside } from "./fs-utils.js";

export interface PathGuardOptions {
  workspaceRoot?: string;
  companyDir?: string;
  cwd?: string;
}

export interface ToolCallBlock {
  block: true;
  reason: string;
}

const PROTECTED_TOOL_NAMES = new Set(["write", "edit"]);

/**
 * Resolve a possibly non-existent path through the nearest existing ancestor.
 * This defeats symlink bypasses such as workspace/company-link -> .rteam.
 */
export function realResolve(targetPath: string, cwd = process.cwd()): string {
  if (targetPath.includes("\0")) {
    throw new Error("Path contains a NUL byte");
  }
  const absolute = resolve(cwd, targetPath);
  let existing = absolute;
  const suffix: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    suffix.unshift(basename(existing));
    existing = parent;
  }
  let real = resolve(existing);
  try {
    real = realpathSync.native(existing);
  } catch {
    // Keep the lexical absolute path when the ancestor cannot be resolved.
  }
  for (const part of suffix) real = join(real, part);
  return resolve(real);
}

export function isInsidePath(parent: string, child: string): boolean {
  return relativeInside(parent, child) !== undefined;
}

export function isProtectedCompanyPath(targetPath: string, options: PathGuardOptions = {}): boolean {
  const cwd = options.cwd ?? options.workspaceRoot ?? process.cwd();
  const workspaceRoot = resolve(options.workspaceRoot ?? cwd);
  const companyDir = options.companyDir ?? join(workspaceRoot, COMPANY_DIR_NAME);
  const realCompany = realResolve(companyDir, workspaceRoot);
  const realTarget = realResolve(targetPath, cwd);
  return isInsidePath(realCompany, realTarget);
}

export function protectedPathReason(toolName: string, targetPath: string): string {
  return `BLOCKED: ${toolName} may not write inside ${COMPANY_DIR_NAME} (${targetPath})`;
}

/**
 * Hook helper for the rteam-agent extension. Only write/edit are guarded;
 * bash cannot be reliably constrained (documented limitation).
 */
export function checkProtectedWrite(
  toolName: string,
  input: unknown,
  options: PathGuardOptions = {},
): ToolCallBlock | undefined {
  if (!PROTECTED_TOOL_NAMES.has(toolName)) return undefined;
  if (typeof input !== "object" || input === null) return undefined;
  const target = (input as { path?: unknown }).path;
  if (typeof target !== "string" || target.length === 0) return undefined;
  if (!isProtectedCompanyPath(target, options)) return undefined;
  return { block: true, reason: protectedPathReason(toolName, target) };
}

export function assertNotProtectedPath(
  toolName: string,
  targetPath: string,
  options: PathGuardOptions = {},
): void {
  if (isProtectedCompanyPath(targetPath, options)) {
    throw new Error(protectedPathReason(toolName, targetPath));
  }
}
