import type { EmployeeMetadata } from "./types.js";
export declare const COMPACT_REQUEST_FILE = "compact-request.json";
export declare const COMPACT_REQUEST_SCHEMA_VERSION: 1;
export interface CompactRequest {
    schemaVersion: typeof COMPACT_REQUEST_SCHEMA_VERSION;
    employee: string;
    requestedAt: string;
    reason: "self";
    mode: "rpc" | "tui";
}
/** The rteam-agent extension and the RPC delegate supervisor share this path. */
export declare function compactRequestPath(employeeDir: string): string;
export declare function readCompactRequest(employeeDir: string): CompactRequest | undefined;
export declare function writeCompactRequest(employeeDir: string, request: CompactRequest): string;
export declare function removeCompactRequest(employeeDir: string): void;
export declare function createCompactRequest(metadata: Pick<EmployeeMetadata, "name">, mode: CompactRequest["mode"], now?: Date): CompactRequest;
//# sourceMappingURL=compact-request.d.ts.map