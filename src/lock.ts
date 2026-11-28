import { join } from "node:path";
import type { EmployeeLock, LockAcquireOptions, LockHandle, LockOwner } from "./types.js";

export type { EmployeeLock, LockAcquireOptions, LockHandle, LockOwner };

/** Lock directory layout reserved for the cross-process FIFO lock in task group 3. */
export function employeeLockDir(companyDir: string, employeeName: string): string {
  return join(companyDir, "locks", employeeName);
}

/**
 * Phase 1 task group 2 freezes the lock interface. The cross-process
 * implementation (tickets, held owner, heartbeat, stale recovery) lands in
 * task group 3; keeping the interface here avoids coupling callers to it.
 */
export interface EmployeeLockFactory {
  forEmployee(employeeName: string): EmployeeLock;
}
