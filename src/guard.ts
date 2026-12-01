import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { COMPANY_DIR_NAME } from "./types.js";
import { relativeInside } from "./fs-utils.js";

export interface PathGuardOptions {
  workspaceRoot?: string;
  companyDir?: string;
  cwd?: string;
  /**
   * True when the calling employee has the `manage` permission.
   *
   * `.rteam/` then behaves like any other directory for `write`/`edit` (the
   * caller is allowed to administer the company), and the best-effort bash
   * heuristic is skipped as well — it only exists to protect `.rteam/` from
   * employees that may not change it. Nothing outside `.rteam/` changes: the
   * guard never restricted those paths, and the manage allowance is not a
   * sandbox escape hatch (paths are still resolved through `realResolve`, so a
   * symlink or `..` is classified by its real target).
   */
  allowCompanyWrite?: boolean;
}

export interface ToolCallBlock {
  block: true;
  reason: string;
}

const PROTECTED_TOOL_NAMES = new Set(["write", "edit"]);

/**
 * Best-effort bash heuristic. Shell execution cannot be reliably sandboxed by
 * inspecting a command string, so this only catches obvious direct writes to
 * .rteam. Scripts, base64, symlinks, and child processes can bypass it.
 */
const BASH_WRITE_COMMAND_RE =
  /(^|[;&|]\s*)(?:rm|mv|cp|touch|mkdir|truncate|dd|tee|chmod|chown|ln|sed\s+-i|perl\s+-i)\b/i;
const BASH_REDIRECT_TO_COMPANY_RE =
  /(?:^|[^>])>{1,2}\s*[^\s;&|]*\.rteam(?:[\\/]|\s|$)/i;
const BASH_COMPANY_REDIRECT_RE = /\.rteam[^\s;&|]*\s*>{1,2}/i;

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
  // The message stays byte-identical to earlier releases: scripts and tests match
  // it, and the permission requirement is explained in the employee's AGENTS.md
  // and in the README instead of being appended here.
  return `BLOCKED: ${toolName} may not write inside ${COMPANY_DIR_NAME} (${targetPath})`;
}

/**
 * Hook helper for write/edit. bash is covered separately by a best-effort
 * heuristic in checkProtectedBash; neither is a security boundary.
 */
export function checkProtectedWrite(
  toolName: string,
  input: unknown,
  options: PathGuardOptions = {},
): ToolCallBlock | undefined {
  if (!PROTECTED_TOOL_NAMES.has(toolName)) return undefined;
  // A `manage` employee administers `.rteam/`, so the write is allowed.
  if (options.allowCompanyWrite === true) return undefined;
  if (typeof input !== "object" || input === null) return undefined;
  const target = (input as { path?: unknown }).path;
  const rawPath = target ?? (input as { file_path?: unknown }).file_path;
  if (typeof rawPath !== "string" || rawPath.length === 0) return undefined;
  // Pi strips a leading @ for built-in path tools; mirror it before resolving.
  const pathValue = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  if (!isProtectedCompanyPath(pathValue, options)) return undefined;
  return { block: true, reason: protectedPathReason(toolName, pathValue) };
}

/**
 * Heuristic bash guard. It blocks only commands that both mention .rteam and
 * look like a direct write/mutation. This is intentionally conservative about
 * false positives, not a security boundary.
 */
export function checkProtectedBash(
  input: unknown,
  options: PathGuardOptions = {},
): ToolCallBlock | undefined {
  // A `manage` employee may change `.rteam/`, so the heuristic has nothing to
  // protect here. It is only ever applied to callers that may not write.
  if (options.allowCompanyWrite === true) return undefined;
  if (typeof input !== "object" || input === null) return undefined;
  const command = (input as { command?: unknown }).command;
  if (typeof command !== "string" || !command.includes(".rteam")) return undefined;
  const looksLikeWrite =
    BASH_WRITE_COMMAND_RE.test(command) ||
    BASH_REDIRECT_TO_COMPANY_RE.test(command) ||
    BASH_COMPANY_REDIRECT_RE.test(command);
  if (!looksLikeWrite) return undefined;
  return {
    block: true,
    reason:
      "BLOCKED: bash may not modify .rteam (best-effort heuristic; shell execution cannot be fully sandboxed)",
  };
}

/** Path guard entry point used by the rteam-agent extension. */
export function checkProtectedToolCall(
  toolName: string,
  input: unknown,
  options: PathGuardOptions = {},
): ToolCallBlock | undefined {
  if (toolName === "bash") return checkProtectedBash(input, options);
  return checkProtectedWrite(toolName, input, options);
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
