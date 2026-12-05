#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { findCompanyRoot, initCompany } from "./company.js";
import { runDoctor as runDoctorChecks, type DoctorReport } from "./doctor.js";
import { getEmployeeDetails, getEmployeeHistory, listEmployees } from "./employee.js";
import { RteamError, asErrorMessage, isRteamError } from "./errors.js";
import { parseModelSpec } from "./operations.js";
import { parsePermissionAssignment } from "./permissions.js";
import {
  DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS,
  cloneEmployeeLocked,
  fireEmployeeLocked,
  recruitEmployeeLocked,
  renameEmployeeLocked,
  updateEmployeeLocked,
} from "./management.js";
import {
  formatConfiguredModel,
  formatConfiguredThinking,
  parseThinkingLevel,
  readConfiguredBehavior,
} from "./thinking.js";
import { chatEmployee } from "./chat.js";
import { formatCost } from "./cost.js";
import type { ContextUsage } from "./runtime.js";
import {
  compactEmployee,
  consultMany,
  delegateMany,
  getEmployeeStatus,
  type ConsultManyResult,
  type DelegateResult,
  type DelegateManyResult,
} from "./runtime.js";
import type {
  CloneEmployeeInput,
  EmployeePermissions,
  EmployeeToolConfig,
  RecruitEmployeeInput,
  SkillInstallInput,
  UpdateEmployeeInput,
} from "./types.js";

const VERSION = "0.1.0";

const GLOBAL_OPTIONS = {
  help: { type: "boolean" },
  json: { type: "boolean" },
} as const;

class UsageError extends Error {}

function usageError(message: string, usage?: string): never {
  throw new UsageError(usage ? `${message}\n\n${usage}` : message);
}

type OptionSpec = { type: "string" | "boolean"; multiple?: boolean };
type ParsedValues<O extends Record<string, OptionSpec>> = {
  readonly [K in keyof O]?: O[K] extends { type: "boolean" }
    ? boolean
    : O[K] extends { multiple: true }
      ? string[]
      : string;
} & { readonly help?: boolean; readonly json?: boolean };

function parseCommand<O extends Record<string, OptionSpec>>(
  args: string[],
  options: O,
  usage: string,
): { values: ParsedValues<O>; positionals: string[] } {
  try {
    return parseArgs({
      args,
      options: { ...GLOBAL_OPTIONS, ...options },
      allowPositionals: true,
      strict: true,
    }) as { values: ParsedValues<O>; positionals: string[] };
  } catch (error) {
    usageError(asErrorMessage(error), usage);
  }
}

function requiredPositional(positionals: string[], index: number, name: string, usage: string): string {
  const value = positionals[index];
  if (value === undefined) usageError(`Missing ${name}`, usage);
  return value;
}

function assertNoExtraPositionals(positionals: string[], expected: number, usage: string): void {
  if (positionals.length > expected) {
    usageError(`Unexpected argument: ${positionals.slice(expected).join(" ")}`, usage);
  }
}

function getString(values: object, key: string): string | undefined {
  const value = (values as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function getStrings(values: object, key: string): string[] | undefined {
  const value = (values as Record<string, unknown>)[key];
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;
}

function companyRootFromCwd(): string {
  return findCompanyRoot(process.cwd()).workspaceRoot;
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function formatPermissions(permissions: EmployeePermissions): string {
  return Object.entries(permissions)
    .map(([name, value]) => `${name}=${value ? "yes" : "no"}`)
    .join(", ");
}

function truncate(text: string, length = 48): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

function printDiagnostics(diagnostics: { severity: string; code: string; message: string }[]): void {
  for (const diagnostic of diagnostics) {
    process.stderr.write(`rteam: ${diagnostic.severity}: ${diagnostic.message} [${diagnostic.code}]\n`);
  }
}

function initUsage(): string {
  return "Usage: rteam init [--json]";
}

function runInit(args: string[]): number {
  const parsed = parseCommand(args, {}, initUsage());
  if (parsed.values.help) {
    process.stdout.write(`${initUsage()}\n`);
    return 0;
  }
  assertNoExtraPositionals(parsed.positionals, 0, initUsage());
  const result = initCompany({ workspaceRoot: process.cwd() });
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(`Initialized rteam company at ${result.companyDir}\n`);
  }
  return 0;
}

function listUsage(): string {
  return "Usage: rteam list [--all] [--json]";
}

function runList(args: string[]): number {
  const parsed = parseCommand(args, { all: { type: "boolean" } }, listUsage());
  if (parsed.values.help) {
    process.stdout.write(`${listUsage()}\n`);
    return 0;
  }
  assertNoExtraPositionals(parsed.positionals, 0, listUsage());
  const root = companyRootFromCwd();
  const entries = listEmployees(root).filter(
    (entry) => parsed.values.all || entry.error !== undefined || entry.employee?.metadata.active !== false,
  );
  if (parsed.values.json) {
    printJson(entries);
    return 0;
  }
  if (entries.length === 0) {
    process.stdout.write("(no employees)\n");
    return 0;
  }
  process.stdout.write("NAME\tACTIVE\tGEN\tGENERATIONS\tDESCRIPTION\n");
  for (const entry of entries) {
    if (entry.employee) {
      const employee = entry.employee;
      process.stdout.write(
        `${entry.name}\t${employee.metadata.active ? "yes" : "no"}\t${employee.metadata.generation.current}\t${employee.metadata.generation.generations.length}\t${truncate(employee.metadata.description)}\n`,
      );
    } else {
      process.stdout.write(`${entry.name}\tERROR\t-\t-\t${truncate(entry.error ?? "unknown error")}\n`);
    }
  }
  return 0;
}

function showUsage(): string {
  return "Usage: rteam show <name> [--json]";
}

function runShow(args: string[]): number {
  const parsed = parseCommand(args, {}, showUsage());
  if (parsed.values.help) {
    process.stdout.write(`${showUsage()}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", showUsage());
  assertNoExtraPositionals(parsed.positionals, 1, showUsage());
  const root = companyRootFromCwd();
  const details = getEmployeeDetails(root, name);
  const configured = readConfiguredBehavior(details.employee.settings);
  const { costScan } = details;
  const totalCost = costScan.totalCost;
  if (parsed.values.json) {
    printJson({ ...details, configured, totalCost });
    return 0;
  }
  const employee = details.employee;
  process.stdout.write(`Name: ${employee.metadata.name}\n`);
  process.stdout.write(`Description: ${employee.metadata.description || "(none)"}\n`);
  process.stdout.write(`Active: ${employee.metadata.active ? "yes" : "no"}\n`);
  process.stdout.write(`Directory: ${employee.employeeDir}\n`);
  process.stdout.write(`Configured model: ${formatConfiguredModel(configured)}\n`);
  process.stdout.write(`Configured thinking: ${formatConfiguredThinking(configured)}\n`);
  process.stdout.write(`Current generation: ${employee.metadata.generation.current} (${employee.metadata.generation.currentFile})\n`);
  process.stdout.write(`Generations: ${details.generationCount} total\n`);
  process.stdout.write(`Total cost: ${formatCost(totalCost)} (all generations, deduplicated)\n`);
  process.stdout.write(`Permissions: ${formatPermissions(employee.metadata.permissions)}\n`);
  process.stdout.write(`Tools: ${details.allowlist.tools.join(", ")}\n`);
  process.stdout.write(`Resources: ${details.resources.map((resource) => `${resource.name}=${resource.kind}${resource.target ? ` -> ${resource.target}` : ""}`).join(", ")}\n`);
  printDiagnostics(employee.warnings);
  printDiagnostics(costScan.warnings);
  printDiagnostics(details.allowlist.warnings);
  printDiagnostics(details.allowlist.errors);
  return details.allowlist.errors.length === 0 ? 0 : 1;
}

function historyUsage(): string {
  return "Usage: rteam history <name> [--json]";
}

function runHistory(args: string[]): number {
  const parsed = parseCommand(args, {}, historyUsage());
  if (parsed.values.help) {
    process.stdout.write(`${historyUsage()}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", historyUsage());
  assertNoExtraPositionals(parsed.positionals, 1, historyUsage());
  const history = getEmployeeHistory(companyRootFromCwd(), name);
  if (parsed.values.json) {
    printJson(history);
    return 0;
  }
  process.stdout.write("GEN\tSTATUS\tEXISTS\tVALID\tENTRIES\tCOMPACTIONS\tFILE\n");
  for (const item of history) {
    process.stdout.write(
      `${item.record.index}\t${item.record.status}\t${item.exists ? "yes" : "no"}\t${item.valid ? "yes" : "no"}\t${item.entryCount}\t${item.compactionCount}\t${item.record.file}\n`,
    );
    if (item.error) process.stderr.write(`rteam: warning: ${item.record.file}: ${item.error}\n`);
  }
  return 0;
}

const RECRUIT_USAGE = `Usage: rteam recruit <name> [options]

Options:
  --description <text>          Employee description
  --model <provider/model>      Set default model
  --thinking <level>            Set default thinking level
                                (off, minimal, low, medium, high, xhigh, max)
  --permission <name=true>      delegate, consult, compact-self, compact-others, manage
  --tool-allow <name>           Add a tool (repeatable)
  --tool-deny <name>            Remove a tool (repeatable)
  --tool-extension <name>       Declare an extension tool (repeatable)
  --skill <dir>                 Install a skill directory containing SKILL.md
  --agents <file>               Use a custom AGENTS.md
  --global-agent-dir <dir>      Credentials source (default: ~/.pi/agent)
  --lock-timeout <seconds>      Maximum time to wait for the company lock (default: 30)
  --json`;

function parsePermissions(assignments: string[] | undefined): Partial<EmployeePermissions> | undefined {
  if (!assignments || assignments.length === 0) return undefined;
  const result: Partial<EmployeePermissions> = {};
  for (const assignment of assignments) {
    const { name, value } = parsePermissionAssignment(assignment);
    result[name] = value;
  }
  return result;
}

function parseSkills(dirs: string[] | undefined): SkillInstallInput[] | undefined {
  if (!dirs || dirs.length === 0) return undefined;
  return dirs.map((sourceDir) => ({ sourceDir: resolve(sourceDir) }));
}

function toolPatchFromValues(values: object): Partial<EmployeeToolConfig> | undefined {
  const allow = getStrings(values, "tool-allow");
  const deny = getStrings(values, "tool-deny");
  const extensions = getStrings(values, "tool-extension");
  if (allow === undefined && deny === undefined && extensions === undefined) return undefined;
  return {
    ...(allow === undefined ? {} : { allow }),
    ...(deny === undefined ? {} : { deny }),
    ...(extensions === undefined ? {} : { extensions }),
  };
}

async function runRecruit(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      description: { type: "string" },
      model: { type: "string" },
      thinking: { type: "string" },
      permission: { type: "string", multiple: true },
      "tool-allow": { type: "string", multiple: true },
      "tool-deny": { type: "string", multiple: true },
      "tool-extension": { type: "string", multiple: true },
      skill: { type: "string", multiple: true },
      agents: { type: "string" },
      "global-agent-dir": { type: "string" },
      "lock-timeout": { type: "string" },
    },
    RECRUIT_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${RECRUIT_USAGE}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", RECRUIT_USAGE);
  assertNoExtraPositionals(parsed.positionals, 1, RECRUIT_USAGE);
  const description = getString(parsed.values, "description");
  const model = getString(parsed.values, "model");
  const thinking = getString(parsed.values, "thinking");
  const agentsFile = getString(parsed.values, "agents");
  const permissions = parsePermissions(getStrings(parsed.values, "permission"));
  const tools = toolPatchFromValues(parsed.values);
  const skills = parseSkills(getStrings(parsed.values, "skill"));
  const globalAgentDir = getString(parsed.values, "global-agent-dir");
  const input: RecruitEmployeeInput = {
    name,
    ...(description === undefined ? {} : { description }),
    ...(model === undefined ? {} : { model: parseModelSpec(model) }),
    ...(thinking === undefined ? {} : { thinking: parseThinkingLevel(thinking) }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(tools === undefined ? {} : { tools }),
    ...(skills === undefined ? {} : { skills }),
    ...(agentsFile === undefined ? {} : { agentsMd: readFileSync(resolve(agentsFile), "utf8") }),
  };
  const result = await recruitEmployeeLocked(input, {
    workspaceRoot: companyRootFromCwd(),
    ...(globalAgentDir === undefined ? {} : { globalAgentDir: resolve(globalAgentDir) }),
    lockTimeoutMs: parseManagementLockTimeout(parsed),
    onWait: lockWaitNotice("company"),
  });
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(`Recruited ${result.employee.metadata.name} at ${result.employee.employeeDir}\n`);
    process.stdout.write(`Session: ${result.sessionFile}\n`);
    for (const resource of result.resources) {
      process.stdout.write(`Resource ${resource.resource}: ${resource.status}${resource.error ? ` (${resource.error})` : ""}\n`);
    }
    printDiagnostics(result.warnings);
  }
  return 0;
}

const UPDATE_USAGE = `Usage: rteam update <name> [options]

Options:
  --description <text>          Replace description
  --model <provider/model>      Set default model
  --clear-model                 Remove employee model override
  --thinking <level>            Set default thinking level
                                (off, minimal, low, medium, high, xhigh, max)
  --clear-thinking              Remove employee thinking override
  --permission <name=true>      Change a permission
  --tool-allow <name>           Replace allow list (repeatable)
  --tool-deny <name>            Replace deny list (repeatable)
  --tool-extension <name>       Replace extension tool list (repeatable)
  --setting <key=json>          Deep-merge a settings key (repeatable)
  --agents <file>               Replace AGENTS.md
  --skill <dir>                 Install a skill directory
  --remove-skill <name>         Remove a skill
  --lock-timeout <seconds>      Maximum time to wait for the employee lock (default: 30)
  --json`;

function parseSettingAssignments(assignments: string[] | undefined): Record<string, unknown> | undefined {
  if (!assignments || assignments.length === 0) return undefined;
  const result: Record<string, unknown> = {};
  for (const assignment of assignments) {
    const separator = assignment.indexOf("=");
    if (separator <= 0) usageError(`Setting must be key=value: ${assignment}`, UPDATE_USAGE);
    const key = assignment.slice(0, separator);
    const raw = assignment.slice(separator + 1);
    let value: unknown = raw;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      // Plain string is accepted for convenience.
    }
    const parts = key.split(".").filter((part) => part.length > 0);
    if (parts.length === 0) usageError(`Invalid setting key: ${key}`, UPDATE_USAGE);
    let current = result;
    for (const part of parts.slice(0, -1)) {
      const next = current[part];
      if (typeof next !== "object" || next === null || Array.isArray(next)) {
        current[part] = {};
      }
      current = current[part] as Record<string, unknown>;
    }
    current[parts[parts.length - 1] as string] = value;
  }
  return result;
}

async function runUpdate(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      description: { type: "string" },
      model: { type: "string" },
      "clear-model": { type: "boolean" },
      thinking: { type: "string" },
      "clear-thinking": { type: "boolean" },
      permission: { type: "string", multiple: true },
      "tool-allow": { type: "string", multiple: true },
      "tool-deny": { type: "string", multiple: true },
      "tool-extension": { type: "string", multiple: true },
      setting: { type: "string", multiple: true },
      agents: { type: "string" },
      skill: { type: "string", multiple: true },
      "remove-skill": { type: "string", multiple: true },
      "lock-timeout": { type: "string" },
    },
    UPDATE_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${UPDATE_USAGE}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", UPDATE_USAGE);
  assertNoExtraPositionals(parsed.positionals, 1, UPDATE_USAGE);
  if (parsed.values.model !== undefined && parsed.values["clear-model"] === true) {
    usageError("Use either --model or --clear-model, not both", UPDATE_USAGE);
  }
  if (parsed.values.thinking !== undefined && parsed.values["clear-thinking"] === true) {
    usageError("Use either --thinking or --clear-thinking, not both", UPDATE_USAGE);
  }
  const description = getString(parsed.values, "description");
  const model = getString(parsed.values, "model");
  const thinking = getString(parsed.values, "thinking");
  const agentsFile = getString(parsed.values, "agents");
  const installSkills = parseSkills(getStrings(parsed.values, "skill"));
  const removeSkills = getStrings(parsed.values, "remove-skill");
  const permissions = parsePermissions(getStrings(parsed.values, "permission"));
  const tools = toolPatchFromValues(parsed.values);
  const settings = parseSettingAssignments(getStrings(parsed.values, "setting"));
  const input: UpdateEmployeeInput = {
    ...(description === undefined ? {} : { description }),
    ...(model === undefined ? {} : { model: parseModelSpec(model) }),
    ...(parsed.values["clear-model"] === true ? { model: null } : {}),
    ...(thinking === undefined ? {} : { thinking: parseThinkingLevel(thinking) }),
    ...(parsed.values["clear-thinking"] === true ? { thinking: null } : {}),
    ...(permissions === undefined ? {} : { permissions }),
    ...(tools === undefined ? {} : { tools }),
    ...(settings === undefined ? {} : { settings }),
    ...(agentsFile === undefined ? {} : { agentsMd: readFileSync(resolve(agentsFile), "utf8") }),
    ...(installSkills === undefined && removeSkills === undefined
      ? {}
      : {
          skills: {
            ...(installSkills === undefined ? {} : { install: installSkills }),
            ...(removeSkills === undefined ? {} : { remove: removeSkills }),
          },
        }),
  };
  const result = await updateEmployeeLocked(companyRootFromCwd(), name, input, {
    lockTimeoutMs: parseManagementLockTimeout(parsed),
    onWait: lockWaitNotice(name),
  });
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(`Updated ${result.employee.metadata.name}\n`);
    process.stdout.write(`Changed: ${result.changed.length > 0 ? result.changed.join(", ") : "(metadata only)"}\n`);
    if (result.changed.includes("model") || result.changed.includes("thinking")) {
      process.stdout.write(
        "Model/thinking configuration changed; applies on the next chat/RPC start (status keeps showing the session's actual value until then).\n",
      );
    }
    for (const message of result.cacheInvalidation) process.stderr.write(`rteam: cache: ${message}\n`);
    printDiagnostics(result.warnings);
  }
  return 0;
}

function fireUsage(): string {
  return `Usage: rteam fire <name> [--purge --yes] [--lock-timeout <seconds>] [--json]

Options:
  --purge                      Delete the employee directory and sessions
  --yes                        Required confirmation for --purge
  --lock-timeout <seconds>     Maximum time to wait for the locks (default: 30)
  --json`;
}

async function runFire(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      purge: { type: "boolean" },
      yes: { type: "boolean" },
      "lock-timeout": { type: "string" },
    },
    fireUsage(),
  );
  if (parsed.values.help) {
    process.stdout.write(`${fireUsage()}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", fireUsage());
  assertNoExtraPositionals(parsed.positionals, 1, fireUsage());
  const result = await fireEmployeeLocked(
    companyRootFromCwd(),
    name,
    {
      ...(parsed.values.purge === true ? { purge: true } : {}),
      ...(parsed.values.yes === true ? { confirmPurge: true } : {}),
    },
    {
      lockTimeoutMs: parseManagementLockTimeout(parsed),
      onWait: lockWaitNotice(name),
    },
  );
  if (parsed.values.json) {
    printJson(result);
  } else if (result.purged) {
    process.stdout.write(`Purged employee ${result.name} (${result.employeeDir})\n`);
  } else {
    process.stdout.write(`Fired ${result.name}; sessions preserved in ${result.employeeDir}\n`);
  }
  return 0;
}

function renameUsage(): string {
  return `Usage: rteam rename <old> <new> [--lock-timeout <seconds>] [--json]

Renames an idle employee. The old name is released (no alias), sessions and
history are kept as-is, and the old chat overlay is removed.

Options:
  --lock-timeout <seconds>     Maximum time to wait for the company lock (default: 30)
  --json`;
}

async function runRename(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      "lock-timeout": { type: "string" },
    },
    renameUsage(),
  );
  if (parsed.values.help) {
    process.stdout.write(`${renameUsage()}\n`);
    return 0;
  }
  const oldName = requiredPositional(parsed.positionals, 0, "current employee name", renameUsage());
  const newName = requiredPositional(parsed.positionals, 1, "new employee name", renameUsage());
  assertNoExtraPositionals(parsed.positionals, 2, renameUsage());
  const result = await renameEmployeeLocked(companyRootFromCwd(), oldName, newName, {
    lockTimeoutMs: parseManagementLockTimeout(parsed),
    onWait: lockWaitNotice("company"),
  });
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(`Renamed ${result.oldName} -> ${result.newName}\n`);
    process.stdout.write(`Directory: ${result.employeeDir}\n`);
    process.stdout.write(`Generations: ${result.generations}\n`);
    for (const item of result.warnings) process.stderr.write(`rteam: warning: ${item.message} [${item.code}]\n`);
  }
  return 0;
}

const CLONE_USAGE = `Usage: rteam clone <source> <new> [options]

Copies the configuration of an idle employee into a new one: description,
permissions, tools, behaviour settings, AGENTS.md and skills. Metadata, the
generated extension wrapper and a fresh generation are created for the clone;
session history, credentials, caches and trust decisions are never copied.

Options:
  --description <text>      Replace the copied description
  --permission <name=true>  Override a copied permission (repeatable)
  --tool-allow <name>       Add a tool (repeatable)
  --tool-deny <name>        Remove a tool (repeatable)
  --tool-extension <name>   Declare an extension tool (repeatable)
  --setting <key=json>      Deep-merge a settings key (repeatable)
  --agents <file>           Replace the copied AGENTS.md
  --with-extensions         Copy source files from extensions/ (except the wrapper)
  --global-agent-dir <dir>  Credentials source (default: ~/.pi/agent)
  --lock-timeout <seconds>  Maximum time to wait for the locks (default: 30)
  --json`;

async function runClone(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      description: { type: "string" },
      permission: { type: "string", multiple: true },
      "tool-allow": { type: "string", multiple: true },
      "tool-deny": { type: "string", multiple: true },
      "tool-extension": { type: "string", multiple: true },
      setting: { type: "string", multiple: true },
      agents: { type: "string" },
      "with-extensions": { type: "boolean" },
      "global-agent-dir": { type: "string" },
      "lock-timeout": { type: "string" },
    },
    CLONE_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${CLONE_USAGE}\n`);
    return 0;
  }
  const sourceName = requiredPositional(parsed.positionals, 0, "source employee name", CLONE_USAGE);
  const name = requiredPositional(parsed.positionals, 1, "new employee name", CLONE_USAGE);
  assertNoExtraPositionals(parsed.positionals, 2, CLONE_USAGE);
  const description = getString(parsed.values, "description");
  const agentsFile = getString(parsed.values, "agents");
  const permissions = parsePermissions(getStrings(parsed.values, "permission"));
  const tools = toolPatchFromValues(parsed.values);
  const settings = parseSettingAssignments(getStrings(parsed.values, "setting"));
  const globalAgentDir = getString(parsed.values, "global-agent-dir");
  const input: CloneEmployeeInput = {
    name,
    ...(description === undefined ? {} : { description }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(tools === undefined ? {} : { tools }),
    ...(settings === undefined ? {} : { settings }),
    ...(agentsFile === undefined ? {} : { agentsMd: readFileSync(resolve(agentsFile), "utf8") }),
    ...(parsed.values["with-extensions"] === true ? { withExtensions: true } : {}),
  };
  const result = await cloneEmployeeLocked(companyRootFromCwd(), sourceName, input, {
    ...(globalAgentDir === undefined ? {} : { globalAgentDir: resolve(globalAgentDir) }),
    lockTimeoutMs: parseManagementLockTimeout(parsed),
    onWait: lockWaitNotice("company"),
  });
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(`Cloned ${result.source} -> ${result.name}\n`);
    process.stdout.write(`Directory: ${result.employeeDir}\n`);
    process.stdout.write(`Session: ${result.sessionFile} (generation ${result.generation})\n`);
    process.stdout.write(`Copied: ${result.copied.join(", ")}\n`);
    if (result.excluded.length > 0) {
      process.stdout.write(`Not copied: ${result.excluded.join(", ")}\n`);
    }
    printDiagnostics(result.warnings);
  }
  return 0;
}

function parseTimeoutSeconds(value: string | undefined, fallbackMs = 600_000): number {
  if (value === undefined) return fallbackMs;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    usageError(`Timeout must be a positive number of seconds: ${value}`);
  }
  return Math.round(seconds * 1000);
}

/**
 * Management operations wait for the company/employee locks for 30 s by default
 * and fail with `LOCK_TIMEOUT` after that; they never queue forever behind a
 * long task.
 */
function parseManagementLockTimeout(parsed: { values: Record<string, unknown> }): number {
  return parseTimeoutSeconds(getString(parsed.values, "lock-timeout"), DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS);
}

function parsePositiveInteger(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    usageError(`${label} must be a positive integer: ${value}`);
  }
  return number;
}

/** Trust-related runner options shared by the RPC commands. */
function trustRunnerOptions(parsed: { values: Record<string, unknown> }): {
  globalAgentDir?: string;
  noTrustProject?: boolean;
} {
  const globalAgentDir = getString(parsed.values, "global-agent-dir");
  const noTrustProject = parsed.values["no-trust-project"] === true;
  return {
    ...(globalAgentDir === undefined ? {} : { globalAgentDir: resolve(globalAgentDir) }),
    ...(noTrustProject ? { noTrustProject: true } : {}),
  };
}

/** Parse an optional positive integer; `undefined` stays `undefined`. */
function parseOptionalPositiveInteger(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    usageError(`${label} must be a positive integer: ${value}`);
  }
  return number;
}

function parseRestartLimit(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) {
    usageError(`Maximum restarts must be a non-negative integer: ${value}`);
  }
  return number;
}

function lockWaitNotice(target: string): (elapsedMs: number) => void {
  let printed = false;
  return (elapsedMs) => {
    if (printed) return;
    printed = true;
    process.stderr.write(`rteam: waiting for ${target} lock (${Math.round(elapsedMs / 1000)}s)...\n`);
  };
}

function formatUsage(usage: { input: number; output: number; totalTokens: number; cost: number }): string {
  const cost = usage.cost > 0 ? `$${usage.cost.toFixed(4)}` : "$0";
  return `${usage.input} in / ${usage.output} out / ${usage.totalTokens} total / ${cost}`;
}

const DELEGATE_USAGE = `Usage: rteam delegate <name...> --task <text> [options]

Targets run in parallel with no concurrency limit; repeated targets queue on that
employee's lock. Results print in the order the targets are named.

Options:
  --task <text>            Task to hand to the target employee (required)
  --from <name>            Caller identity shown to the target (default: human)
  --expected <text>        Expected output or completion criteria
  --timeout <seconds>      Run timeout (default: 600)
  --lock-timeout <seconds> Maximum time to wait for the employee lock
  --max-generations <n>    Maximum automatic generation restarts (default: 8)
  --global-agent-dir <dir> Operator profile: project trust source (default: ~/.pi/agent)
  --no-trust-project       Never load the workspace .pi resources, even when trusted
  --json`;

async function runDelegate(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      task: { type: "string" },
      from: { type: "string" },
      expected: { type: "string" },
      timeout: { type: "string" },
      "lock-timeout": { type: "string" },
      "max-generations": { type: "string" },
      "global-agent-dir": { type: "string" },
      "no-trust-project": { type: "boolean" },
    },
    DELEGATE_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${DELEGATE_USAGE}\n`);
    return 0;
  }
  const targets = parsed.positionals;
  if (targets.length === 0) usageError("Missing target employee name", DELEGATE_USAGE);
  const task = getString(parsed.values, "task");
  if (task === undefined || task.trim().length === 0) usageError("Missing --task", DELEGATE_USAGE);
  const timeoutMs = parseTimeoutSeconds(getString(parsed.values, "timeout"));
  const lockTimeoutMs = parseTimeoutSeconds(getString(parsed.values, "lock-timeout"), 0);
  const maxRestarts = parsePositiveInteger(
    getString(parsed.values, "max-generations"),
    8,
    "Maximum generations",
  );
  const from = getString(parsed.values, "from") ?? "human";
  const expectedOutput = getString(parsed.values, "expected");
  const trust = trustRunnerOptions(parsed);
  const root = companyRootFromCwd();
  // Every target starts at once; there is no concurrency limit. The employee
  // FIFO lock still serializes repeated targets, and results keep input order.
  const results: DelegateManyResult[] = await delegateMany(
    root,
    targets,
    {
      task,
      from,
      ...(expectedOutput === undefined ? {} : { expectedOutput }),
    },
    {
      timeoutMs,
      maxRestarts,
      ...trust,
      ...(lockTimeoutMs > 0 ? { lockTimeoutMs } : {}),
      onWait: lockWaitNotice(targets.length === 1 ? (targets[0] as string) : "employee"),
    },
  );
  let failed = false;
  for (const entry of results) {
    if (entry.error !== undefined) {
      failed = true;
      process.stderr.write(`rteam: ${entry.target}: ${entry.error}\n`);
      continue;
    }
    const result = entry.result as DelegateResult;
    if (!parsed.values.json) {
      process.stdout.write(`--- ${entry.target} (generation ${result.generation}) ---\n${result.text}\n`);
      process.stdout.write(`usage: ${formatUsage(result.usage)}\n`);
      for (const warning of result.uiWarnings) process.stderr.write(`rteam: ui: ${warning}\n`);
    }
  }
  if (parsed.values.json) printJson(results);
  return failed ? 1 : 0;
}

const CONSULT_USAGE = `Usage: rteam consult <name...> --question <text> [options]

Options:
  --question <text>        Question for the target employee (required)
  --from <name>            Caller identity shown to the target (default: human)
  --generation <n>         1-based generation to read (default: current generation)
  --concurrency <n>        Parallel consultations (default: 4)
  --timeout <seconds>      Run timeout per target (default: 600)
  --global-agent-dir <dir> Operator profile: project trust source (default: ~/.pi/agent)
  --no-trust-project       Never load the workspace .pi resources, even when trusted
  --json`;

async function runConsult(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      question: { type: "string" },
      from: { type: "string" },
      generation: { type: "string" },
      concurrency: { type: "string" },
      timeout: { type: "string" },
      "global-agent-dir": { type: "string" },
      "no-trust-project": { type: "boolean" },
    },
    CONSULT_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${CONSULT_USAGE}\n`);
    return 0;
  }
  const targets = parsed.positionals;
  if (targets.length === 0) usageError("Missing target employee name", CONSULT_USAGE);
  const question = getString(parsed.values, "question");
  if (question === undefined || question.trim().length === 0) {
    usageError("Missing --question", CONSULT_USAGE);
  }
  const concurrency = parsePositiveInteger(getString(parsed.values, "concurrency"), 4, "Concurrency");
  const timeoutMs = parseTimeoutSeconds(getString(parsed.values, "timeout"));
  const from = getString(parsed.values, "from") ?? "human";
  const generation = parseOptionalPositiveInteger(getString(parsed.values, "generation"), "Generation");
  const trust = trustRunnerOptions(parsed);
  const root = companyRootFromCwd();
  const results: ConsultManyResult[] = await consultMany(
    root,
    targets,
    { question, from, ...(generation === undefined ? {} : { generation }) },
    { timeoutMs, concurrency, ...trust },
  );
  let failed = false;
  for (const entry of results) {
    if (entry.error) {
      failed = true;
      process.stderr.write(`rteam: ${entry.target}: ${entry.error}\n`);
    } else if (entry.result && !parsed.values.json) {
      process.stdout.write(`--- ${entry.target} (generation ${entry.result.generation}) ---\n${entry.result.text}\n`);
      process.stdout.write(`usage: ${formatUsage(entry.result.usage)}\n`);
      for (const warning of entry.result.uiWarnings) process.stderr.write(`rteam: ui: ${warning}\n`);
    }
  }
  if (parsed.values.json) printJson(results);
  return failed ? 1 : 0;
}

const COMPACT_USAGE = `Usage: rteam compact <name> [options]

Options:
  --timeout <seconds>      Compaction timeout (default: 600)
  --lock-timeout <seconds> Maximum time to wait for the employee lock
  --global-agent-dir <dir> Operator profile: project trust source (default: ~/.pi/agent)
  --no-trust-project       Never load the workspace .pi resources, even when trusted
  --json`;

async function runCompact(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      timeout: { type: "string" },
      "lock-timeout": { type: "string" },
      "global-agent-dir": { type: "string" },
      "no-trust-project": { type: "boolean" },
    },
    COMPACT_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${COMPACT_USAGE}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", COMPACT_USAGE);
  assertNoExtraPositionals(parsed.positionals, 1, COMPACT_USAGE);
  const timeoutMs = parseTimeoutSeconds(getString(parsed.values, "timeout"));
  const lockTimeoutMs = parseTimeoutSeconds(getString(parsed.values, "lock-timeout"), 0);
  const result = await compactEmployee(companyRootFromCwd(), name, {
    timeoutMs,
    ...trustRunnerOptions(parsed),
    ...(lockTimeoutMs > 0 ? { lockTimeoutMs } : {}),
    onWait: lockWaitNotice(name),
  });
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(
      `Compacted ${name}: generation ${result.oldGeneration} -> ${result.newGeneration} (${result.newFile})\n`,
    );
    process.stdout.write(`old: ${result.oldFile}\n`);
    process.stdout.write(`summary: ${result.compaction.summary.length} chars, ${result.compaction.tokensBefore} tokens before\n`);
  }
  return 0;
}

const CHAT_USAGE = `Usage: rteam chat <name> [options]

Options:
  --max-restarts <n>         Maximum automatic generation restarts (default: 8)
  --global-agent-dir <dir>   Operator profile: presentation, credentials, project trust
                             (default: ~/.pi/agent)
  --no-user-settings         Disable operator presentation inheritance for this chat
  --no-trust-project         Never load the workspace .pi resources, even when trusted
  --json                     Print a summary after the TUI exits`;

async function runChat(args: string[]): Promise<number> {
  const parsed = parseCommand(
    args,
    {
      "max-restarts": { type: "string" },
      "global-agent-dir": { type: "string" },
      "no-user-settings": { type: "boolean" },
      "no-trust-project": { type: "boolean" },
    },
    CHAT_USAGE,
  );
  if (parsed.values.help) {
    process.stdout.write(`${CHAT_USAGE}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", CHAT_USAGE);
  assertNoExtraPositionals(parsed.positionals, 1, CHAT_USAGE);
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    if (process.env.RTEAM_ALLOW_NON_TTY !== "1") {
      throw new RteamError(
        "TASK_FAILED",
        "rteam chat requires an interactive terminal (stdin and stdout must be TTYs)",
        { hint: "Run it directly in a terminal, or set RTEAM_ALLOW_NON_TTY=1 for test harnesses." },
      );
    }
  }
  const maxRestarts = parseRestartLimit(getString(parsed.values, "max-restarts"), 8);
  const globalAgentDir = getString(parsed.values, "global-agent-dir");
  const noUserSettings = parsed.values["no-user-settings"] === true;
  const noTrustProject = parsed.values["no-trust-project"] === true;
  const result = await chatEmployee(companyRootFromCwd(), name, {
    maxRestarts,
    onWait: lockWaitNotice(name),
    ...(globalAgentDir === undefined ? {} : { globalAgentDir: resolve(globalAgentDir) }),
    ...(noUserSettings ? { inheritUserSettings: false } : {}),
    ...(noTrustProject ? { noTrustProject: true } : {}),
  });
  if (parsed.values.json) {
    printJson(result);
  } else if (result.interruptedBy) {
    process.stderr.write(`rteam: chat interrupted by ${result.interruptedBy}\n`);
  } else if (result.exitCode !== 0) {
    process.stderr.write(`rteam: chat exited with code ${result.exitCode}\n`);
  }
  return result.exitCode;
}

/**
 * Short "configured differs from actual" marker for the status table.
 * It is intentionally *not* called pending: a difference can also come from a
 * model that cannot represent the configured thinking level (pi clamps it), or
 * from an in-chat /model change, not only from "next start has not happened yet".
 */
function formatConfigDelta(status: {
  model?: string;
  thinking?: string;
  configuredModel?: string;
  configuredThinking?: string;
}): string {
  const parts: string[] = [];
  if (status.configuredModel !== undefined && status.configuredModel !== status.model) {
    parts.push(`model=${status.configuredModel}`);
  }
  if (status.configuredThinking !== undefined && status.configuredThinking !== status.thinking) {
    parts.push(`thinking=${status.configuredThinking}`);
  }
  return parts.length === 0 ? "-" : parts.join(", ");
}

const STATUS_USAGE = `Usage: rteam status [name] [options]

Options:
  --all                    Include inactive employees
  --json`;

/**
 * CONTEXT column. Only a finite number is a percentage; `null` (pi could not
 * estimate the context after a compaction) and a missing value (the model has no
 * `contextWindow`) both render as `-`. A real `0%` must stay `0%`.
 */
export function formatContext(usage: Pick<ContextUsage, "percent"> | undefined): string {
  const percent = usage?.percent;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "-";
  return `${percent}%`;
}

async function runStatus(args: string[]): Promise<number> {
  const parsed = parseCommand(args, { all: { type: "boolean" } }, STATUS_USAGE);
  if (parsed.values.help) {
    process.stdout.write(`${STATUS_USAGE}\n`);
    return 0;
  }
  assertNoExtraPositionals(parsed.positionals, 1, STATUS_USAGE);
  const root = companyRootFromCwd();
  const explicitName = parsed.positionals[0];
  const targets = explicitName === undefined
    ? listEmployees(root)
        .filter((entry) => entry.employee !== undefined)
        .filter((entry) => parsed.values.all || entry.employee?.metadata.active !== false)
        .map((entry) => entry.name)
    : [explicitName];
  const results: Array<{ target: string; status?: Awaited<ReturnType<typeof getEmployeeStatus>>; error?: string }> = [];
  let failed = false;
  for (const target of targets) {
    try {
      results.push({ target, status: await getEmployeeStatus(root, target) });
    } catch (error) {
      failed = true;
      results.push({ target, error: asErrorMessage(error) });
    }
  }
  // Diagnostics never go to stdout: `--json` output must stay machine-parseable.
  // They are written once per status entry, in both modes.
  const writeStatusWarnings = (entry: (typeof results)[number]): void => {
    for (const warning of entry.status?.costWarnings ?? []) {
      process.stderr.write(`rteam: warning: ${warning.message} [${warning.code}]\n`);
    }
    for (const warning of entry.status?.contextWarnings ?? []) {
      process.stderr.write(`rteam: warning: ${warning.message} [${warning.code}]\n`);
    }
  };
  if (parsed.values.json) {
    printJson(results);
    for (const entry of results) writeStatusWarnings(entry);
    return failed ? 1 : 0;
  }
  if (results.length === 0) {
    process.stdout.write("(no employees)\n");
    return 0;
  }
  process.stdout.write("NAME\tACTIVE\tBUSY\tGEN\tMODEL\tTHINKING\tCONFIG\tCOST\tCONTEXT\tACTIVITY\n");
  for (const entry of results) {
    if (!entry.status) {
      process.stdout.write(`${entry.target}\tERROR\t-\t-\t-\t-\t-\t-\t-\t${truncate(entry.error ?? "unknown error")}\n`);
      continue;
    }
    const status = entry.status;
    const context = formatContext(status.contextUsage);
    const totalCost = status.totalCost === undefined ? "-" : formatCost(status.totalCost);
    process.stdout.write(
      `${status.target}\t${status.active ? "yes" : "no"}\t${status.busy ? "yes" : "no"}\t${status.generation}\t${status.model ?? "-"}\t${status.thinking ?? "-"}\t${formatConfigDelta(status)}\t${totalCost}\t${context}\t${status.recentActivity ?? "-"}\n`,
    );
    if (status.error) process.stderr.write(`rteam: ${status.target}: ${status.error}\n`);
    writeStatusWarnings(entry);
    for (const warning of status.uiWarnings) process.stderr.write(`rteam: ui: ${warning}\n`);
  }
  return failed ? 1 : 0;
}


const DOCTOR_USAGE = `Usage: rteam doctor [--global-agent-dir <dir>] [--json]

Checks:
  Node.js >= 20
  pi >= 1.7.0 from PATH or RTEAM_PI_BIN
  dist/cli.js is present, executable, and has the Node shebang
  global auth.json/model state, current workspace .rteam, and lock writability

Warnings do not change the exit code; installation errors do.`;

function printDoctorReport(report: DoctorReport): void {
  process.stdout.write(`rteam doctor\ncwd: ${report.cwd}\npackage: ${report.packageRoot}\ncredentials: ${report.globalAgentDir}\n\n`);
  for (const entry of report.checks) {
    const marker =
      entry.status === "ok"
        ? "ok"
        : entry.status === "warning"
          ? "warn"
          : entry.status === "error"
            ? "FAIL"
            : "skip";
    process.stdout.write(`[${marker}] ${entry.label}: ${entry.message}\n`);
    if (entry.hint !== undefined) process.stdout.write(`       hint: ${entry.hint}\n`);
  }
  const { summary } = report;
  process.stdout.write(
    `\nResult: ${summary.ok} ok, ${summary.warnings} warning(s), ${summary.errors} error(s), ${summary.skipped} skipped\n`,
  );
}

function runDoctorCommand(args: string[]): number {
  const parsed = parseCommand(args, { "global-agent-dir": { type: "string" } }, DOCTOR_USAGE);
  if (parsed.values.help) {
    process.stdout.write(`${DOCTOR_USAGE}\n`);
    return 0;
  }
  assertNoExtraPositionals(parsed.positionals, 0, DOCTOR_USAGE);
  const globalAgentDir = getString(parsed.values, "global-agent-dir");
  const report = runDoctorChecks({
    ...(globalAgentDir === undefined ? {} : { globalAgentDir: resolve(globalAgentDir) }),
  });
  if (parsed.values.json) {
    printJson(report);
  } else {
    printDoctorReport(report);
  }
  return report.ok ? 0 : 1;
}

const HELP = `rteam ${VERSION}

Usage: rteam <command> [options]

Commands:
  init                         Create .rteam in the current workspace
  list                         List active employees (--all includes inactive)
  show <name>                  Show employee data and effective tool allowlist
  recruit <name>               Create a new employee profile
  update <name>                Change description, model, tools, skills, AGENTS, permissions
  history <name>               Show generation files
  fire <name>                  Mark inactive (or --purge --yes to delete)
  rename <old> <new>           Rename an idle employee (no alias, history kept)
  clone <source> <new>         Copy an idle employee's configuration into a new one
  delegate <name...>           Hand a task to one or more employees
  consult <name...>            Ask one-shot questions without writing their sessions
  compact <name>               Compact and create a new generation
  chat <name>                  Open the employee TUI
  status [name]                Show busy state and context usage
  doctor                       Check Node, pi, dist, credentials, workspace, and locks

Run "rteam <command> --help" for command options.`;

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...args] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  try {
    switch (command) {
      case "init":
        return await runInit(args);
      case "list":
        return await runList(args);
      case "show":
        return await runShow(args);
      case "history":
        return await runHistory(args);
      case "recruit":
        return await runRecruit(args);
      case "update":
        return await runUpdate(args);
      case "fire":
        return await runFire(args);
      case "rename":
        return await runRename(args);
      case "clone":
        return await runClone(args);
      case "delegate":
        return await runDelegate(args);
      case "consult":
        return await runConsult(args);
      case "compact":
        return await runCompact(args);
      case "chat":
        return await runChat(args);
      case "status":
        return await runStatus(args);
      case "doctor":
        return runDoctorCommand(args);
      default:
        usageError(`Unknown command "${command}"`, HELP);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`rteam: ${error.message}\n`);
      return 2;
    }
    if (isRteamError(error)) {
      process.stderr.write(`rteam: ${error.message}\n`);
      if (error.hint) process.stderr.write(`rteam: hint: ${error.hint}\n`);
      if (process.env.RTEAM_DEBUG) process.stderr.write(`${error.stack ?? ""}\n`);
      return 1;
    }
    if (error instanceof Error) {
      process.stderr.write(`rteam: ${error.message}\n`);
      if (process.env.RTEAM_DEBUG) process.stderr.write(`${error.stack ?? ""}\n`);
      return 1;
    }
    process.stderr.write(`rteam: ${asErrorMessage(error)}\n`);
    return 1;
  }
}

function isMainEntry(entry: string | undefined): boolean {
  if (entry === undefined) return false;
  if (import.meta.url === pathToFileURL(entry).href) return true;
  // npm link and other launchers may invoke a symlink whose path differs from
  // the real module URL. Compare the resolved target too.
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

const entry = process.argv[1];
if (isMainEntry(entry)) {
  void main().then((code) => {
    process.exitCode = code;
  }, (error: unknown) => {
    process.stderr.write(`rteam: ${asErrorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
