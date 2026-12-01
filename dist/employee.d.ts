import { type EmployeeListEntry, type EmployeeMetadata, type EmployeePermissions, type EmployeeToolConfig, type GenerationInspection, type LoadedEmployee, type ResourceInfo, type ToolAllowlistResult } from "./types.js";
import { type EmployeeCostScan } from "./cost.js";
export interface EmployeePaths {
    workspaceRoot: string;
    companyDir: string;
    employeeDir: string;
    metadataPath: string;
    settingsPath: string;
    agentsPath: string;
    sessionsDir: string;
    skillsDir: string;
    extensionsDir: string;
}
export declare function employeePaths(workspaceRoot: string, name: string): EmployeePaths;
export declare function validateEmployeeMetadata(value: unknown, expectedName?: string): EmployeeMetadata;
/**
 * Read only the permission block of an employee's `employee.json`.
 *
 * This is what the tool-call guard uses, so it deliberately avoids
 * `loadEmployee`: that path validates settings and generations and can even
 * repair a broken profile, and a tool call must never trigger writes or throw
 * while it is being authorized. Any problem (missing file, invalid JSON, bad
 * permission value, invalid name) falls back to `DEFAULT_PERMISSIONS`, where
 * `manage` is off — the guard fails closed.
 */
export declare function readEmployeePermissions(workspaceRoot: string, name: string): EmployeePermissions;
export declare function readEmployeeMetadata(employeeDir: string, expectedName?: string): EmployeeMetadata;
export declare function loadEmployee(workspaceRoot: string, name: string): LoadedEmployee;
export declare function listEmployeeNames(workspaceRoot: string): string[];
export declare function listEmployees(workspaceRoot: string): EmployeeListEntry[];
export declare function getEmployeeHistory(workspaceRoot: string, name: string): GenerationInspection[];
export declare function describeResource(employeeDir: string, name: "auth.json" | "models.json"): ResourceInfo;
export interface EmployeeDetails {
    employee: LoadedEmployee;
    allowlist: ToolAllowlistResult;
    resources: ResourceInfo[];
    currentGeneration: GenerationInspection;
    generationCount: number;
    sessionEntryCount: number;
    /** Deduplicated cost across every recorded generation (see src/cost.ts). */
    costScan: EmployeeCostScan;
}
export declare function getEmployeeDetails(workspaceRoot: string, name: string): EmployeeDetails;
export declare function readAgentsFile(employeeDir: string): string | undefined;
export declare function readAgentsFileOrThrow(employeeDir: string): string;
export declare function permissionsOf(metadata: EmployeeMetadata): EmployeePermissions;
export declare function toolsOf(metadata: EmployeeMetadata): EmployeeToolConfig;
//# sourceMappingURL=employee.d.ts.map