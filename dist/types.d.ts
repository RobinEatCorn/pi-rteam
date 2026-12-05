import type { ThinkingLevel } from "./thinking.js";
/** Public data model for rteam Phase 1. */
export declare const COMPANY_SCHEMA_VERSION: 1;
export declare const EMPLOYEE_SCHEMA_VERSION: 1;
export declare const SESSION_VERSION: 3;
export declare const COMPANY_DIR_NAME = ".rteam";
export declare const COMPANY_FILE = "company.json";
export declare const EMPLOYEE_FILE = "employee.json";
export declare const DEFAULT_EMPLOYEE_NAME_RE: RegExp;
export type DiagnosticSeverity = "error" | "warning" | "info";
export interface Diagnostic {
    severity: DiagnosticSeverity;
    code: string;
    message: string;
    field?: string;
}
export interface CompanyMetadata {
    schemaVersion: typeof COMPANY_SCHEMA_VERSION;
    createdAt: string;
    updatedAt: string;
}
export interface EmployeePermissions {
    /** May hand work to another employee. */
    delegate: boolean;
    /** May ask another employee a one-shot question without writing to their session. */
    consult: boolean;
    /** May request compaction of the caller's own session. */
    compactSelf: boolean;
    /** May request compaction of another employee's session. */
    compactOthers: boolean;
    /** May recruit/update/fire employees through the rteam tool. */
    manage: boolean;
}
export type EmployeePermission = keyof EmployeePermissions;
export interface EmployeeToolConfig {
    /**
     * Extra tool names enabled on top of the settings-derived tool set.
     * Entries may be plain (`grep`), `+name`, or `-name`; negative entries remove.
     */
    allow: string[];
    /** Tool names removed after allow/extensions are applied. `-name` is accepted. */
    deny: string[];
    /** Tool names registered by extensions shipped in this employee profile. */
    extensions: string[];
}
export type GenerationReason = "initial" | "compact" | "import" | "repair";
export type GenerationStatus = "current" | "archived";
export interface GenerationRecord {
    /** 1-based generation number. */
    index: number;
    /** Path relative to the employee directory, always under sessions/. */
    file: string;
    status: GenerationStatus;
    createdAt: string;
    archivedAt?: string;
    parentFile?: string | null;
    compactionId?: string | null;
    reason: GenerationReason;
}
export interface EmployeeGenerationState {
    /** 1-based current generation number. */
    current: number;
    /** Path relative to the employee directory. Kept in sync with `current`. */
    currentFile: string;
    /** All generations, oldest first. */
    generations: GenerationRecord[];
}
export interface EmployeeRuntimeState {
    lastActiveAt?: string | null;
    lastError?: {
        message: string;
        at: string;
    } | null;
}
export interface EmployeeMetadata {
    schemaVersion: typeof EMPLOYEE_SCHEMA_VERSION;
    name: string;
    description: string;
    createdAt: string;
    updatedAt: string;
    active: boolean;
    firedAt?: string | null;
    generation: EmployeeGenerationState;
    permissions: EmployeePermissions;
    tools: EmployeeToolConfig;
    runtime?: EmployeeRuntimeState;
}
export interface LoadedEmployee {
    workspaceRoot: string;
    companyDir: string;
    employeeDir: string;
    metadataPath: string;
    settingsPath: string;
    agentsPath: string;
    currentGenerationPath: string;
    metadata: EmployeeMetadata;
    /** Parsed settings.json; an absent file is represented as {}. */
    settings: Record<string, unknown>;
    warnings: Diagnostic[];
}
export interface InitCompanyResult {
    workspaceRoot: string;
    companyDir: string;
    metadata: CompanyMetadata;
    /** False when an existing initialized company was returned. */
    created: boolean;
}
export interface RecruitEmployeeInput {
    name: string;
    description?: string;
    permissions?: Partial<EmployeePermissions>;
    tools?: Partial<EmployeeToolConfig>;
    /** Extra pi settings merged over the generated defaults. */
    settings?: Record<string, unknown>;
    /** Replaces the neutral generated AGENTS.md. */
    agentsMd?: string;
    model?: {
        provider?: string;
        modelId?: string;
    };
    /**
     * Writes `settings.defaultThinkingLevel`. When omitted, pi keeps its own
     * per-model / global default resolution.
     */
    thinking?: ThinkingLevel;
    skills?: SkillInstallInput[];
}
export interface SkillInstallInput {
    /** Directory containing SKILL.md and optional supporting files. */
    sourceDir: string;
    /** Defaults to the source directory basename. */
    name?: string;
}
export interface ResourceInfo {
    name: "auth.json" | "models.json";
    exists: boolean;
    kind: "file" | "symlink" | "missing" | "other";
    target?: string;
}
export interface ResourceLinkResult {
    resource: "auth.json" | "models.json";
    status: "symlink" | "copy" | "missing" | "skipped" | "error";
    source: string;
    target: string;
    error?: string;
}
export interface RecruitEmployeeResult {
    employee: LoadedEmployee;
    sessionFile: string;
    resources: ResourceLinkResult[];
    warnings: Diagnostic[];
}
export interface CloneEmployeeInput {
    /** Name of the new employee. Must differ from the source name. */
    name: string;
    /** Replaces the copied description. */
    description?: string;
    /** Merged over the copied permissions. */
    permissions?: Partial<EmployeePermissions>;
    /** Merged over the copied tool configuration. */
    tools?: Partial<EmployeeToolConfig>;
    /** Deep-merged over the copied (filtered) settings. */
    settings?: Record<string, unknown>;
    /** Replaces the copied AGENTS.md. */
    agentsMd?: string;
    /** Copy non-generated files from the source `extensions/` directory. */
    withExtensions?: boolean;
    globalAgentDir?: string;
    now?: Date;
}
export interface CloneEmployeeResult {
    source: string;
    name: string;
    employeeDir: string;
    sessionFile: string;
    generation: number;
    resources: ResourceLinkResult[];
    /** Human-readable list of what the clone carries over from the source. */
    copied: string[];
    /** Files copied out of the source `extensions/` directory (opt-in). */
    copiedExtensions: string[];
    /** Source top-level entries that were deliberately not copied. */
    excluded: string[];
    warnings: Diagnostic[];
}
export interface UpdateEmployeeInput {
    description?: string;
    permissions?: Partial<EmployeePermissions>;
    /** Each provided field replaces that field; omitted fields are unchanged. */
    tools?: Partial<EmployeeToolConfig>;
    /** Deep-merged over settings.json. Arrays are replaced. */
    settings?: Record<string, unknown>;
    /** Replaces AGENTS.md. */
    agentsMd?: string;
    /**
     * Set both provider and model; `null` removes the employee-level model override.
     * Individual fields may be null to remove one setting.
     */
    model?: {
        provider?: string | null;
        modelId?: string | null;
    } | null;
    /**
     * Sets `settings.defaultThinkingLevel`; `null` removes the employee-level
     * thinking override (the key is deleted, unlike `settings: { defaultThinkingLevel: null }`).
     */
    thinking?: ThinkingLevel | null;
    skills?: {
        install?: SkillInstallInput[];
        remove?: string[];
    };
}
export interface UpdateEmployeeResult {
    employee: LoadedEmployee;
    changed: string[];
    cacheInvalidation: string[];
    warnings: Diagnostic[];
}
export interface FireEmployeeInput {
    purge?: boolean;
    /** Must be true when purge is true. */
    confirmPurge?: boolean;
}
export interface FireEmployeeResult {
    name: string;
    employeeDir: string;
    purged: boolean;
    active: boolean;
    firedAt?: string;
}
export interface ToolAllowlistResult {
    tools: string[];
    diagnostics: Diagnostic[];
    errors: Diagnostic[];
    warnings: Diagnostic[];
}
export interface GenerationInspection {
    record: GenerationRecord;
    absolutePath: string;
    exists: boolean;
    size: number;
    valid: boolean;
    header?: SessionHeader;
    entryCount: number;
    compactionCount: number;
    lastEntryTimestamp?: string;
    error?: string;
}
export interface EmployeeListEntry {
    name: string;
    employee?: LoadedEmployee;
    error?: string;
}
export interface SessionHeader {
    type: "session";
    version: 3;
    id: string;
    timestamp: string;
    cwd: string;
    parentSession?: string;
}
export interface SessionEntryLike {
    type: string;
    id?: string;
    parentId?: string | null;
    timestamp?: string;
    [key: string]: unknown;
}
/** Minimal cross-process employee lock surface. Implemented in task group 3. */
export interface EmployeeLock {
    acquire(options?: LockAcquireOptions): Promise<LockHandle>;
    /**
     * Non-blocking single attempt. Resolves to a handle when the lock was taken,
     * or `undefined` when another process holds it or is queued ahead.
     */
    tryAcquire(options?: LockAcquireOptions): Promise<LockHandle | undefined>;
}
export interface LockAcquireOptions {
    timeoutMs?: number;
    staleMs?: number;
    signal?: AbortSignal;
}
export interface LockHandle {
    readonly employeeName: string;
    readonly owner: LockOwner;
    release(): Promise<void>;
}
export interface LockOwner {
    employee: string;
    pid: number;
    host: string;
    ticket: string;
    startedAt: string;
}
//# sourceMappingURL=types.d.ts.map