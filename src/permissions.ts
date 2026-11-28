import { RteamError } from "./errors.js";
import type { EmployeePermission, EmployeePermissions } from "./types.js";

export const DEFAULT_PERMISSIONS: Readonly<EmployeePermissions> = Object.freeze({
  delegate: true,
  consult: true,
  compactSelf: true,
  compactOthers: false,
  manage: false,
});

const PERMISSION_ALIASES: Readonly<Record<string, EmployeePermission>> = Object.freeze({
  delegate: "delegate",
  consult: "consult",
  compactself: "compactSelf",
  "compact-self": "compactSelf",
  compactothers: "compactOthers",
  "compact-others": "compactOthers",
  manage: "manage",
});

export function normalizePermissionName(name: string): EmployeePermission | undefined {
  return PERMISSION_ALIASES[name.trim().toLowerCase()];
}

export function parsePermissionAssignment(assignment: string): { name: EmployeePermission; value: boolean } {
  const separator = assignment.indexOf("=");
  if (separator <= 0) {
    throw new RteamError("INVALID_INPUT", `Permission must be name=true|false: ${assignment}`);
  }
  const rawName = assignment.slice(0, separator).trim();
  const rawValue = assignment.slice(separator + 1).trim().toLowerCase();
  const name = normalizePermissionName(rawName);
  if (!name) {
    throw new RteamError(
      "INVALID_INPUT",
      `Unknown permission "${rawName}". Use delegate, consult, compact-self, compact-others, or manage.`,
    );
  }
  if (rawValue !== "true" && rawValue !== "false") {
    throw new RteamError("INVALID_INPUT", `Permission value must be true or false: ${assignment}`);
  }
  return { name, value: rawValue === "true" };
}

export function validatePermissions(value: unknown): EmployeePermissions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RteamError("EMPLOYEE_INVALID", "employee.json permissions must be an object");
  }
  const record = value as Record<string, unknown>;
  const result = { ...DEFAULT_PERMISSIONS };
  for (const [rawName, rawValue] of Object.entries(record)) {
    const name = normalizePermissionName(rawName);
    if (!name) continue;
    if (typeof rawValue !== "boolean") {
      throw new RteamError("EMPLOYEE_INVALID", `Permission "${rawName}" must be true or false`);
    }
    result[name] = rawValue;
  }
  return result;
}

export function mergePermissions(
  base: EmployeePermissions,
  patch: Partial<EmployeePermissions> | undefined,
): EmployeePermissions {
  if (!patch) return { ...base };
  const result = { ...base };
  for (const [rawName, rawValue] of Object.entries(patch)) {
    const name = normalizePermissionName(rawName);
    if (!name) {
      throw new RteamError("INVALID_INPUT", `Unknown permission "${rawName}"`);
    }
    if (typeof rawValue !== "boolean") {
      throw new RteamError("INVALID_INPUT", `Permission "${rawName}" must be true or false`);
    }
    result[name] = rawValue;
  }
  return result;
}

export function hasPermission(permissions: EmployeePermissions, permission: EmployeePermission): boolean {
  return permissions[permission] === true;
}

export function assertPermission(
  employeeName: string,
  permissions: EmployeePermissions,
  permission: EmployeePermission,
): void {
  if (!hasPermission(permissions, permission)) {
    throw new RteamError(
      "PERMISSION_DENIED",
      `Employee "${employeeName}" does not have permission "${permission}"`,
    );
  }
}
