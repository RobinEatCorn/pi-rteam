import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Diagnostic } from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { companyPaths } from "./company.js";
import { employeePaths, loadEmployee, validateEmployeeMetadata } from "./employee.js";
import { writeFileAtomicSync } from "./fs-utils.js";
import { getLockStatus, employeeLockDir } from "./lock.js";
import { validateEmployeeName } from "./names.js";
import { removePresentationOverlay } from "./chat-presentation.js";
import {
  RTEAM_AGENT_EXTENSION_FILE,
  agentExtensionIdentity,
  isGeneratedAgentExtension,
  renderRteamAgentExtension,
} from "./scaffold.js";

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

function warning(code: string, message: string): Diagnostic {
  return { severity: "warning", code, message };
}

function queueLength(companyDir: string, name: string): number {
  const queueDir = join(employeeLockDir(companyDir, name), "queue");
  try {
    return readdirSync(queueDir).filter((entry) => entry.endsWith(".ticket")).length;
  } catch {
    return 0;
  }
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
export function renameEmployee(
  workspaceRoot: string,
  oldName: string,
  input: RenameEmployeeInput,
): RenameEmployeeResult {
  const fromName = validateEmployeeName(oldName);
  const toName = validateEmployeeName(input.newName);
  if (fromName === toName) {
    throw new RteamError("INVALID_INPUT", "The new name must differ from the current name", {
      hint: "Pick a different employee name.",
    });
  }

  const paths = companyPaths(workspaceRoot);
  const oldPaths = employeePaths(workspaceRoot, fromName);
  const newPaths = employeePaths(workspaceRoot, toName);
  if (!existsSync(oldPaths.employeeDir)) {
    throw new RteamError("EMPLOYEE_NOT_FOUND", `Employee "${fromName}" does not exist`, {
      hint: "Use `rteam list` to see employees.",
    });
  }
  if (existsSync(newPaths.employeeDir)) {
    throw new RteamError("EMPLOYEE_ALREADY_EXISTS", `Employee "${toName}" already exists`, {
      hint: "`rename` never overwrites; fire or rename the existing employee first.",
    });
  }
  if (!isGeneratedAgentExtension(oldPaths.employeeDir)) {
    throw new RteamError(
      "EMPLOYEE_EXTENSION_CUSTOM",
      `Refusing to rename "${fromName}": extensions/${RTEAM_AGENT_EXTENSION_FILE} is custom`,
      {
        hint:
          `The file embeds the employee name and directory. Delete it and run ` +
          `\`rteam update ${fromName} --description "..."\` to regenerate the wrapper, ` +
          `then rename again.`,
      },
    );
  }

  // Load before moving so a broken employee is rejected without side effects.
  const employee = loadEmployee(workspaceRoot, fromName);
  const oldMetadataBytes = readFileSync(oldPaths.metadataPath);
  const extensionPath = join(oldPaths.extensionsDir, RTEAM_AGENT_EXTENSION_FILE);
  const oldExtensionBytes = existsSync(extensionPath) ? readFileSync(extensionPath) : undefined;

  const now = (input.now ?? new Date()).toISOString();
  // Pre-render both new files so the window in which neither name is loadable
  // stays as short as possible (two atomic writes after the move).
  const nextMetadata = validateEmployeeMetadata({
    ...employee.metadata,
    name: toName,
    updatedAt: now,
  });
  const nextMetadataText = `${JSON.stringify(nextMetadata, null, 2)}\n`;
  const nextExtensionText = renderRteamAgentExtension(
    agentExtensionIdentity(workspaceRoot, toName),
  );

  renameSync(oldPaths.employeeDir, newPaths.employeeDir);

  let reloaded: ReturnType<typeof loadEmployee>;
  try {
    writeFileAtomicSync(newPaths.metadataPath, nextMetadataText, { overwrite: true, mode: 0o600 });
    writeFileAtomicSync(join(newPaths.extensionsDir, RTEAM_AGENT_EXTENSION_FILE), nextExtensionText, {
      overwrite: true,
      mode: 0o600,
    });
    // Re-read through the normal loader so the employee is known-good before the
    // locks are released; anything that fails here is rolled back.
    reloaded = loadEmployee(workspaceRoot, toName);
  } catch (error) {
    const restoreError = rollbackRename({
      workspaceRoot,
      fromName,
      toName,
      oldMetadataBytes,
      oldExtensionBytes,
    });
    if (restoreError !== undefined) {
      throw new RteamError(
        "INVALID_INPUT",
        `Rename of "${fromName}" to "${toName}" failed and could not be rolled back: ${asErrorMessage(error)}`,
        {
          cause: error,
          hint:
            `The directory is now "${newPaths.employeeDir}" while employee.json may still declare ` +
            `another name. Repair manually by setting employee.json.name to "${toName}" ` +
            `(or move the directory back to "${fromName}"), then run \`rteam doctor\`. ` +
            `Rollback error: ${restoreError}`,
        },
      );
    }
    throw error instanceof RteamError
      ? error
      : new RteamError("INVALID_INPUT", `Rename of "${fromName}" failed: ${asErrorMessage(error)}`, {
          cause: error,
          hint: "The directory was moved back; nothing changed.",
        });
  }

  const warnings: Diagnostic[] = [];
  // The overlay path is derived from the employee name, so the old one is
  // orphaned by the rename. Removing it is best effort and happens only after
  // the transaction succeeded.
  try {
    const removed = removePresentationOverlay({
      employeeDir: oldPaths.employeeDir,
      companyDir: paths.companyDir,
      name: fromName,
      settings: {},
    });
    if (removed.removed) warnings.push(warning("chat-overlay-removed", `Removed chat overlay ${removed.path}`));
  } catch (error) {
    warnings.push(
      warning("chat-overlay-not-removed", `Could not remove chat overlay for "${fromName}": ${asErrorMessage(error)}`),
    );
  }

  // The old lock scope is intentionally left in place (see
  // `describeAbandonedLockScope`, called by the lock wrapper after the release):
  // deleting or moving it would strand waiters that already hold a ticket there.
  const newLock = getLockStatus(paths.companyDir, toName);
  const newQueue = queueLength(paths.companyDir, toName);
  if (newLock.held || newQueue > 0) {
    warnings.push(
      warning(
        "target-lock-scope-busy",
        `Lock scope for the new name "${toName}" already has activity (held=${String(newLock.held)}, ` +
          `queued=${newQueue}); it is left untouched`,
      ),
    );
  }

  return {
    oldName: fromName,
    newName: toName,
    employeeDir: newPaths.employeeDir,
    active: reloaded.metadata.active,
    generations: reloaded.metadata.generation.generations.length,
    changed: ["directory", "employee.json", "agent-extension"],
    warnings,
  };
}

/**
 * Post-release check for the abandoned old lock scope.
 *
 * Must run **after** the rename released its own employee lock: while the
 * transaction holds it, `held`/`queued` would describe the renamer itself.
 * Anything still there is a real waiter that queued during the rename; it will
 * acquire the lock and then fail with `EMPLOYEE_NOT_FOUND`.
 */
export function describeAbandonedLockScope(companyDir: string, oldName: string): Diagnostic | undefined {
  const lock = getLockStatus(companyDir, oldName);
  const queued = queueLength(companyDir, oldName);
  if (!lock.held && queued === 0) return undefined;
  return warning(
    "lock-scope-waiters",
    `Lock scope for the old name "${oldName}" still has activity (held=${String(lock.held)}, ` +
      `queued=${queued}); queued tasks will fail with EMPLOYEE_NOT_FOUND when they get the lock`,
  );
}

/**
 * Move the directory back and restore the captured metadata/extension bytes.
 * Returns a message when the rollback itself failed.
 *
 * Exported for tests: `renameEmployee` is the only production caller.
 */
export function rollbackRename(input: {
  workspaceRoot: string;
  fromName: string;
  toName: string;
  oldMetadataBytes: Buffer;
  oldExtensionBytes: Buffer | undefined;
}): string | undefined {
  const oldPaths = employeePaths(input.workspaceRoot, input.fromName);
  const newPaths = employeePaths(input.workspaceRoot, input.toName);
  try {
    if (!existsSync(newPaths.employeeDir)) return `directory ${newPaths.employeeDir} is missing`;
    if (existsSync(oldPaths.employeeDir)) return `directory ${oldPaths.employeeDir} already exists`;
    renameSync(newPaths.employeeDir, oldPaths.employeeDir);
  } catch (error) {
    return `could not move ${newPaths.employeeDir} back to ${oldPaths.employeeDir}: ${asErrorMessage(error)}`;
  }
  try {
    writeFileAtomicSync(oldPaths.metadataPath, input.oldMetadataBytes.toString("utf8"), {
      overwrite: true,
      mode: 0o600,
    });
    const oldExtensionPath = join(oldPaths.extensionsDir, RTEAM_AGENT_EXTENSION_FILE);
    if (input.oldExtensionBytes !== undefined) {
      writeFileAtomicSync(oldExtensionPath, input.oldExtensionBytes.toString("utf8"), {
        overwrite: true,
        mode: 0o600,
      });
    } else {
      // The employee had no wrapper before the move; remove the newly generated
      // one so rollback restores the exact pre-rename state.
      rmSync(oldExtensionPath, { force: true });
    }
  } catch (error) {
    return `directory restored but metadata/extension restore failed: ${asErrorMessage(error)}`;
  }
  return undefined;
}
