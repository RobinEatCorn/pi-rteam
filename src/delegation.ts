import { RteamError } from "./errors.js";
import { DEFAULT_EMPLOYEE_NAME_RE } from "./types.js";

/**
 * Delegation-chain guard.
 *
 * Parallel delegation makes A -> B -> A deadlocks reachable: A keeps its own
 * employee lock for the whole task, so B delegating back to A waits on a lock
 * that cannot be released until B returns. The chain is passed to child
 * processes as `RTEAM_DELEGATION_CHAIN` (ancestors only, current employee
 * appended in-process) and enforced before a delegation starts.
 */
export const DELEGATION_CHAIN_ENV = "RTEAM_DELEGATION_CHAIN";

/** Maximum number of employees in one delegation path, including the caller. */
export const MAX_DELEGATION_DEPTH = 3;

export interface DelegationChainParse {
  ok: boolean;
  /** Valid ancestor names, in order from the outermost caller inwards. */
  ancestors: string[];
  /** Entries that failed validation; non-empty means `ok === false`. */
  invalid: string[];
}

/**
 * Parse `RTEAM_DELEGATION_CHAIN`.
 *
 * Only valid employee names are accepted. A damaged or unknown entry makes the
 * whole chain unusable: callers must fail closed (`DELEGATION_CHAIN_INVALID`)
 * rather than drop entries, because dropping would *shorten* the path and
 * loosen the cycle/depth checks.
 */
export function parseDelegationChain(raw: string | undefined): DelegationChainParse {
  if (raw === undefined || raw.trim().length === 0) return { ok: true, ancestors: [], invalid: [] };
  const parts = raw.split(",");
  const ancestors: string[] = [];
  const invalid: string[] = [];
  for (const part of parts) {
    const name = part.trim();
    if (name.length === 0 || !DEFAULT_EMPLOYEE_NAME_RE.test(name)) {
      invalid.push(part);
      continue;
    }
    ancestors.push(name);
  }
  return { ok: invalid.length === 0, ancestors, invalid };
}

/**
 * Path of employees that led to `employee`, including `employee` itself.
 * A CLI-launched run has no ancestors, so its path is `[employee]` (depth 1).
 */
export function delegationPath(ancestors: readonly string[], employee: string): string[] {
  return [...ancestors, employee];
}

/**
 * Validate a delegation from `currentPath` to `targets`.
 *
 * Throws on a cycle or when the chain is already at the depth limit; the caller
 * passes `currentPath` (not the extended path) to the child so the child can
 * append its own identity.
 */
export function assertDelegationAllowed(
  currentPath: readonly string[],
  targets: readonly string[],
): void {
  if (currentPath.length >= MAX_DELEGATION_DEPTH) {
    throw new RteamError(
      "DELEGATION_DEPTH_EXCEEDED",
      `Delegation depth limit reached (${MAX_DELEGATION_DEPTH}): ${currentPath.join(" -> ")}`,
      {
        hint: "Complete the work in this session, or ask the caller to delegate directly to the target.",
      },
    );
  }
  for (const target of targets) {
    if (currentPath.includes(target)) {
      throw new RteamError(
        "DELEGATION_CYCLE",
        `Delegation cycle detected: ${[...currentPath, target].join(" -> ")}`,
        { hint: "Delegate to an employee that is not already in the current delegation path." },
      );
    }
  }
}

/** Read and validate the chain from an environment bag (normally `process.env`). */
export function readDelegationPath(
  env: NodeJS.ProcessEnv,
  employee: string,
): string[] {
  const parsed = parseDelegationChain(env[DELEGATION_CHAIN_ENV]);
  if (!parsed.ok) {
    throw new RteamError(
      "DELEGATION_CHAIN_INVALID",
      `Invalid ${DELEGATION_CHAIN_ENV} entry: ${JSON.stringify(parsed.invalid.join(","))}`,
      { hint: "Unset the variable; rteam sets it automatically for delegated runs." },
    );
  }
  return delegationPath(parsed.ancestors, employee);
}
