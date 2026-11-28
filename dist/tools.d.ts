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
/**
 * Tool policy for a **trusted project** launch.
 *
 * In trusted mode rteam does not pass pi's `--tools` (a registry-level hard filter
 * that hides extension tools registered at runtime, so an unknown project plugin
 * could never be activated). Instead the deny list is forwarded through
 * `--exclude-tools`, which accepts exact names and `*` globs.
 *
 * Consequences, documented in the README:
 * - `tools.allow` cannot act as a whitelist here: there is no allowlist to filter.
 *   A non-empty allow list is reported as a warning and otherwise ignored
 *   (deny-only semantics).
 * - `rteam` must stay available, so deny entries that would remove it (exact or via
 *   a glob) are dropped with a warning.
 */
export interface TrustedToolPolicy {
    /** Values for `--exclude-tools`; empty means "do not pass the flag". */
    excludeTools: string[];
    /** True when deny entries were dropped to protect the `rteam` tool. */
    protectedRteam: boolean;
    diagnostics: Diagnostic[];
    errors: Diagnostic[];
    warnings: Diagnostic[];
}
/** Match a pi tool name against a deny entry (exact, or `*` glob). */
export declare function matchesToolPattern(pattern: string, name: string): boolean;
export declare function computeTrustedToolPolicy(input: {
    employeeTools?: Partial<EmployeeToolConfig>;
}): TrustedToolPolicy;
//# sourceMappingURL=tools.d.ts.map