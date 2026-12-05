import { existsSync } from "node:fs";
import { companyPaths } from "./company.js";
import { createCompanyLock, createEmployeeLock } from "./lock.js";
import type { EmployeeLock, LockHandle } from "./types.js";
import { employeePaths } from "./employee.js";
import { loadEmployee } from "./employee.js";
import { validateEmployeeName } from "./names.js";
import { RteamError } from "./errors.js";
import { fireEmployee, updateEmployee } from "./operations.js";
import { cloneEmployee } from "./clone.js";
import {
  describeAbandonedLockScope,
  renameEmployee,
  type RenameEmployeeInput,
  type RenameEmployeeResult,
} from "./rename.js";
import { recruitEmployee } from "./scaffold.js";
import type {
  CloneEmployeeInput,
  CloneEmployeeResult,
  FireEmployeeInput,
  FireEmployeeResult,
  RecruitEmployeeInput,
  RecruitEmployeeResult,
  UpdateEmployeeInput,
  UpdateEmployeeResult,
} from "./types.js";

/**
 * Company-level mutation (recruit/update/fire) lock policy.
 *
 * Management operations stay globally serialized while `delegate` runs in
 * parallel across employees. A management call that cannot get the locks within
 * the timeout fails with `LOCK_TIMEOUT` instead of queueing forever behind a
 * long-running task.
 */
export const DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS = 30_000;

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

function acquireOptions(options: ManagementLockOptions): {
  timeoutMs: number;
  signal?: AbortSignal;
  onWait?: (elapsedMs: number) => void;
} {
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
async function acquireManagementLocks(
  companyDir: string,
  employeeName: string,
  options: ManagementLockOptions,
): Promise<{ company: LockHandle; employee: LockHandle }> {
  const companyLock: EmployeeLock = createCompanyLock(companyDir);
  const employeeLock: EmployeeLock = createEmployeeLock(companyDir, employeeName);
  const acquire = acquireOptions(options);
  const company = await companyLock.acquire(acquire);
  try {
    const employee = await employeeLock.acquire(acquire);
    return { company, employee };
  } catch (error) {
    await company.release();
    throw error;
  }
}

/**
 * `recruit` only needs the company lock: the employee does not exist yet.
 */
export async function recruitEmployeeLocked(
  input: RecruitEmployeeInput,
  options: RecruitOptions = {},
): Promise<RecruitEmployeeResult> {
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
  } finally {
    await handle.release();
  }
}

export async function updateEmployeeLocked(
  workspaceRoot: string,
  name: string,
  input: UpdateEmployeeInput,
  options: UpdateOptions = {},
): Promise<UpdateEmployeeResult> {
  const companyDir = companyDirOf(workspaceRoot);
  const target = loadEmployee(workspaceRoot, name);
  const { company, employee } = await acquireManagementLocks(
    companyDir,
    target.metadata.name,
    options,
  );
  try {
    // The employee may have been purged while we waited for the locks; reloading
    // makes that fail here, before any write, instead of mid-update.
    loadEmployee(workspaceRoot, target.metadata.name);
    return updateEmployee(workspaceRoot, target.metadata.name, input, {
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  } finally {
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
export async function fireEmployeeLocked(
  workspaceRoot: string,
  name: string,
  input: FireEmployeeInput = {},
  options: FireOptions = {},
): Promise<FireEmployeeResult> {
  if (input.purge && !input.confirmPurge) {
    // Mirror operations.fireEmployee: refuse before touching anything.
    throw new RteamError(
      "PURGE_CONFIRMATION_REQUIRED",
      `Refusing to purge "${name}" without explicit confirmation`,
      { hint: "Re-run with --yes to delete the employee directory and all session history." },
    );
  }
  const companyDir = companyDirOf(workspaceRoot);
  const target = loadEmployee(workspaceRoot, name);
  const { company, employee } = await acquireManagementLocks(
    companyDir,
    target.metadata.name,
    options,
  );
  let fired: FireEmployeeResult;
  try {
    try {
      // Mark inactive while the employee lock is still held so waiters reload and
      // observe it, then release before the (potentially slow) directory removal.
      fired = fireEmployee(workspaceRoot, target.metadata.name, {}, {
        ...(options.now === undefined ? {} : { now: options.now }),
      });
    } finally {
      await employee.release();
    }
    if (!input.purge) return fired;
    return fireEmployee(workspaceRoot, target.metadata.name, {
      purge: true,
      confirmPurge: true,
    }, {
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  } finally {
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
export async function renameEmployeeLocked(
  workspaceRoot: string,
  oldName: string,
  newName: string,
  options: RenameOptions = {},
): Promise<RenameEmployeeResult> {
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
      throw new RteamError(
        "EMPLOYEE_BUSY",
        `Employee "${target.metadata.name}" is busy; rename only runs while it is idle`,
        {
          hint:
            "Wait for the running task (or `rteam chat`) to finish, then retry. " +
            "Renaming never queues behind a task and never interrupts one.",
        },
      );
    }
    let result: RenameEmployeeResult;
    try {
      const input: RenameEmployeeInput = {
        newName,
        ...(options.now === undefined ? {} : { now: options.now }),
      };
      result = renameEmployee(workspaceRoot, target.metadata.name, input);
    } finally {
      await employee.release();
    }
    // Checked after the release so the renamer's own ticket is not reported.
    const abandoned = describeAbandonedLockScope(companyDir, target.metadata.name);
    if (abandoned !== undefined) result.warnings.push(abandoned);
    return result;
  } finally {
    await company.release();
  }
}

function companyDirOf(workspaceRoot: string): string {
  return companyPaths(workspaceRoot).companyDir;
}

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
export async function cloneEmployeeLocked(
  workspaceRoot: string,
  sourceName: string,
  input: CloneEmployeeInput,
  options: CloneOptions = {},
): Promise<CloneEmployeeResult> {
  const companyDir = companyDirOf(workspaceRoot);
  // Resolve the name without loading the source: `loadEmployee` may repair a
  // generation pointer, and a clone must be read-only for its source.
  const source = validateEmployeeName(sourceName);
  if (!existsSync(employeePaths(workspaceRoot, source).employeeDir)) {
    throw new RteamError("EMPLOYEE_NOT_FOUND", `Employee "${source}" does not exist`, {
      hint: "Use `rteam list` to see employees.",
    });
  }
  const companyLock = createCompanyLock(companyDir);
  const company = await companyLock.acquire(acquireOptions(options));
  try {
    const employeeLock = createEmployeeLock(companyDir, source);
    const employee = await employeeLock.tryAcquire({
      staleMs: 0,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!employee) {
      throw new RteamError(
        "EMPLOYEE_BUSY",
        `Employee "${source}" is busy; clone only runs while it is idle`,
        {
          hint:
            "Wait for the running task (or `rteam chat`) to finish, then retry. " +
            "Cloning never queues behind a task and never interrupts one.",
        },
      );
    }
    try {
      return cloneEmployee(workspaceRoot, source, {
        ...input,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.globalAgentDir === undefined ? {} : { globalAgentDir: options.globalAgentDir }),
      });
    } finally {
      await employee.release();
    }
  } finally {
    await company.release();
  }
}
