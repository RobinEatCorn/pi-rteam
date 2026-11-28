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
export declare function employeeLockDir(companyDir: string, employeeName: string): string;
export declare function readLockOwner(companyDir: string, employeeName: string): LockOwner | undefined;
export declare function getLockStatus(companyDir: string, employeeName: string): LockStatus;
export declare function createEmployeeLock(companyDir: string, employeeName: string, options?: FifoLockOptions): EmployeeLock;
export declare function withEmployeeLock<T>(lock: EmployeeLock, fn: (handle: LockHandle) => Promise<T>, options?: LockAcquireOptions): Promise<T>;
export interface EmployeeLockFactory {
    forEmployee(employeeName: string): EmployeeLock;
}
export declare function createLockFactory(companyDir: string, options?: FifoLockOptions): EmployeeLockFactory;
//# sourceMappingURL=lock.d.ts.map