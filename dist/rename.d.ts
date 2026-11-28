import type { Diagnostic } from "./types.js";
export interface RenameEmployeeInput {
    /** New employee name. The old name is released and never kept as an alias. */
    newName: string;
    now?: Date;
}
export interface RenameEmployeeResult {
    oldName: string;
    newName: string;
    /** New employee directory (the returned identity of the renamed employee). */
    employeeDir: string;
    active: boolean;
    generations: number;
    changed: string[];
    warnings: Diagnostic[];
}
/**
 * Hard rename of an employee directory.
 *
 * The caller **must** already hold the company mutation lock and the old
 * employee's lock (see `renameEmployeeLocked` in `management.ts`). Everything
 * here is a filesystem transaction:
 *
 *   move directory -> write the pre-rendered metadata -> rewrite the generated
 *   wrapper extension -> (after success) drop the stale chat overlay
 *
 * Any failure after the move is rolled back by moving the directory back and
 * restoring the captured metadata/extension bytes. If the rollback itself fails
 * the employee is unusable under either name, so the error says exactly what to
 * repair manually instead of pretending the rename succeeded.
 */
export declare function renameEmployee(workspaceRoot: string, oldName: string, input: RenameEmployeeInput): RenameEmployeeResult;
/**
 * Post-release check for the abandoned old lock scope.
 *
 * Must run **after** the rename released its own employee lock: while the
 * transaction holds it, `held`/`queued` would describe the renamer itself.
 * Anything still there is a real waiter that queued during the rename; it will
 * acquire the lock and then fail with `EMPLOYEE_NOT_FOUND`.
 */
export declare function describeAbandonedLockScope(companyDir: string, oldName: string): Diagnostic | undefined;
/**
 * Move the directory back and restore the captured metadata/extension bytes.
 * Returns a message when the rollback itself failed.
 *
 * Exported for tests: `renameEmployee` is the only production caller.
 */
export declare function rollbackRename(input: {
    workspaceRoot: string;
    fromName: string;
    toName: string;
    oldMetadataBytes: Buffer;
    oldExtensionBytes: Buffer | undefined;
}): string | undefined;
//# sourceMappingURL=rename.d.ts.map