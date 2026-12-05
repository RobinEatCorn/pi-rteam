import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  EMPLOYEE_SCHEMA_VERSION,
  type Diagnostic,
  type EmployeeMetadata,
  type EmployeePermissions,
  type EmployeeToolConfig,
  type RecruitEmployeeInput,
  type RecruitEmployeeResult,
  type ResourceLinkResult,
  type SkillInstallInput,
} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { companyPaths, findCompanyRoot, loadCompany } from "./company.js";
import {
  deepMerge,
  ensureDir,
  isPlainObject,
  readJsonIfExists,
  writeFileAtomicSync,
  writeJsonAtomicSync,
} from "./fs-utils.js";
import { createInitialGeneration } from "./generation.js";
import { validateEmployeeName, validateSkillName } from "./names.js";
import { DEFAULT_PERMISSIONS, mergePermissions } from "./permissions.js";
import { computeToolAllowlist, defaultToolConfig, mergeToolConfig, PI_DEFAULT_TOOL_NAMES as DEFAULT_TOOLS } from "./tools.js";
import { employeePaths, loadEmployee } from "./employee.js";
import { parseThinkingLevel } from "./thinking.js";
import { randomBytes } from "node:crypto";

export interface RecruitEmployeeOptions {
  workspaceRoot?: string;
  /** Directory containing the global auth.json/models.json. Defaults to ~/.pi/agent. */
  globalAgentDir?: string;
  now?: Date;
}


export const RTEAM_AGENT_EXTENSION_FILE = "rteam-agent.ts";
/**
 * First line of every wrapper rteam generates. A file without it is treated as
 * operator-owned and is never overwritten (see {@link isGeneratedAgentExtension}).
 */
export const RTEAM_GENERATED_MARKER = "@rteam-generated";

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
export function agentExtensionModuleUrl(): string {
  const source = import.meta.url.endsWith(".ts");
  const target = source
    ? fileURLToPath(new URL("./agent-extension.ts", import.meta.url))
    : fileURLToPath(new URL("./agent-extension.js", import.meta.url));
  if (existsSync(target)) return pathToFileURL(target).href;
  const fallback = source
    ? fileURLToPath(new URL("./agent-extension.js", import.meta.url))
    : fileURLToPath(new URL("./agent-extension.ts", import.meta.url));
  return pathToFileURL(fallback).href;
}

export function renderRteamAgentExtension(identity: AgentExtensionIdentity): string {
  return `// ${RTEAM_GENERATED_MARKER}: managed by rteam; rteam update may regenerate this file.
import { createRteamAgentExtension } from ${JSON.stringify(agentExtensionModuleUrl())};

export default createRteamAgentExtension(${JSON.stringify(identity, null, 2)});
`;
}

/**
 * True when the employee's `rteam-agent.ts` is either absent (rteam would create
 * it) or still the generated wrapper. A customised file returns `false`; rteam
 * must not silently move such an employee, because the file embeds the identity.
 */
export function isGeneratedAgentExtension(employeeDir: string): boolean {
  const path = join(employeeDir, "extensions", RTEAM_AGENT_EXTENSION_FILE);
  if (!existsSync(path)) return true;
  try {
    return readFileSync(path, "utf8").includes(RTEAM_GENERATED_MARKER);
  } catch {
    return false;
  }
}

export function ensureRteamAgentExtension(
  identity: AgentExtensionIdentity,
): { path: string; written: boolean; skippedCustom: boolean } {
  const extensionsDir = join(identity.employeeDir, "extensions");
  ensureDir(extensionsDir);
  const path = join(extensionsDir, RTEAM_AGENT_EXTENSION_FILE);
  const desired = renderRteamAgentExtension(identity);
  if (existsSync(path)) {
    const current = readFileSync(path, "utf8");
    if (current === desired) return { path, written: false, skippedCustom: false };
    if (!current.includes(RTEAM_GENERATED_MARKER)) {
      return { path, written: false, skippedCustom: true };
    }
  }
  writeFileAtomicSync(path, desired, { overwrite: true, mode: 0o600 });
  return { path, written: true, skippedCustom: false };
}

export function agentExtensionIdentity(workspaceRoot: string, name: string): AgentExtensionIdentity {
  const paths = employeePaths(workspaceRoot, name);
  return {
    employee: validateEmployeeName(name),
    workspaceRoot: paths.workspaceRoot,
    companyDir: paths.companyDir,
    employeeDir: paths.employeeDir,
  };
}

export function defaultGlobalAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.RTEAM_GLOBAL_AGENT_DIR;
  return override && override.length > 0 ? resolve(override) : join(homedir(), ".pi", "agent");
}

export function renderAgentsMd(name: string): string {
  return `# ${name}

You are ${name}, a persistent pi agent working in this workspace.

This directory is your pi agent profile: your model, tools, skills, extensions,
and session history live here. Your operator configures your role and
permissions in \`employee.json\` and \`settings.json\`; do not assume a fixed
organizational role.

## Working agreements

- Work in the workspace and leave the repository in a clear state.
- Do not modify \`.rteam/\` directly unless your \`manage\` permission allows it.
  The rteam guard blocks \`write\`/\`edit\` (and obvious \`bash\` writes) inside
  \`.rteam/\` for every employee whose \`manage\` permission is off; only
  \`rteam update --permission manage=true\` grants it, and this file grants
  nothing. If a write is blocked, ask an operator instead of working around it.
- Use the \`rteam\` tool for collaboration when your permissions allow it.
- Report what you changed, what you verified, and any unresolved risk.
`;
}

/**
 * Tools a newly recruited employee gets by default.
 *
 * `codemode` is a pi 1.7 built-in extension tool: listing it in `defaultTools`
 * (or `--tools`) activates the built-in extension, and `codemode.mode` stays at
 * pi's default `on`, so `read`/`bash`/`edit`/`write` remain directly declared.
 * Existing employees are never backfilled; use `rteam update <name>
 * --tool-allow codemode` to opt in.
 */
export const DEFAULT_EMPLOYEE_TOOL_NAMES: readonly string[] = [...DEFAULT_TOOLS, "codemode"];

export function defaultEmployeeSettings(): Record<string, unknown> {
  return {
    defaultTools: [...DEFAULT_EMPLOYEE_TOOL_NAMES],
    compaction: { enabled: false },
  };
}

function modelSettings(model: RecruitEmployeeInput["model"]): Record<string, unknown> {
  if (!model) return {};
  const result: Record<string, unknown> = {};
  if (model.provider !== undefined) result.defaultProvider = model.provider;
  if (model.modelId !== undefined) result.defaultModel = model.modelId;
  return result;
}

function thinkingSettings(thinking: RecruitEmployeeInput["thinking"]): Record<string, unknown> {
  if (thinking === undefined) return {};
  return { defaultThinkingLevel: parseThinkingLevel(thinking, "thinking") };
}

function validateStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new RteamError("INVALID_INPUT", `${field} must be an array of strings`);
  }
  return [...value] as string[];
}

function validateInputSettings(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new RteamError("INVALID_INPUT", "settings must be a JSON object");
  }
  return value;
}

function buildInitialSettings(input: RecruitEmployeeInput): Record<string, unknown> {
  const withBehavior = deepMerge(defaultEmployeeSettings(), modelSettings(input.model));
  const withThinking = deepMerge(withBehavior, thinkingSettings(input.thinking));
  return deepMerge(withThinking, validateInputSettings(input.settings));
}

function buildPermissions(input: Partial<EmployeePermissions> | undefined): EmployeePermissions {
  return mergePermissions({ ...DEFAULT_PERMISSIONS }, input);
}

function buildTools(input: Partial<EmployeeToolConfig> | undefined): EmployeeToolConfig {
  if (input?.allow !== undefined) validateStringArray(input.allow, "tools.allow");
  if (input?.deny !== undefined) validateStringArray(input.deny, "tools.deny");
  if (input?.extensions !== undefined) validateStringArray(input.extensions, "tools.extensions");
  return mergeToolConfig(defaultToolConfig(), input);
}

function ensureCompanyForWrite(workspaceRoot?: string) {
  const root = workspaceRoot === undefined ? findWorkspace() : resolve(workspaceRoot);
  const paths = companyPaths(root);
  loadCompany(paths.workspaceRoot);
  return paths;
}

function findWorkspace(): string {
  return findCompanyRoot(process.cwd()).workspaceRoot;
}

function copyFileAtomic(source: string, target: string): void {
  const content = readFileSync(source);
  ensureDir(dirname(target));
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
    renameSync(tmp, target);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    throw error;
  }
}

function linkOrCopyResource(input: {
  employeeDir: string;
  globalAgentDir: string;
  resource: "auth.json" | "models.json";
}): { result: ResourceLinkResult; warnings: Diagnostic[] } {
  const source = join(input.globalAgentDir, input.resource);
  const target = join(input.employeeDir, input.resource);
  const base = { resource: input.resource, source, target };
  if (resolve(source) === resolve(target)) {
    return {
      result: { ...base, status: "skipped" },
      warnings: [
        {
          severity: "warning",
          code: "resource-self-link",
          message: `Not linking ${input.resource}: employee profile is the global agent directory`,
        },
      ],
    };
  }
  if (!existsSync(source)) {
    return {
      result: { ...base, status: "missing" },
      warnings: [
        {
          severity: "warning",
          code: "resource-missing",
          message: `Global ${input.resource} not found at ${source}; employee will need credentials configured separately`,
        },
      ],
    };
  }
  if (existsSync(target)) {
    return {
      result: { ...base, status: "skipped" },
      warnings: [
        {
          severity: "warning",
          code: "resource-exists",
          message: `${target} already exists; left untouched`,
        },
      ],
    };
  }

  try {
    symlinkSync(source, target, "file");
    return { result: { ...base, status: "symlink" }, warnings: [] };
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    if (!["EPERM", "EACCES", "ENOSYS", "EINVAL"].includes(code)) {
      return {
        result: { ...base, status: "error", error: asErrorMessage(error) },
        warnings: [
          {
            severity: "warning",
            code: "resource-link-error",
            message: `Could not link ${input.resource}: ${asErrorMessage(error)}`,
          },
        ],
      };
    }
    try {
      copyFileAtomic(source, target);
      return {
        result: { ...base, status: "copy" },
        warnings: [
          {
            severity: "warning",
            code: "resource-copied",
            message: `Symlink unavailable; copied ${input.resource} (plaintext credential risk)`,
          },
        ],
      };
    } catch (copyError) {
      return {
        result: { ...base, status: "error", error: asErrorMessage(copyError) },
        warnings: [
          {
            severity: "warning",
            code: "resource-copy-error",
            message: `Could not copy ${input.resource}: ${asErrorMessage(copyError)}`,
          },
        ],
      };
    }
  }
}

function assertSkillSource(sourceDir: string): string {
  const source = resolve(sourceDir);
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new RteamError("SKILL_NOT_FOUND", `Skill directory not found: ${source}`);
  }
  if (!existsSync(join(source, "SKILL.md"))) {
    throw new RteamError("SKILL_INVALID", `Skill directory must contain SKILL.md: ${source}`);
  }
  return source;
}

/** Copy a skill directory into an employee profile through a temp directory + rename. */
export function installSkillFromDir(
  employeeDir: string,
  sourceDir: string,
  name?: string,
): string {
  const source = assertSkillSource(sourceDir);
  const skillName = validateSkillName(name ?? basename(source));
  const skillsDir = join(employeeDir, "skills");
  const destination = join(skillsDir, skillName);
  if (existsSync(destination)) {
    throw new RteamError("SKILL_ALREADY_EXISTS", `Skill "${skillName}" already exists in ${skillsDir}`);
  }
  ensureDir(skillsDir);
  const tmp = join(skillsDir, `.tmp-${skillName}-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    cpSync(source, tmp, { recursive: true, dereference: false, errorOnExist: true });
    renameSync(tmp, destination);
    ensureDir(destination);
    return destination;
  } catch (error) {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // ignore
    }
    throw new RteamError("SKILL_INVALID", `Could not install skill "${skillName}": ${asErrorMessage(error)}`, {
      cause: error,
    });
  }
}

export function removeSkillFromEmployee(employeeDir: string, name: string): void {
  const skillName = validateSkillName(name);
  const destination = join(employeeDir, "skills", skillName);
  if (!existsSync(destination)) {
    throw new RteamError("SKILL_NOT_FOUND", `Skill "${skillName}" does not exist`);
  }
  rmSync(destination, { recursive: true, force: true });
}

function installSkills(employeeDir: string, skills: SkillInstallInput[] | undefined): void {
  for (const skill of skills ?? []) {
    installSkillFromDir(employeeDir, skill.sourceDir, skill.name);
  }
}

function writePlaceholder(path: string): void {
  writeFileAtomicSync(path, "", { overwrite: false, mode: 0o600 });
}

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
export function createEmployeeProfile(
  options: CreateEmployeeProfileOptions,
): CreatedEmployeeProfile {
  const { employeeDir, name } = options;
  const now = options.now;

  try {
    mkdirSync(employeeDir, { recursive: false });
  } catch (error) {
    throw new RteamError("EMPLOYEE_ALREADY_EXISTS", `Cannot create employee directory ${employeeDir}: ${asErrorMessage(error)}`, {
      cause: error,
    });
  }

  const warnings: Diagnostic[] = [...(options.warnings ?? [])];
  const resources: ResourceLinkResult[] = [];
  let sessionFile: string;
  try {
    ensureDir(join(employeeDir, "sessions"));
    ensureDir(join(employeeDir, "skills"));
    ensureDir(join(employeeDir, "extensions"));
    writePlaceholder(join(employeeDir, "skills", ".gitkeep"));
    writePlaceholder(join(employeeDir, "extensions", ".gitkeep"));
    // A fresh profile has no wrapper yet, so writing it directly is equivalent
    // to `ensureRteamAgentExtension` - but it lets a clone bake the published
    // directory into the identity while the files are still staged.
    writeFileAtomicSync(
      join(employeeDir, "extensions", RTEAM_AGENT_EXTENSION_FILE),
      renderRteamAgentExtension({
        employee: name,
        workspaceRoot: options.workspaceRoot,
        companyDir: options.companyDir,
        employeeDir: options.identityEmployeeDir ?? employeeDir,
      }),
      { overwrite: true, mode: 0o600 },
    );

    const initial = createInitialGeneration({
      employeeDir,
      workspaceRoot: options.workspaceRoot,
      index: 1,
      now: new Date(now),
    });
    sessionFile = join(employeeDir, initial.file);
    writeFileAtomicSync(join(employeeDir, "AGENTS.md"), options.agentsMd, { overwrite: false, mode: 0o600 });
    writeJsonAtomicSync(join(employeeDir, "settings.json"), options.settings, { overwrite: false, mode: 0o600 });
    installSkills(employeeDir, options.skills);

    const globalAgentDir = resolve(options.globalAgentDir ?? defaultGlobalAgentDir());
    for (const resource of ["auth.json", "models.json"] as const) {
      const linked = linkOrCopyResource({ employeeDir, globalAgentDir, resource });
      resources.push(linked.result);
      warnings.push(...linked.warnings);
    }

    const metadata: EmployeeMetadata = {
      schemaVersion: EMPLOYEE_SCHEMA_VERSION,
      name,
      description: options.description,
      createdAt: now,
      updatedAt: now,
      active: options.active ?? true,
      generation: {
        current: 1,
        currentFile: initial.file,
        generations: [initial.record],
      },
      permissions: options.permissions,
      tools: options.tools,
      runtime: { lastActiveAt: null },
    };
    writeJsonAtomicSync(join(employeeDir, "employee.json"), metadata, { overwrite: false, mode: 0o600 });
  } catch (error) {
    try {
      rmSync(employeeDir, { recursive: true, force: true });
    } catch {
      // leave the incomplete profile for manual inspection if cleanup fails
    }
    throw error;
  }

  return { sessionFile, resources, warnings };
}

export function recruitEmployee(
  input: RecruitEmployeeInput,
  options: RecruitEmployeeOptions = {},
): RecruitEmployeeResult {
  const name = validateEmployeeName(input.name);
  const paths = ensureCompanyForWrite(options.workspaceRoot);
  const employeeDir = join(paths.employeesDir, name);
  if (existsSync(employeeDir)) {
    throw new RteamError("EMPLOYEE_ALREADY_EXISTS", `Employee "${name}" already exists at ${employeeDir}`);
  }

  const now = (options.now ?? new Date()).toISOString();
  const permissions = buildPermissions(input.permissions);
  const tools = buildTools(input.tools);
  const settings = buildInitialSettings(input);
  const allowlist = computeToolAllowlist({ settings, employeeTools: tools });
  if (allowlist.errors.length > 0) {
    throw new RteamError(
      "INVALID_SETTINGS",
      `Invalid tool configuration: ${allowlist.errors.map((entry) => entry.message).join("; ")}`,
    );
  }
  const agentsMd = input.agentsMd ?? renderAgentsMd(name);

  const created = createEmployeeProfile({
    workspaceRoot: paths.workspaceRoot,
    companyDir: paths.companyDir,
    employeeDir,
    name,
    now,
    permissions,
    tools,
    settings,
    agentsMd,
    description: input.description ?? "",
    ...(input.skills === undefined ? {} : { skills: input.skills }),
    ...(options.globalAgentDir === undefined ? {} : { globalAgentDir: options.globalAgentDir }),
    warnings: allowlist.warnings,
  });

  const employee = loadEmployee(paths.workspaceRoot, name);
  return {
    employee,
    sessionFile: employee.currentGenerationPath,
    resources: created.resources,
    warnings: [...created.warnings, ...employee.warnings],
  };
}

/** Read settings.json if present, used by update tests and future CLI commands. */
export function readEmployeeSettings(employeeDir: string): Record<string, unknown> {
  const value = readJsonIfExists(join(employeeDir, "settings.json"));
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new RteamError("INVALID_SETTINGS", "settings.json must contain a JSON object");
  }
  return value;
}

// Keep this exported for callers that want the exact neutral template without recruiting.
export const neutralToolDefaults = [...DEFAULT_TOOLS];
