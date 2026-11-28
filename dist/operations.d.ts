import { type FireEmployeeInput, type FireEmployeeResult, type UpdateEmployeeInput, type UpdateEmployeeResult } from "./types.js";
export interface UpdateEmployeeOptions {
    now?: Date;
}
export declare function parseModelSpec(spec: string): {
    provider?: string;
    modelId: string;
};
export declare function updateEmployee(workspaceRoot: string, name: string, input: UpdateEmployeeInput, options?: UpdateEmployeeOptions): UpdateEmployeeResult;
export declare function fireEmployee(workspaceRoot: string, name: string, input?: FireEmployeeInput, options?: {
    now?: Date;
}): FireEmployeeResult;
//# sourceMappingURL=operations.d.ts.map