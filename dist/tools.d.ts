import type { Diagnostic, EmployeeToolConfig, ToolAllowlistResult } from "./types.js";
export declare const RTEAM_TOOL_NAME = "rteam";
/** Matches pi's built-in default selection. */
export declare const PI_DEFAULT_TOOL_NAMES: readonly string[];
/** Built-in tool names shipped by pi 1.7 (superset of the default selection). */
export declare const KNOWN_BUILTIN_TOOL_NAMES: readonly string[];
/**
 * Resolve settings.defaultTools using pi's semantics:
 * plain names replace the default set; +name/-name modify the current set.
 */
export declare function resolveSettingsDefaultTools(settings: Record<string, unknown>, diagnostics?: Diagnostic[]): string[];
export declare function validateToolConfig(value: unknown): EmployeeToolConfig;
export declare function mergeToolConfig(base: EmployeeToolConfig, patch: Partial<EmployeeToolConfig> | undefined): EmployeeToolConfig;
export declare function defaultToolConfig(): EmployeeToolConfig;
export declare function computeToolAllowlist(input: {
    settings: Record<string, unknown>;
    employeeTools?: Partial<EmployeeToolConfig>;
    knownTools?: readonly string[];
}): ToolAllowlistResult;
//# sourceMappingURL=tools.d.ts.map