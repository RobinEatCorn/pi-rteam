import type { EmployeeLock, LockAcquireOptions, LockHandle, LockOwner } from "./types.js";
export type { EmployeeLock, LockAcquireOptions, LockHandle, LockOwner };
export interface FifoLockOptions {
    /** Age after which an owner-less held directory is considered stale. */
    staleMs?: number;
    /** Poll interval. */
    pollMs?: number;
    /** Overall acquisition timeout. 0 means wait forever. */
    timeoutMs?: number;
    /** Called once when acquisition has waited for a while. */
    onWait?: (elapsedMs: number) => void;
}
export interface LockStatus {
    held: boolean;
    owner?: LockOwner;
    stale: boolean;
}
/**
 * Reserved lock scope name for company-wide mutations.
 *
 * Employee names must start with a lowercase letter, so a dot-prefixed name can
 * never collide with an employee directory under `locks/`.
 */
export declare const COMPANY_LOCK_NAME = ".company";
export declare function employeeLockDir(companyDir: string, employeeName: string): string;
export declare function companyLockDir(companyDir: string): string;
/** Where a lock scope's queue/held directories live; used by `status`/diagnostics. */
export declare function lockScopeDir(companyDir: string, scope: LockScope): string;
export interface LockScope {
    kind: "employee" | "company";
    /** Employee name, or `COMPANY_LOCK_NAME` for the company scope. */
    name: string;
}
export declare const COMPANY_LOCK_SCOPE: LockScope;
export declare function employeeLockScope(employeeName: string): LockScope;
export declare function readLockOwner(companyDir: string, employeeName: string): LockOwner | undefined;
export declare function getLockStatus(companyDir: string, employeeName: string): LockStatus;
export declare function createEmployeeLock(companyDir: string, employeeName: string, options?: FifoLockOptions): EmployeeLock;
/**
 * Company-wide mutation lock (`recruit`/`update`/`fire`). It is a FIFO lock in the
 * same `locks/` tree, under the reserved `.company` scope, so it never collides
 * with an employee and is never treated as one.
 */
export declare function createCompanyLock(companyDir: string, options?: FifoLockOptions): EmployeeLock;
export declare function withEmployeeLock<T>(lock: EmployeeLock, fn: (handle: LockHandle) => Promise<T>, options?: LockAcquireOptions): Promise<T>;
export declare function withCompanyLock<T>(companyDir: string, fn: (handle: LockHandle) => Promise<T>, options?: LockAcquireOptions & FifoLockOptions): Promise<T>;
export declare function withLock<T>(lock: EmployeeLock, fn: (handle: LockHandle) => Promise<T>, options?: LockAcquireOptions): Promise<T>;
export interface EmployeeLockFactory {
    forEmployee(employeeName: string): EmployeeLock;
}
export declare function createLockFactory(companyDir: string, options?: FifoLockOptions): EmployeeLockFactory;
//# sourceMappingURL=lock.d.ts.map