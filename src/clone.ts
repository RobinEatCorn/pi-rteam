import { cpSync, existsSync, lstatSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import type {
  CloneEmployeeInput,
  CloneEmployeeResult,
  Diagnostic,
  EmployeeToolConfig,
  ResourceInfo,
  SkillInstallInput,
} from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { companyPaths } from "./company.js";
import { employeePaths, describeResource, readEmployeeMetadata, readAgentsFile } from "./employee.js";
import { deepMerge, ensureDir, relativeInside } from "./fs-utils.js";
import { mergePermissions } from "./permissions.js";
import { computeToolAllowlist, mergeToolConfig } from "./tools.js";
import { validateEmployeeName } from "./names.js";
import {
  RTEAM_AGENT_EXTENSION_FILE,
  createEmployeeProfile,
  defaultEmployeeSettings,
  isGeneratedAgentExtension,
  readEmployeeSettings,
  renderAgentsMd,
} from "./scaffold.js";
import { loadEmployee } from "./employee.js";

/**
 * Settings keys that describe *this host* rather than the employee's behaviour.
 *
 * They are dropped from a clone because they either record local runtime state
 * (`lastChangelogVersion`), point at host directories (`sessionDir`) or carry a
 * machine-specific decision/path list that must be re-made by the operator on
 * this host (`defaultProjectTrust`, `packages`, `extensions`, `skills`,
 * `prompts`, `themes`, `keybindings`, `telemetry`).
 */
export const NON_PORTABLE_SETTING_KEYS: readonly string[] = [
  "lastChangelogVersion",
  "sessionDir",
  "defaultProjectTrust",
  "telemetry",
  "packages",
  "extensions",
  "skills",
  "prompts",
  "themes",
  "keybindings",
];

/** Top-level entries the clone handles explicitly (copied, regenerated or linked). */
const HANDLED_ENTRIES = new Set([
  "employee.json",
  "settings.json",
  "AGENTS.md",
  "sessions",
  "skills",
  "extensions",
  "auth.json",
  "models.json",
  ".gitkeep",
]);

function warning(code: string, message: string): Diagnostic {
  return { severity: "warning", code, message };
}

function sortedEntries(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** True when `candidate` (after resolving symlinks) stays inside `parent`. */
function containedInside(parent: string, candidate: string): boolean {
  try {
    const realParent = realpathSync(parent);
    const realCandidate = realpathSync(candidate);
    return relativeInside(realParent, realCandidate) !== undefined && realCandidate !== realParent;
  } catch {
    return false;
  }
}

function filterSettings(
  source: Record<string, unknown>,
  warnings: Diagnostic[],
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (NON_PORTABLE_SETTING_KEYS.includes(key)) {
      dropped.push(key);
      continue;
    }
    kept[key] = value;
  }
  if (dropped.length > 0) {
    warnings.push(
      warning(
        "clone-settings-filtered",
        `Not copied from source settings.json (host/runtime keys): ${dropped.sort().join(", ")}`,
      ),
    );
  }
  return kept;
}

interface SkillSelection {
  skills: SkillInstallInput[];
  skipped: string[];
}

/**
 * Collect the source skills that can be cloned safely.
 *
 * Only directories that contain `SKILL.md` are skills. A skill that contains a
 * symlink pointing outside its own directory is skipped with a warning instead
 * of copying a link that escapes the profile.
 */
function selectSkills(sourceSkillsDir: string): SkillSelection {
  const skills: SkillInstallInput[] = [];
  const skipped: string[] = [];
  for (const name of sortedEntries(sourceSkillsDir)) {
    if (name.startsWith(".")) continue;
    const dir = join(sourceSkillsDir, name);
    let isDirectory = false;
    let isLink = false;
    try {
      // A skill directory that is itself a symlink would be copied *as a link*
      // (skills are installed without dereferencing), which could expose an
      // arbitrary outside directory to the clone. Require a real directory.
      isLink = lstatSync(dir).isSymbolicLink();
      isDirectory = !isLink && statSync(dir).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) {
      if (isLink) skipped.push(name);
      continue;
    }
    if (!existsSync(join(dir, "SKILL.md")) || !treeIsContained(dir)) {
      skipped.push(name);
      continue;
    }
    skills.push({ sourceDir: dir, name });
  }
  return { skills, skipped };
}

/**
 * Walk a directory tree and reject symlinks that resolve outside it.
 *
 * Used for skills and extension directories, both of which are copied without
 * dereferencing: an escaping link would otherwise be recreated inside the clone
 * and expose an arbitrary path at start-up.
 */
function treeIsContained(root: string): boolean {
  let ok = true;
  const walk = (dir: string): void => {
    for (const entry of sortedEntries(dir)) {
      const path = join(dir, entry);
      let link = false;
      try {
        link = lstatSync(path).isSymbolicLink();
      } catch {
        ok = false;
        return;
      }
      if (link) {
        if (!containedInside(root, path)) {
          ok = false;
          return;
        }
        continue;
      }
      let directory = false;
      try {
        directory = statSync(path).isDirectory();
      } catch {
        ok = false;
        return;
      }
      if (directory) walk(path);
    }
  };
  walk(root);
  return ok;
}

interface ExtensionSelection {
  files: string[];
  skipped: string[];
}

function selectExtensions(sourceExtensionsDir: string): ExtensionSelection {
  const files: string[] = [];
  const skipped: string[] = [];
  for (const name of sortedEntries(sourceExtensionsDir)) {
    if (name === RTEAM_AGENT_EXTENSION_FILE || name.startsWith(".")) continue;
    const path = join(sourceExtensionsDir, name);
    let link = false;
    try {
      link = lstatSync(path).isSymbolicLink();
    } catch {
      skipped.push(name);
      continue;
    }
    // A symlink that leaves the source profile would import an arbitrary file.
    if (link) {
      if (!containedInside(sourceExtensionsDir, path)) {
        skipped.push(name);
        continue;
      }
      files.push(name);
      continue;
    }
    let directory = false;
    try {
      directory = statSync(path).isDirectory();
    } catch {
      skipped.push(name);
      continue;
    }
    if (directory && !treeIsContained(path)) {
      skipped.push(name);
      continue;
    }
    files.push(name);
  }
  return { files, skipped };
}

function copyEntry(source: string, target: string): void {
  cpSync(source, target, { recursive: true, dereference: false, errorOnExist: true, force: false });
}

function agentsPlan(
  source: string,
  name: string,
  sourceDir: string,
  content: string | undefined,
  override: string | undefined,
  warnings: Diagnostic[],
): string {
  if (override !== undefined) return override;
  if (content === undefined) {
    warnings.push(
      warning("clone-agents-missing", `Source has no AGENTS.md; wrote the neutral template for "${name}"`),
    );
    return renderAgentsMd(name);
  }
  if (content === renderAgentsMd(source)) return renderAgentsMd(name);
  const mentions: string[] = [];
  if (content.includes(source)) mentions.push(`"${source}"`);
  if (content.includes(sourceDir)) mentions.push(sourceDir);
  if (mentions.length > 0) {
    warnings.push(
      warning(
        "clone-agents-copied",
        `AGENTS.md was copied verbatim and still mentions ${mentions.join(" and ")}; review it before running the clone`,
      ),
    );
  }
  return content;
}

function resourceWarnings(
  sourceDir: string,
  clonedDir: string,
  resources: ResourceInfo[],
  warnings: Diagnostic[],
): void {
  for (const resource of resources) {
    if (resource.kind !== "symlink" || resource.target === undefined) continue;
    let sourceTarget: string;
    try {
      sourceTarget = resolve(sourceDir, resource.target);
    } catch {
      continue;
    }
    let clonedTarget: string | undefined;
    try {
      clonedTarget = realpathSync(join(clonedDir, resource.name));
    } catch {
      clonedTarget = undefined;
    }
    let sourceReal: string | undefined;
    try {
      sourceReal = realpathSync(sourceTarget);
    } catch {
      sourceReal = undefined;
    }
    if (sourceReal !== undefined && clonedTarget !== undefined && sourceReal !== clonedTarget) {
      warnings.push(
        warning(
          "clone-resource-target-dropped",
          `${resource.name} pointed at ${sourceTarget} in the source; the clone links the configured global agent directory instead`,
        ),
      );
    }
  }
}

/**
 * Clone an employee profile.
 *
 * The clone is built from the source's *configuration* only: metadata is
 * regenerated (new name, new timestamps, generation 1, empty session), the
 * generated extension wrapper is rewritten for the new identity, and the
 * session history, credentials, caches and trust decisions of the source are
 * never copied.
 *
 * The caller **must** already hold the company lock and the source employee's
 * lock (`cloneEmployeeLocked` in `management.ts` does that), because the source
 * is read as a snapshot.
 */
export function cloneEmployee(
  workspaceRoot: string,
  sourceName: string,
  input: CloneEmployeeInput,
): CloneEmployeeResult {
  const source = validateEmployeeName(sourceName);
  const name = validateEmployeeName(input.name);
  if (source === name) {
    throw new RteamError("INVALID_INPUT", "The clone needs a different name than the source", {
      hint: "Pass a new employee name: `rteam clone <source> <new>`.",
    });
  }

  const paths = companyPaths(workspaceRoot);
  const sourcePaths = employeePaths(workspaceRoot, source);
  const targetPaths = employeePaths(workspaceRoot, name);
  if (!existsSync(sourcePaths.employeeDir)) {
    throw new RteamError("EMPLOYEE_NOT_FOUND", `Employee "${source}" does not exist`, {
      hint: "Use `rteam list` to see employees.",
    });
  }
  if (existsSync(targetPaths.employeeDir)) {
    throw new RteamError("EMPLOYEE_ALREADY_EXISTS", `Employee "${name}" already exists`, {
      hint: "`clone` never overwrites; fire or rename the existing employee first.",
    });
  }
  if (!isGeneratedAgentExtension(sourcePaths.employeeDir)) {
    throw new RteamError(
      "EMPLOYEE_EXTENSION_CUSTOM",
      `Refusing to clone "${source}": extensions/${RTEAM_AGENT_EXTENSION_FILE} is custom`,
      {
        hint:
          `The wrapper embeds the employee name and directory, so it cannot be reused for "${name}". ` +
          `Delete it and run \`rteam update ${source} --description "..."\` to regenerate it, then clone again.`,
      },
    );
  }

  // Deliberately read-only: `loadEmployee` may repair a broken generation
  // pointer and write to the source, which a clone must never do.
  const metadata = readEmployeeMetadata(sourcePaths.employeeDir, source);
  const warnings: Diagnostic[] = [];
  if (!metadata.active) {
    warnings.push(
      warning("clone-source-inactive", `Source "${source}" is inactive; the clone is created active`),
    );
  }

  const sourceSettings = readEmployeeSettings(sourcePaths.employeeDir);
  const settings = deepMerge(
    deepMerge(defaultEmployeeSettings(), filterSettings(sourceSettings, warnings)),
    input.settings ?? {},
  );
  const permissions = mergePermissions(metadata.permissions, input.permissions);
  const tools: EmployeeToolConfig = mergeToolConfig(metadata.tools, input.tools);
  const allowlist = computeToolAllowlist({ settings, employeeTools: tools });
  if (allowlist.errors.length > 0) {
    throw new RteamError(
      "INVALID_SETTINGS",
      `Cloned tool configuration is invalid: ${allowlist.errors.map((entry) => entry.message).join("; ")}`,
      { hint: `Fix the source with \`rteam update ${source} ...\` before cloning it.` },
    );
  }
  warnings.push(...allowlist.warnings);
  if (permissions.manage) {
    warnings.push(
      warning(
        "clone-manage-permission",
        `The clone has the "manage" permission, so it can change .rteam/ like "${source}" does`,
      ),
    );
  }

  const agentsMd = agentsPlan(
    source,
    name,
    sourcePaths.employeeDir,
    readAgentsFile(sourcePaths.employeeDir),
    input.agentsMd,
    warnings,
  );

  const { skills, skipped: skippedSkills } = selectSkills(sourcePaths.skillsDir);
  for (const skipped of skippedSkills) {
    warnings.push(
      warning(
        "clone-skill-skipped",
        `Skipped skill "${skipped}": it is not a plain directory with SKILL.md, or its tree contains a symlink pointing outside it`,
      ),
    );
  }

  const extensions = selectExtensions(sourcePaths.extensionsDir);
  const copiedExtensions: string[] = [];
  if (!input.withExtensions) {
    if (extensions.files.length > 0) {
      warnings.push(
        warning(
          "clone-extensions-skipped",
          `Not copied from source extensions/: ${extensions.files.join(", ")} (use --with-extensions to copy them)`,
        ),
      );
    }
  } else {
    for (const skipped of extensions.skipped) {
      warnings.push(
        warning(
          "clone-extension-skipped",
          `Skipped extension "${skipped}": it is a symlink leaving the profile, or its tree contains one`,
        ),
      );
    }
  }
  const unportedTools = tools.extensions.filter((tool) => tool !== "rteam");
  if (!input.withExtensions && unportedTools.length > 0) {
    warnings.push(
      warning(
        "clone-extension-tools-missing",
        `employee.json declares extension tools (${unportedTools.join(", ")}) whose files were not copied`,
      ),
    );
  }

  const excluded = sortedEntries(sourcePaths.employeeDir).filter((entry) => !HANDLED_ENTRIES.has(entry));
  if (excluded.length > 0) {
    warnings.push(
      warning(
        "clone-excluded",
        `Not copied from source: ${excluded.join(", ")} (session history, credentials, caches, trust decisions and unknown entries are never cloned)`,
      ),
    );
  }

  const nowDate = input.now ?? new Date();
  const now = nowDate.toISOString();
  const stagingDir = join(paths.employeesDir, `.clone-${randomBytes(6).toString("hex")}`);
  const copied: string[] = ["description", "permissions", "tools", "settings.json", "AGENTS.md"];
  for (const skill of skills) copied.push(`skills/${skill.name}`);
  for (const file of extensions.files) {
    if (input.withExtensions) copied.push(`extensions/${file}`);
  }

  let created: ReturnType<typeof createEmployeeProfile>;
  try {
    created = createEmployeeProfile({
      workspaceRoot: paths.workspaceRoot,
      companyDir: paths.companyDir,
      employeeDir: stagingDir,
      identityEmployeeDir: targetPaths.employeeDir,
      name,
      now,
      permissions,
      tools,
      settings,
      agentsMd,
      description: input.description ?? metadata.description,
      ...(skills.length === 0 ? {} : { skills }),
      ...(input.globalAgentDir === undefined ? {} : { globalAgentDir: input.globalAgentDir }),
      warnings: [],
    });
    if (input.withExtensions) {
      const extensionsDir = join(stagingDir, "extensions");
      ensureDir(extensionsDir);
      for (const file of extensions.files) {
        copyEntry(join(sourcePaths.extensionsDir, file), join(extensionsDir, file));
        copiedExtensions.push(file);
      }
      // Re-read the staged metadata so a broken profile is rejected before it
      // becomes visible under the new name.
      readEmployeeMetadata(stagingDir, name);
    }
    renameSync(stagingDir, targetPaths.employeeDir);
  } catch (error) {
    rmSync(stagingDir, { recursive: true, force: true });
    throw error instanceof RteamError
      ? error
      : new RteamError("INVALID_INPUT", `Could not clone "${source}" to "${name}": ${asErrorMessage(error)}`, {
          cause: error,
          hint: "Nothing was published; the source employee is unchanged. Check the workspace permissions and retry.",
        });
  }

  warnings.push(...created.warnings);
  resourceWarnings(
    sourcePaths.employeeDir,
    targetPaths.employeeDir,
    [describeResource(sourcePaths.employeeDir, "auth.json"), describeResource(sourcePaths.employeeDir, "models.json")],
    warnings,
  );

  let employee: ReturnType<typeof loadEmployee>;
  try {
    employee = loadEmployee(paths.workspaceRoot, name);
  } catch (error) {
    // The directory is already published; removing it keeps the workspace
    // consistent with "clone failed" instead of leaving a broken employee.
    rmSync(targetPaths.employeeDir, { recursive: true, force: true });
    throw new RteamError(
      "INVALID_INPUT",
      `Cloned profile for "${name}" failed validation: ${asErrorMessage(error)}`,
      { cause: error, hint: "The incomplete clone was removed; the source employee is unchanged." },
    );
  }

  return {
    source,
    name,
    employeeDir: employee.employeeDir,
    sessionFile: employee.currentGenerationPath,
    generation: employee.metadata.generation.current,
    // The profile was written to a staging directory; publish the final paths so
    // the result never advertises a temporary location that no longer exists.
    resources: created.resources.map((resource) => ({
      ...resource,
      target: join(targetPaths.employeeDir, resource.resource),
    })),
    copied,
    copiedExtensions,
    excluded,
    warnings: [...warnings, ...employee.warnings],
  };
}

/** Exported for tests: the staging prefix is never listed as an employee. */
export const CLONE_STAGING_PREFIX = ".clone-";
