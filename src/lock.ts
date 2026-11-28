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

export function employeeLockDir(companyDir: string, employeeName: string): string {
  return join(companyDir, "locks", validateEmployeeName(employeeName));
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

class FifoEmployeeLock implements EmployeeLock {
  readonly employeeName: string;
  private readonly lockDir: string;
  private readonly queueDir: string;
  private readonly heldDir: string;
  private readonly staleMs: number;
  private readonly pollMs: number;
  private readonly defaultTimeoutMs: number;
  private readonly onWait: ((elapsedMs: number) => void) | undefined;
  private ticketPath: string | undefined;
  private acquiredOwner: LockOwner | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private released = false;
  private warnedWait = false;

  constructor(companyDir: string, employeeName: string, options: FifoLockOptions = {}) {
    this.employeeName = validateEmployeeName(employeeName);
    this.lockDir = employeeLockDir(companyDir, this.employeeName);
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
    ensureDir(this.queueDir);
    ensureDir(this.lockDir);

    const startedAt = Date.now();
    const ticketName = `${process.hrtime.bigint().toString().padStart(24, "0")}-${process.pid}-${randomBytes(4).toString("hex")}.ticket`;
    this.ticketPath = join(this.queueDir, ticketName);
    try {
      writeFileSync(
        this.ticketPath,
        `${JSON.stringify({
          employee: this.employeeName,
          pid: process.pid,
          host: hostname(),
          createdAt: startedAt,
        })}\n`,
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      throw new RteamError("RPC_SPAWN_FAILED", `Cannot create lock ticket: ${asErrorMessage(error)}`, {
        cause: error,
      });
    }

    try {
      for (;;) {
        if (options.signal?.aborted) {
          throw new RteamError("TASK_ABORTED", `Lock acquisition for "${this.employeeName}" was aborted`);
        }
        if (timeoutMs > 0 && Date.now() - startedAt >= timeoutMs) {
          throw new RteamError(
            "LOCK_TIMEOUT",
            `Timed out waiting for employee "${this.employeeName}" lock`,
            { hint: "Wait for the active task to finish, or inspect .rteam/locks/<employee>." },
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
  return new FifoEmployeeLock(companyDir, employeeName, options);
}

export async function withEmployeeLock<T>(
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
