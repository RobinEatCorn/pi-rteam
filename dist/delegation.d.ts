/**
 * Delegation-chain guard.
 *
 * Parallel delegation makes A -> B -> A deadlocks reachable: A keeps its own
 * employee lock for the whole task, so B delegating back to A waits on a lock
 * that cannot be released until B returns. The chain is passed to child
 * processes as `RTEAM_DELEGATION_CHAIN` (ancestors only, current employee
 * appended in-process) and enforced before a delegation starts.
 */
export declare const DELEGATION_CHAIN_ENV = "RTEAM_DELEGATION_CHAIN";
/** Maximum number of employees in one delegation path, including the caller. */
export declare const MAX_DELEGATION_DEPTH = 3;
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
export declare function parseDelegationChain(raw: string | undefined): DelegationChainParse;
/**
 * Path of employees that led to `employee`, including `employee` itself.
 * A CLI-launched run has no ancestors, so its path is `[employee]` (depth 1).
 */
export declare function delegationPath(ancestors: readonly string[], employee: string): string[];
/**
 * Validate a delegation from `currentPath` to `targets`.
 *
 * Throws on a cycle or when the chain is already at the depth limit; the caller
 * passes `currentPath` (not the extended path) to the child so the child can
 * append its own identity.
 */
export declare function assertDelegationAllowed(currentPath: readonly string[], targets: readonly string[]): void;
/** Read and validate the chain from an environment bag (normally `process.env`). */
export declare function readDelegationPath(env: NodeJS.ProcessEnv, employee: string): string[];
//# sourceMappingURL=delegation.d.ts.map