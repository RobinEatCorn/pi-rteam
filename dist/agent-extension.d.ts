import { getEmployeeDetails, getEmployeeHistory, listEmployees, loadEmployee } from "./employee.js";
import { consultMany, compactEmployee, delegateEmployee } from "./runtime.js";
import { recruitEmployee } from "./scaffold.js";
import { fireEmployee, updateEmployee } from "./operations.js";
/**
 * The generated employee wrapper supplies these values. The model can never
 * choose the caller identity through tool arguments.
 */
export interface RteamAgentIdentity {
    employee: string;
    workspaceRoot: string;
    companyDir: string;
    employeeDir: string;
}
export interface RteamAgentOperations {
    loadEmployee: typeof loadEmployee;
    listEmployees: typeof listEmployees;
    getEmployeeDetails: typeof getEmployeeDetails;
    getEmployeeHistory: typeof getEmployeeHistory;
    delegateEmployee: typeof delegateEmployee;
    consultMany: typeof consultMany;
    compactEmployee: typeof compactEmployee;
    recruitEmployee: typeof recruitEmployee;
    updateEmployee: typeof updateEmployee;
    fireEmployee: typeof fireEmployee;
}
export interface RteamAgentOptions {
    operations?: Partial<RteamAgentOperations>;
    now?: () => Date;
}
export interface RteamPiApi {
    registerTool(definition: RteamToolDefinition): void;
    on(event: string, handler: (event: any, ctx: any) => unknown): () => void;
    appendEntry(customType: string, data?: unknown): string;
}
export interface RteamToolContext {
    mode: "tui" | "rpc" | "json" | "print";
    cwd: string;
    ui: {
        notify(message: string, type?: "info" | "warning" | "error"): void;
    };
    compact(options: {
        customInstructions?: string;
        onComplete?: (result: unknown) => void;
        onError?: (error: Error) => void;
    }): void;
    abort?(): void;
    shutdown(): void;
}
export interface RteamToolDefinition {
    name: string;
    label: string;
    description: string;
    promptSnippet: string;
    promptGuidelines: string[];
    parameters: Record<string, unknown>;
    executionMode: "sequential";
    execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: ((update: unknown) => void) | undefined, ctx: RteamToolContext): Promise<{
        content: Array<{
            type: "text";
            text: string;
        }>;
        details: Record<string, unknown>;
        isError?: boolean;
    }>;
}
export declare function createRteamAgentExtension(identity: RteamAgentIdentity, options?: RteamAgentOptions): (pi: RteamPiApi) => void;
export default createRteamAgentExtension;
//# sourceMappingURL=agent-extension.d.ts.map