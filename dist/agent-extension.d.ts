import { getEmployeeDetails, getEmployeeHistory, listEmployees, loadEmployee, readEmployeePermissions } from "./employee.js";
import { consultMany, compactEmployee, delegateEmployee, delegateMany, getEmployeeStatus } from "./runtime.js";
import { recruitEmployee } from "./scaffold.js";
import { fireEmployee, updateEmployee } from "./operations.js";
import { type DelegateProgressUi } from "./progress.js";
import { cloneEmployeeLocked, fireEmployeeLocked, recruitEmployeeLocked, renameEmployeeLocked, updateEmployeeLocked } from "./management.js";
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
    /** Guard-only permission lookup (no generation recovery, fails closed). */
    readEmployeePermissions: typeof readEmployeePermissions;
    listEmployees: typeof listEmployees;
    getEmployeeDetails: typeof getEmployeeDetails;
    getEmployeeHistory: typeof getEmployeeHistory;
    /** Read-only live status of one employee (delegates to `rteam status`). */
    getEmployeeStatus: typeof getEmployeeStatus;
    delegateEmployee: typeof delegateEmployee;
    delegateMany: typeof delegateMany;
    consultMany: typeof consultMany;
    compactEmployee: typeof compactEmployee;
    recruitEmployee: typeof recruitEmployee;
    recruitEmployeeLocked: typeof recruitEmployeeLocked;
    updateEmployee: typeof updateEmployee;
    updateEmployeeLocked: typeof updateEmployeeLocked;
    fireEmployee: typeof fireEmployee;
    fireEmployeeLocked: typeof fireEmployeeLocked;
    renameEmployeeLocked: typeof renameEmployeeLocked;
    cloneEmployeeLocked: typeof cloneEmployeeLocked;
}
export interface RteamAgentOptions {
    operations?: Partial<RteamAgentOperations>;
    now?: () => Date;
}
export interface RteamPiApi {
    registerTool(definition: RteamToolDefinition): void;
    on(event: string, handler: (event: any, ctx: any) => unknown): () => void;
    appendEntry(customType: string, data?: unknown): string;
    /** Present in pi >= 1.7.0; optional so custom wrappers keep compiling. */
    setModel?(model: RteamExtensionModel): Promise<boolean>;
    /** Present in pi >= 1.7.0; optional so custom wrappers keep compiling. */
    getThinkingLevel?(): string;
    /** Present in pi >= 1.7.0; optional so custom wrappers keep compiling. */
    setThinkingLevel?(level: string): void;
}
/** Minimal pi `Model` shape used by the behaviour applier. */
export interface RteamExtensionModel {
    provider: string;
    id: string;
    name?: string;
}
/** Minimal pi `ctx.modelRegistry` shape used by the behaviour applier. */
export interface RteamModelRegistry {
    find?(provider: string, modelId: string): RteamExtensionModel | undefined;
    getAvailable?(): RteamExtensionModel[];
    getAll?(): RteamExtensionModel[];
}
/**
 * `RTEAM_APPLY_BEHAVIOR=0` disables applying the employee model/thinking.
 * rteam sets it for read-only `status` runs so status never writes a session.
 * Unset means "apply" (a hand-run `pi` in the employee agentDir behaves like
 * rteam, which is what Q1=A asks for).
 */
export declare function behaviorApplyEnabled(env?: NodeJS.ProcessEnv): boolean;
export interface RteamToolContext {
    mode: "tui" | "rpc" | "json" | "print";
    cwd: string;
    ui: DelegateProgressUi & {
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
    /**
     * Optional pi scheduling hint. rteam omits it so independent `rteam` calls in
     * one message (or one codemode script) can run in parallel; the employee FIFO
     * lock keeps same-employee work serialized.
     */
    executionMode?: "sequential" | "parallel";
    execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal | undefined, onUpdate: ((update: unknown) => void) | undefined, ctx: RteamToolContext): Promise<{
        content: Array<{
            type: "text";
            text: string;
        }>;
        details: Record<string, unknown>;
        isError?: boolean;
    }>;
}
export interface ApplyConfiguredBehaviorResult {
    status: "applied" | "skipped" | "failed";
    model?: string;
    thinking?: string;
    warnings: string[];
}
/**
 * Apply the employee-level model/thinking override through pi's public API.
 * Never throws: failures degrade to a warning plus "keep the current model".
 * When the model cannot be applied, thinking is not applied either (it would be
 * clamped against the wrong model); a thinking-only configuration still works.
 */
export declare function applyConfiguredBehavior(options: {
    settings: Record<string, unknown>;
    registry: RteamModelRegistry | undefined;
    currentModel: RteamExtensionModel | undefined;
    api: Pick<RteamPiApi, "setModel" | "getThinkingLevel" | "setThinkingLevel">;
}): Promise<ApplyConfiguredBehaviorResult>;
/**
 * Read the employee settings.json defensively and apply configured behaviour.
 * Exported for tests; the extension wires it to `session_start`.
 */
export declare function applyConfiguredBehaviorFromDisk(options: {
    identity: RteamAgentIdentity;
    registry: RteamModelRegistry | undefined;
    currentModel: RteamExtensionModel | undefined;
    api: Pick<RteamPiApi, "setModel" | "getThinkingLevel" | "setThinkingLevel">;
    notify: (message: string, type?: "info" | "warning" | "error") => void;
    env?: NodeJS.ProcessEnv;
}): Promise<ApplyConfiguredBehaviorResult>;
export declare function createRteamAgentExtension(identity: RteamAgentIdentity, options?: RteamAgentOptions): (pi: RteamPiApi) => void;
export default createRteamAgentExtension;
//# sourceMappingURL=agent-extension.d.ts.map