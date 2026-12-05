import { type Diagnostic, type EmployeePermissions, type EmployeeToolConfig, type RecruitEmployeeInput, type RecruitEmployeeResult, type ResourceLinkResult, type SkillInstallInput } from "./types.js";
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
export interface CreateEmployeeProfileOptions {
    workspaceRoot: string;
    companyDir: string;
    /** Profile directory to create. Must not exist yet; it may be a staging path. */
    employeeDir: string;
    /**
     * Employee directory baked into the generated wrapper identity. Defaults to
     * `employeeDir`; a clone passes the *published* path while writing into a
     * staging directory, so the wrapper never points at a temporary path.
     */
    identityEmployeeDir?: string;
    /** Employee name written into the metadata and the generated wrapper. */
    name: string;
    /** ISO timestamp used for metadata, the initial generation and the session header. */
    now: string;
    permissions: EmployeePermissions;
    tools: EmployeeToolConfig;
    settings: Record<string, unknown>;
    agentsMd: string;
    description: string;
    skills?: SkillInstallInput[];
    active?: boolean;
    globalAgentDir?: string;
    /** Extra warnings collected before the profile files are written. */
    warnings?: Diagnostic[];
}
export interface CreatedEmployeeProfile {
    /** Absolute path of the initial (gen-0001) session file. */
    sessionFile: string;
    resources: ResourceLinkResult[];
    warnings: Diagnostic[];
}
/**
 * Materialise a complete employee profile in `options.employeeDir`.
 *
 * The directory must not exist yet; it is created here and removed again when
 * any step fails, so a caller never observes a half-written profile. `recruit`
 * passes the final directory, `clone` passes a staging directory that is
 * published with a single `rename` once everything has been written.
 */
export declare function createEmployeeProfile(options: CreateEmployeeProfileOptions): CreatedEmployeeProfile;
export declare function recruitEmployee(input: RecruitEmployeeInput, options?: RecruitEmployeeOptions): RecruitEmployeeResult;
/** Read settings.json if present, used by update tests and future CLI commands. */
export declare function readEmployeeSettings(employeeDir: string): Record<string, unknown>;
export declare const neutralToolDefaults: string[];
//# sourceMappingURL=scaffold.d.ts.map