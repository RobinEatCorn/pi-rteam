import type { EmployeePermission, EmployeePermissions } from "./types.js";
export declare const DEFAULT_PERMISSIONS: Readonly<EmployeePermissions>;
export declare function normalizePermissionName(name: string): EmployeePermission | undefined;
export declare function parsePermissionAssignment(assignment: string): {
    name: EmployeePermission;
    value: boolean;
};
export declare function validatePermissions(value: unknown): EmployeePermissions;
export declare function mergePermissions(base: EmployeePermissions, patch: Partial<EmployeePermissions> | undefined): EmployeePermissions;
export declare function hasPermission(permissions: EmployeePermissions, permission: EmployeePermission): boolean;
export declare function assertPermission(employeeName: string, permissions: EmployeePermissions, permission: EmployeePermission): void;
//# sourceMappingURL=permissions.d.ts.map