import type { CloneEmployeeInput, CloneEmployeeResult } from "./types.js";
/**
 * Settings keys that describe *this host* rather than the employee's behaviour.
 *
 * They are dropped from a clone because they either record local runtime state
 * (`lastChangelogVersion`), point at host directories (`sessionDir`) or carry a
 * machine-specific decision/path list that must be re-made by the operator on
 * this host (`defaultProjectTrust`, `packages`, `extensions`, `skills`,
 * `prompts`, `themes`, `keybindings`, `telemetry`).
 */
export declare const NON_PORTABLE_SETTING_KEYS: readonly string[];
/**
 * Clone an employee profile.
 *
 * The clone is built from the source's *configuration* only: metadata is
 * regenerated (new name, new timestamps, generation 1, empty session), the
 * generated extension wrapper is rewritten for the new identity, and the
 * session history, credentials, caches and trust decisions of the source are
 * never copied.
 *
 * The caller **must** already hold the company lock and the source employee's
 * lock (`cloneEmployeeLocked` in `management.ts` does that), because the source
 * is read as a snapshot.
 */
export declare function cloneEmployee(workspaceRoot: string, sourceName: string, input: CloneEmployeeInput): CloneEmployeeResult;
/** Exported for tests: the staging prefix is never listed as an employee. */
export declare const CLONE_STAGING_PREFIX = ".clone-";
//# sourceMappingURL=clone.d.ts.map