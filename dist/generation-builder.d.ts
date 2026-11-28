import { type GenerationRecord, type LoadedEmployee, type SessionHeader } from "./types.js";
import { validateGenerationIndex } from "./names.js";
export interface BuildGenerationOptions {
    employeeDir: string;
    workspaceRoot: string;
    oldSessionPath: string;
    oldRecord: GenerationRecord;
    newIndex: number;
    now?: Date;
    sessionId?: string;
}
export interface BuiltGeneration {
    record: GenerationRecord;
    absolutePath: string;
    header: SessionHeader;
    compactionId: string;
}
export interface CommitGenerationOptions {
    now?: Date;
    /** Remove the new file if the metadata pointer cannot be updated. Defaults to true. */
    rollbackFileOnFailure?: boolean;
}
/**
 * Build a B2 generation file:
 * new header + retained messages + one compaction entry (without the old
 * systemMessage checkpoint) + entries after the compaction. The old file is
 * never modified.
 */
export declare function buildGenerationFromCompaction(options: BuildGenerationOptions): BuiltGeneration;
/** Atomically archive the old generation and point employee.json at the new one. */
export declare function commitGeneration(workspaceRoot: string, employeeName: string, built: BuiltGeneration, options?: CommitGenerationOptions): LoadedEmployee;
export declare function buildAndCommitGeneration(input: {
    workspaceRoot: string;
    employeeName: string;
    newIndex: number;
    now?: Date;
}): {
    built: BuiltGeneration;
    employee: LoadedEmployee;
};
/** Discover the next generation index from employee paths; helper for callers. */
export declare function nextGenerationIndexForEmployee(employee: LoadedEmployee): number;
/** Resolve the current session path without loading settings. */
export declare function currentSessionPath(workspaceRoot: string, employeeName: string): string;
export { validateGenerationIndex };
//# sourceMappingURL=generation-builder.d.ts.map