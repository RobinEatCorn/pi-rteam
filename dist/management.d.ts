import { type RenameEmployeeResult } from "./rename.js";
import type { CloneEmployeeInput, CloneEmployeeResult, FireEmployeeInput, FireEmployeeResult, RecruitEmployeeInput, RecruitEmployeeResult, UpdateEmployeeInput, UpdateEmployeeResult } from "./types.js";
/**
 * Company-level mutation (recruit/update/fire) lock policy.
 *
 * Management operations stay globally serialized while `delegate` runs in
 * parallel across employees. A management call that cannot get the locks within
 * the timeout fails with `LOCK_TIMEOUT` instead of queueing forever behind a
 * long-running task.
 */
export declare const DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS = 30000;
export interface ManagementLockOptions {
    /** Lock wait budget. `undefined` uses {@link DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS}. */
    lockTimeoutMs?: number;
    /** Called once after waiting for a while, for user-facing notices. */
    onWait?: (elapsedMs: number) => void;
    signal?: AbortSignal;
}
export interface RecruitOptions extends ManagementLockOptions {
    workspaceRoot?: string;
    globalAgentDir?: string;
    now?: Date;
}
export interface UpdateOptions extends ManagementLockOptions {
    now?: Date;
}
export interface FireOptions extends ManagementLockOptions {
    now?: Date;
}
export interface RenameOptions extends ManagementLockOptions {
    now?: Date;
}
export interface CloneOptions extends ManagementLockOptions {
    workspaceRoot?: string;
    globalAgentDir?: string;
    now?: Date;
}
/**
 * `recruit` only needs the company lock: the employee does not exist yet.
 */
export declare function recruitEmployeeLocked(input: RecruitEmployeeInput, options?: RecruitOptions): Promise<RecruitEmployeeResult>;
export declare function updateEmployeeLocked(workspaceRoot: string, name: string, input: UpdateEmployeeInput, options?: UpdateOptions): Promise<UpdateEmployeeResult>;
/**
 * `fire` keeps the invariant "a waiting delegate sees an inactive employee".
 *
 * Order (see the plan): company lock -> employee lock -> mark inactive ->
 * release the employee lock -> purge -> release the company lock. The purge is
 * the only destructive step and happens *after* the employee lock is released,
 * so a queued delegate reloads metadata, sees `active: false`, and fails with
 * `EMPLOYEE_INACTIVE` instead of racing a directory deletion. A lock timeout is
 * raised by the acquire step, i.e. before anything is deleted.
 */
export declare function fireEmployeeLocked(workspaceRoot: string, name: string, input?: FireEmployeeInput, options?: FireOptions): Promise<FireEmployeeResult>;
/**
 * Hard-rename an employee. Unlike `update`/`fire` this never waits for the
 * employee lock: a rename has to happen while the employee is idle, so a busy
 * (or queued) employee fails immediately with `EMPLOYEE_BUSY` instead of
 * queueing behind a long task.
 *
 * Lock order is company -> employee (non-blocking), so a rename can never
 * deadlock against `delegate`/`compact`, which only take the employee lock.
 */
export declare function renameEmployeeLocked(workspaceRoot: string, oldName: string, newName: string, options?: RenameOptions): Promise<RenameEmployeeResult>;
/**
 * Clone an employee profile.
 *
 * Lock order is company -> source employee, like every other management path.
 * The source lock is a non-blocking `tryAcquire`: cloning reads a snapshot, so a
 * busy (or queued) source fails fast with `EMPLOYEE_BUSY` instead of queueing
 * behind a long task and never interrupts it. The clone itself is written to a
 * hidden staging directory and published with a single rename, so a failure
 * leaves neither a partial employee nor a modified source behind.
 */
export declare function cloneEmployeeLocked(workspaceRoot: string, sourceName: string, input: CloneEmployeeInput, options?: CloneOptions): Promise<CloneEmployeeResult>;
//# sourceMappingURL=management.d.ts.map