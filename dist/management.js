import { companyPaths } from "./company.js";
import { createCompanyLock, createEmployeeLock } from "./lock.js";
import { loadEmployee } from "./employee.js";
import { RteamError } from "./errors.js";
import { fireEmployee, updateEmployee } from "./operations.js";
import { describeAbandonedLockScope, renameEmployee, } from "./rename.js";
import { recruitEmployee } from "./scaffold.js";
/**
 * Company-level mutation (recruit/update/fire) lock policy.
 *
 * Management operations stay globally serialized while `delegate` runs in
 * parallel across employees. A management call that cannot get the locks within
 * the timeout fails with `LOCK_TIMEOUT` instead of queueing forever behind a
 * long-running task.
 */
export const DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS = 30_000;
function acquireOptions(options) {
    const timeoutMs = options.lockTimeoutMs ?? DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS;
    return {
        timeoutMs,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.onWait === undefined ? {} : { onWait: options.onWait }),
    };
}
/**
 * Lock order for every management path is fixed: **company -> employee**.
 *
 * `delegate`/`compact` only ever take an employee lock, so holding the company
 * lock first can never deadlock against a task; it only serializes management
 * operations with each other.
 */
async function acquireManagementLocks(companyDir, employeeName, options) {
    const companyLock = createCompanyLock(companyDir);
    const employeeLock = createEmployeeLock(companyDir, employeeName);
    const acquire = acquireOptions(options);
    const company = await companyLock.acquire(acquire);
    try {
        const employee = await employeeLock.acquire(acquire);
        return { company, employee };
    }
    catch (error) {
        await company.release();
        throw error;
    }
}
/**
 * `recruit` only needs the company lock: the employee does not exist yet.
 */
export async function recruitEmployeeLocked(input, options = {}) {
    const workspaceRoot = options.workspaceRoot ?? process.cwd();
    const companyDir = companyDirOf(workspaceRoot);
    const acquire = acquireOptions(options);
    const companyLock = createCompanyLock(companyDir);
    const handle = await companyLock.acquire(acquire);
    try {
        return recruitEmployee(input, {
            workspaceRoot,
            ...(options.globalAgentDir === undefined ? {} : { globalAgentDir: options.globalAgentDir }),
            ...(options.now === undefined ? {} : { now: options.now }),
        });
    }
    finally {
        await handle.release();
    }
}
export async function updateEmployeeLocked(workspaceRoot, name, input, options = {}) {
    const companyDir = companyDirOf(workspaceRoot);
    const target = loadEmployee(workspaceRoot, name);
    const { company, employee } = await acquireManagementLocks(companyDir, target.metadata.name, options);
    try {
        // The employee may have been purged while we waited for the locks; reloading
        // makes that fail here, before any write, instead of mid-update.
        loadEmployee(workspaceRoot, target.metadata.name);
        return updateEmployee(workspaceRoot, target.metadata.name, input, {
            ...(options.now === undefined ? {} : { now: options.now }),
        });
    }
    finally {
        await employee.release();
        await company.release();
    }
}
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
export async function fireEmployeeLocked(workspaceRoot, name, input = {}, options = {}) {
    if (input.purge && !input.confirmPurge) {
        // Mirror operations.fireEmployee: refuse before touching anything.
        throw new RteamError("PURGE_CONFIRMATION_REQUIRED", `Refusing to purge "${name}" without explicit confirmation`, { hint: "Re-run with --yes to delete the employee directory and all session history." });
    }
    const companyDir = companyDirOf(workspaceRoot);
    const target = loadEmployee(workspaceRoot, name);
    const { company, employee } = await acquireManagementLocks(companyDir, target.metadata.name, options);
    let fired;
    try {
        try {
            // Mark inactive while the employee lock is still held so waiters reload and
            // observe it, then release before the (potentially slow) directory removal.
            fired = fireEmployee(workspaceRoot, target.metadata.name, {}, {
                ...(options.now === undefined ? {} : { now: options.now }),
            });
        }
        finally {
            await employee.release();
        }
        if (!input.purge)
            return fired;
        return fireEmployee(workspaceRoot, target.metadata.name, {
            purge: true,
            confirmPurge: true,
        }, {
            ...(options.now === undefined ? {} : { now: options.now }),
        });
    }
    finally {
        // Release the company lock on every path, including a failed inactive write.
        await company.release();
    }
}
/**
 * Hard-rename an employee. Unlike `update`/`fire` this never waits for the
 * employee lock: a rename has to happen while the employee is idle, so a busy
 * (or queued) employee fails immediately with `EMPLOYEE_BUSY` instead of
 * queueing behind a long task.
 *
 * Lock order is company -> employee (non-blocking), so a rename can never
 * deadlock against `delegate`/`compact`, which only take the employee lock.
 */
export async function renameEmployeeLocked(workspaceRoot, oldName, newName, options = {}) {
    const companyDir = companyDirOf(workspaceRoot);
    const target = loadEmployee(workspaceRoot, oldName);
    const companyLock = createCompanyLock(companyDir);
    const company = await companyLock.acquire(acquireOptions(options));
    try {
        const employeeLock = createEmployeeLock(companyDir, target.metadata.name);
        const employee = await employeeLock.tryAcquire({
            staleMs: 0,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
        if (!employee) {
            throw new RteamError("EMPLOYEE_BUSY", `Employee "${target.metadata.name}" is busy; rename only runs while it is idle`, {
                hint: "Wait for the running task (or `rteam chat`) to finish, then retry. " +
                    "Renaming never queues behind a task and never interrupts one.",
            });
        }
        let result;
        try {
            const input = {
                newName,
                ...(options.now === undefined ? {} : { now: options.now }),
            };
            result = renameEmployee(workspaceRoot, target.metadata.name, input);
        }
        finally {
            await employee.release();
        }
        // Checked after the release so the renamer's own ticket is not reported.
        const abandoned = describeAbandonedLockScope(companyDir, target.metadata.name);
        if (abandoned !== undefined)
            result.warnings.push(abandoned);
        return result;
    }
    finally {
        await company.release();
    }
}
function companyDirOf(workspaceRoot) {
    return companyPaths(workspaceRoot).companyDir;
}
//# sourceMappingURL=management.js.map