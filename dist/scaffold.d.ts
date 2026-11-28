import { type RecruitEmployeeInput, type RecruitEmployeeResult } from "./types.js";
export interface RecruitEmployeeOptions {
    workspaceRoot?: string;
    /** Directory containing the global auth.json/models.json. Defaults to ~/.pi/agent. */
    globalAgentDir?: string;
    now?: Date;
}
export declare const RTEAM_AGENT_EXTENSION_FILE = "rteam-agent.ts";
/**
 * First line of every wrapper rteam generates. A file without it is treated as
 * operator-owned and is never overwritten (see {@link isGeneratedAgentExtension}).
 */
export declare const RTEAM_GENERATED_MARKER = "@rteam-generated";
export interface AgentExtensionIdentity {
    employee: string;
    workspaceRoot: string;
    companyDir: string;
    employeeDir: string;
}
/**
 * Resolve the module the generated wrapper imports. In a built package this is
 * dist/agent-extension.js; when tests or development run the TypeScript source
 * directly it is src/agent-extension.ts.
 */
export declare function agentExtensionModuleUrl(): string;
export declare function renderRteamAgentExtension(identity: AgentExtensionIdentity): string;
/**
 * True when the employee's `rteam-agent.ts` is either absent (rteam would create
 * it) or still the generated wrapper. A customised file returns `false`; rteam
 * must not silently move such an employee, because the file embeds the identity.
 */
export declare function isGeneratedAgentExtension(employeeDir: string): boolean;
export declare function ensureRteamAgentExtension(identity: AgentExtensionIdentity): {
    path: string;
    written: boolean;
    skippedCustom: boolean;
};
export declare function agentExtensionIdentity(workspaceRoot: string, name: string): AgentExtensionIdentity;
export declare function defaultGlobalAgentDir(env?: NodeJS.ProcessEnv): string;
export declare function renderAgentsMd(name: string): string;
/**
 * Tools a newly recruited employee gets by default.
 *
 * `codemode` is a pi 1.7 built-in extension tool: listing it in `defaultTools`
 * (or `--tools`) activates the built-in extension, and `codemode.mode` stays at
 * pi's default `on`, so `read`/`bash`/`edit`/`write` remain directly declared.
 * Existing employees are never backfilled; use `rteam update <name>
 * --tool-allow codemode` to opt in.
 */
export declare const DEFAULT_EMPLOYEE_TOOL_NAMES: readonly string[];
export declare function defaultEmployeeSettings(): Record<string, unknown>;
/** Copy a skill directory into an employee profile through a temp directory + rename. */
export declare function installSkillFromDir(employeeDir: string, sourceDir: string, name?: string): string;
export declare function removeSkillFromEmployee(employeeDir: string, name: string): void;
export declare function recruitEmployee(input: RecruitEmployeeInput, options?: RecruitEmployeeOptions): RecruitEmployeeResult;
/** Read settings.json if present, used by update tests and future CLI commands. */
export declare function readEmployeeSettings(employeeDir: string): Record<string, unknown>;
export declare const neutralToolDefaults: string[];
//# sourceMappingURL=scaffold.d.ts.map