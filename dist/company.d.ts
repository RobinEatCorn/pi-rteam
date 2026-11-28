import { type CompanyMetadata, type InitCompanyResult } from "./types.js";
export interface CompanyPaths {
    workspaceRoot: string;
    companyDir: string;
    companyFile: string;
    employeesDir: string;
}
export declare function companyPaths(workspaceRoot: string): CompanyPaths;
/**
 * Walk from startDir to the filesystem root and return the workspace containing
 * an initialized .rteam directory. A .rteam directory without company.json is
 * treated as a broken company rather than silently skipping a level.
 */
export declare function findCompanyRoot(startDir?: string): CompanyPaths;
export declare function discoverOrThrow(startDir?: string): CompanyPaths;
export declare function validateCompanyMetadata(value: unknown, source?: string): CompanyMetadata;
export declare function loadCompany(workspaceRoot: string): CompanyMetadata;
export declare function readCompanyAt(companyDir: string): CompanyMetadata;
export interface InitCompanyOptions {
    /** Defaults to process.cwd(). */
    workspaceRoot?: string;
    /** Timestamp override for deterministic tests. */
    now?: Date;
}
/**
 * Create .rteam/company.json and the employees directory.
 *
 * Existing initialized companies are rejected rather than silently overwritten.
 * An empty .rteam directory is accepted for convenience after an interrupted
 * init; a non-empty directory without company.json is rejected.
 */
export declare function initCompany(options?: InitCompanyOptions): InitCompanyResult;
/** Idempotent initialization used by tests and future `rteam init --yes`. */
export declare function ensureCompany(options?: InitCompanyOptions): InitCompanyResult;
//# sourceMappingURL=company.d.ts.map