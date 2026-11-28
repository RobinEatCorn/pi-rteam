import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { EmployeeLock, LockAcquireOptions, LockHandle, LockOwner } from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { validateEmployeeName } from "./names.js";
import { ensureDir, writeJsonAtomicSync } from "./fs-utils.js";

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

const DEFAULT_STALE_MS = 30_000;
const DEFAULT_POLL_MS = 50;

/**
 * Reserved lock scope name for company-wide mutations.
 *
 * Employee names must start with a lowercase letter, so a dot-prefixed name can
 * never collide with an employee directory under `locks/`.
 */
export const COMPANY_LOCK_NAME = ".company";

/**
 * Directory of one lock scope. `name` is already validated: employee names go
 * through `validateEmployeeName`, the company scope uses `COMPANY_LOCK_NAME`.
 */
function lockDirFor(companyDir: string, name: string): string {
  return join(companyDir, "locks", name);
}

export function employeeLockDir(companyDir: string, employeeName: string): string {
  return lockDirFor(companyDir, validateEmployeeName(employeeName));
}

export function companyLockDir(companyDir: string): string {
  return lockDirFor(companyDir, COMPANY_LOCK_NAME);
}

/** Where a lock scope's queue/held directories live; used by `status`/diagnostics. */
export function lockScopeDir(companyDir: string, scope: LockScope): string {
  return scope.kind === "company"
    ? companyLockDir(companyDir)
    : employeeLockDir(companyDir, scope.name);
}

export interface LockScope {
  kind: "employee" | "company";
  /** Employee name, or `COMPANY_LOCK_NAME` for the company scope. */
  name: string;
}

export const COMPANY_LOCK_SCOPE: LockScope = { kind: "company", name: COMPANY_LOCK_NAME };

export function employeeLockScope(employeeName: string): LockScope {
  return { kind: "employee", name: validateEmployeeName(employeeName) };
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readTicket(path: string): { pid?: number; employee?: string; host?: string } | undefined {
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof value !== "object" || value === null) return undefined;
    const record = value as Record<string, unknown>;
    return {
      ...(typeof record.pid === "number" ? { pid: record.pid } : {}),
      ...(typeof record.employee === "string" ? { employee: record.employee } : {}),
      ...(typeof record.host === "string" ? { host: record.host } : {}),
    };
  } catch {
    return undefined;
  }
}

function readOwnerAt(ownerPath: string): LockOwner | undefined {
  try {
    const value = JSON.parse(readFileSync(ownerPath, "utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (
      typeof record.employee !== "string" ||
      typeof record.pid !== "number" ||
      typeof record.host !== "string" ||
      typeof record.ticket !== "string" ||
      typeof record.startedAt !== "string"
    ) {
      return undefined;
    }
    return {
      employee: record.employee,
      pid: record.pid,
      host: record.host,
      ticket: record.ticket,
      startedAt: record.startedAt,
    };
  } catch {
    return undefined;
  }
}

export function readLockOwner(companyDir: string, employeeName: string): LockOwner | undefined {
  return readOwnerAt(join(employeeLockDir(companyDir, employeeName), "held", "owner.json"));
}

export function getLockStatus(companyDir: string, employeeName: string): LockStatus {
  const lockDir = employeeLockDir(companyDir, employeeName);
  const owner = readLockOwner(companyDir, employeeName);
  if (!owner) {
    const heldDir = join(lockDir, "held");
    let stale = false;
    try {
      stale = Date.now() - statSync(heldDir).mtimeMs > DEFAULT_STALE_MS;
    } catch {
      // no held directory
    }
    return { held: false, stale };
  }
  const stale = owner.host === hostname() && !pidAlive(owner.pid);
  return { held: !stale, owner, stale };
}

class FifoLock implements EmployeeLock {
  readonly employeeName: string;
  private readonly displayName: string;
  private readonly lockDir: string;
  private readonly queueDir: string;
  private readonly heldDir: string;
  private readonly staleMs: number;
  private readonly pollMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly onWait: ((elapsedMs: number) => void) | undefined;
  private ticketPath: string | undefined;
  private ticketName: string | undefined;
  private acquiredOwner: LockOwner | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private released = false;
  private warnedWait = false;

  constructor(companyDir: string, scope: LockScope, options: FifoLockOptions = {}) {
    this.employeeName = scope.name;
    this.displayName = scope.kind === "company" ? "company mutation" : `employee "${scope.name}"`;
    this.lockDir = lockScopeDir(companyDir, scope);
    this.queueDir = join(this.lockDir, "queue");
    this.heldDir = join(this.lockDir, "held");
    this.staleMs = options.staleMs ?? DEFAULT_STALE_MS;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.defaultTimeoutMs = options.timeoutMs ?? 0;
    if (options.onWait) this.onWait = options.onWait;
  }

  get owner(): LockOwner {
    if (!this.acquiredOwner) throw new Error("lock is not held");
    return this.acquiredOwner;
  }

  async acquire(options: LockAcquireOptions = {}): Promise<LockHandle> {
    if (this.acquiredOwner) throw new Error("lock already acquired");
    if (this.released) throw new Error("lock has been released");
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const staleMs = options.staleMs ?? this.staleMs;
    this.createTicket();
    const startedAt = Date.now();
    const ticketName = this.currentTicketName();

    try {
      for (;;) {
        if (options.signal?.aborted) {
          throw new RteamError("TASK_ABORTED", `Lock acquisition for ${this.displayName} was aborted`);
        }
        if (timeoutMs > 0 && Date.now() - startedAt >= timeoutMs) {
          throw new RteamError(
            "LOCK_TIMEOUT",
            `Timed out waiting for the ${this.displayName} lock`,
            {
              hint: "Wait for the active task to finish, or inspect .rteam/locks/. Raise the lock timeout if the holder is expected to finish later.",
            },
          );
        }

        this.cleanStale(staleMs);
        const tickets = this.listTickets();
        if (tickets[0] === ticketName && this.tryAcquireHeld(ticketName)) {
          const latest = this.listTickets();
          if (latest[0] === ticketName) {
            this.startHeartbeat(staleMs);
            return this;
          }
          this.removeHeldIfOwned();
        }

        if (!this.warnedWait && Date.now() - startedAt >= 500) {
          this.warnedWait = true;
          this.onWait?.(Date.now() - startedAt);
        }
        await delay(this.pollMs + Math.floor(Math.random() * this.pollMs));
      }
    } catch (error) {
      this.cleanupTicket();
      throw error;
    }
  }

  /**
   * One-shot acquisition: write a ticket, recover stale state, and take the lock
   * only when this ticket is already at the head of the queue. Never waits.
   *
   * `undefined` means somebody else holds the lock or is queued ahead of us; the
   * caller must treat that as "busy" and must not retry in a loop. Passing
   * `staleMs: 0` makes the single attempt recover owners/tickets left behind by
   * crashed processes, so a dead run never blocks the caller for `staleMs`.
   */
  async tryAcquire(options: LockAcquireOptions = {}): Promise<LockHandle | undefined> {
    if (this.acquiredOwner) throw new Error("lock already acquired");
    if (this.released) throw new Error("lock has been released");
    if (options.signal?.aborted) {
      throw new RteamError("TASK_ABORTED", `Lock acquisition for ${this.displayName} was aborted`);
    }
    const staleMs = options.staleMs ?? this.staleMs;
    this.createTicket();
    const ticketName = this.currentTicketName();
    try {
      this.cleanStale(staleMs);
      if (this.listTickets()[0] !== ticketName) {
        this.cleanupTicket();
        return undefined;
      }
      if (!this.tryAcquireHeld(ticketName)) {
        this.cleanupTicket();
        return undefined;
      }
      // A higher-priority ticket may have appeared while the held dir was being
      // created; give it back instead of jumping the queue.
      if (this.listTickets()[0] !== ticketName) {
        this.removeHeldIfOwned();
        this.cleanupTicket();
        return undefined;
      }
      this.startHeartbeat(staleMs);
      return this;
    } catch (error) {
      this.cleanupTicket();
      throw error;
    }
  }

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    this.removeHeldIfOwned();
    this.cleanupTicket();
    this.acquiredOwner = undefined;
  }

  private createTicket(): void {
    ensureDir(this.queueDir);
    ensureDir(this.lockDir);
    const ticketName = `${process.hrtime.bigint().toString().padStart(24, "0")}-${process.pid}-${randomBytes(4).toString("hex")}.ticket`;
    this.ticketName = ticketName;
    this.ticketPath = join(this.queueDir, ticketName);
    try {
      writeFileSync(
        this.ticketPath,
        `${JSON.stringify({
          employee: this.employeeName,
          pid: process.pid,
          host: hostname(),
          createdAt: Date.now(),
        })}\n`,
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      throw new RteamError("RPC_SPAWN_FAILED", `Cannot create lock ticket: ${asErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  private currentTicketName(): string {
    if (!this.ticketName) throw new Error("no ticket has been created");
    return this.ticketName;
  }

  private listTickets(): string[] {
    try {
      return readdirSync(this.queueDir)
        .filter((name) => name.endsWith(".ticket"))
        .sort();
    } catch {
      return [];
    }
  }

  private tryAcquireHeld(ticketName: string): boolean {
    try {
      mkdirSync(this.heldDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    const owner: LockOwner = {
      employee: this.employeeName,
      pid: process.pid,
      host: hostname(),
      ticket: ticketName,
      startedAt: new Date().toISOString(),
    };
    try {
      writeJsonAtomicSync(join(this.heldDir, "owner.json"), owner, { overwrite: false, mode: 0o600 });
      this.acquiredOwner = owner;
      return true;
    } catch (error) {
      this.removeHeldIfOwned(owner);
      return false;
    }
  }

  private removeHeldIfOwned(expected?: LockOwner): void {
    const owner = expected ?? this.readOwner();
    if (owner && (owner.pid !== process.pid || owner.employee !== this.employeeName)) return;
    try {
      rmSync(this.heldDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  private cleanupTicket(): void {
    if (!this.ticketPath) return;
    try {
      rmSync(this.ticketPath, { force: true });
    } catch {
      // ignore
    }
    this.ticketPath = undefined;
  }

  private startHeartbeat(staleMs: number): void {
    const interval = Math.max(500, Math.floor(staleMs / 3));
    this.heartbeat = setInterval(() => {
      try {
        utimesSync(this.heldDir, new Date(), new Date());
      } catch {
        // The owner still holds the lock logically; stale recovery uses the pid.
      }
    }, interval);
    this.heartbeat.unref();
  }

  private readOwner(): LockOwner | undefined {
    return readOwnerAt(join(this.heldDir, "owner.json"));
  }

  private cleanStale(staleMs: number): void {
    const owner = this.readOwner();
    if (!owner) {
      try {
        if (Date.now() - statSync(this.heldDir).mtimeMs > staleMs) {
          rmSync(this.heldDir, { recursive: true, force: true });
        }
      } catch {
        // no held dir
      }
      this.cleanOrphanTickets(staleMs);
      return;
    }
    if (owner.host !== hostname()) return;
    if (pidAlive(owner.pid)) return;

    // The owner process is dead. Remove its held directory and its tickets
    // immediately; otherwise a recent ticket at the queue head would block
    // waiters until staleMs even though the owner is provably gone.
    rmSync(this.heldDir, { recursive: true, force: true });
    for (const ticket of this.listTickets()) {
      const info = readTicket(join(this.queueDir, ticket));
      if (info?.pid === owner.pid) {
        try {
          rmSync(join(this.queueDir, ticket), { force: true });
        } catch {
          // ignore
        }
      }
    }
    this.cleanOrphanTickets(staleMs);
  }

  /**
   * Tickets left by a process that crashed before acquiring `held/` would
   * otherwise sit at the head of the queue forever. Only remove same-host
   * tickets whose pid is dead and that are older than staleMs.
   */
  private cleanOrphanTickets(staleMs: number): void {
    const now = Date.now();
    for (const ticket of this.listTickets()) {
      const path = join(this.queueDir, ticket);
      const info = readTicket(path);
      if (!info?.pid || info.host !== hostname()) continue;
      if (pidAlive(info.pid)) continue;
      try {
        if (now - statSync(path).mtimeMs <= staleMs) continue;
        rmSync(path, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

export function createEmployeeLock(
  companyDir: string,
  employeeName: string,
  options: FifoLockOptions = {},
): EmployeeLock {
  return new FifoLock(companyDir, employeeLockScope(employeeName), options);
}

/**
 * Company-wide mutation lock (`recruit`/`update`/`fire`). It is a FIFO lock in the
 * same `locks/` tree, under the reserved `.company` scope, so it never collides
 * with an employee and is never treated as one.
 */
export function createCompanyLock(companyDir: string, options: FifoLockOptions = {}): EmployeeLock {
  return new FifoLock(companyDir, COMPANY_LOCK_SCOPE, options);
}

export async function withEmployeeLock<T>(
  lock: EmployeeLock,
  fn: (handle: LockHandle) => Promise<T>,
  options: LockAcquireOptions = {},
): Promise<T> {
  return withLock(lock, fn, options);
}

export async function withCompanyLock<T>(
  companyDir: string,
  fn: (handle: LockHandle) => Promise<T>,
  options: LockAcquireOptions & FifoLockOptions = {},
): Promise<T> {
  return withLock(createCompanyLock(companyDir, options), fn, options);
}

export async function withLock<T>(
  lock: EmployeeLock,
  fn: (handle: LockHandle) => Promise<T>,
  options: LockAcquireOptions = {},
): Promise<T> {
  const handle = await lock.acquire(options);
  try {
    return await fn(handle);
  } finally {
    await handle.release();
  }
}

export interface EmployeeLockFactory {
  forEmployee(employeeName: string): EmployeeLock;
}

export function createLockFactory(
  companyDir: string,
  options: FifoLockOptions = {},
): EmployeeLockFactory {
  return {
    forEmployee(employeeName: string): EmployeeLock {
      return createEmployeeLock(companyDir, employeeName, options);
    },
  };
}
