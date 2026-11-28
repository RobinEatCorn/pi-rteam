import { type GenerationInspection, type GenerationRecord, type SessionEntryLike, type SessionHeader } from "./types.js";
export interface CreateSessionHeaderOptions {
    id?: string;
    timestamp?: string;
    parentSession?: string;
}
export declare function createSessionHeader(workspaceRoot: string, options?: CreateSessionHeaderOptions): SessionHeader;
export declare function serializeSessionHeader(header: SessionHeader): string;
export declare function validateSessionHeader(value: unknown, source?: string): SessionHeader;
export declare function readSessionHeader(path: string): SessionHeader;
export interface SessionFileInspection {
    header: SessionHeader;
    entries: SessionEntryLike[];
    invalidLines: number;
    compactionCount: number;
    lastEntryTimestamp?: string;
}
/** Parse a v3 session file line-by-line; malformed lines are counted, not silently ignored. */
export declare function inspectSessionFile(path: string): SessionFileInspection;
export interface InitialGeneration {
    record: GenerationRecord;
    file: string;
    header: SessionHeader;
}
export declare function createInitialGeneration(input: {
    employeeDir: string;
    workspaceRoot: string;
    index?: number;
    now?: Date;
    id?: string;
}): InitialGeneration;
export declare function inspectGeneration(employeeDir: string, record: GenerationRecord): GenerationInspection;
//# sourceMappingURL=generation.d.ts.map