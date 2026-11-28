#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { findCompanyRoot, initCompany } from "./company.js";
import { getEmployeeDetails, getEmployeeHistory, listEmployees } from "./employee.js";
import { asErrorMessage, isRteamError } from "./errors.js";
import { fireEmployee, parseModelSpec, updateEmployee } from "./operations.js";
import { parsePermissionAssignment } from "./permissions.js";
import { recruitEmployee } from "./scaffold.js";
import type {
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
  if (parsed.values.json) {
    printJson(details);
    return 0;
  }
  const employee = details.employee;
  process.stdout.write(`Name: ${employee.metadata.name}\n`);
  process.stdout.write(`Description: ${employee.metadata.description || "(none)"}\n`);
  process.stdout.write(`Active: ${employee.metadata.active ? "yes" : "no"}\n`);
  process.stdout.write(`Directory: ${employee.employeeDir}\n`);
  process.stdout.write(`Current generation: ${employee.metadata.generation.current} (${employee.metadata.generation.currentFile})\n`);
  process.stdout.write(`Generations: ${details.generationCount} total\n`);
  process.stdout.write(`Permissions: ${formatPermissions(employee.metadata.permissions)}\n`);
  process.stdout.write(`Tools: ${details.allowlist.tools.join(", ")}\n`);
  process.stdout.write(`Resources: ${details.resources.map((resource) => `${resource.name}=${resource.kind}${resource.target ? ` -> ${resource.target}` : ""}`).join(", ")}\n`);
  printDiagnostics(employee.warnings);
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
  --permission <name=true>      delegate, consult, compact-self, compact-others, manage
  --tool-allow <name>           Add a tool (repeatable)
  --tool-deny <name>            Remove a tool (repeatable)
  --tool-extension <name>       Declare an extension tool (repeatable)
  --skill <dir>                 Install a skill directory containing SKILL.md
  --agents <file>               Use a custom AGENTS.md
  --global-agent-dir <dir>      Credentials source (default: ~/.pi/agent)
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

function runRecruit(args: string[]): number {
  const parsed = parseCommand(
    args,
    {
      description: { type: "string" },
      model: { type: "string" },
      permission: { type: "string", multiple: true },
      "tool-allow": { type: "string", multiple: true },
      "tool-deny": { type: "string", multiple: true },
      "tool-extension": { type: "string", multiple: true },
      skill: { type: "string", multiple: true },
      agents: { type: "string" },
      "global-agent-dir": { type: "string" },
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
  const agentsFile = getString(parsed.values, "agents");
  const permissions = parsePermissions(getStrings(parsed.values, "permission"));
  const tools = toolPatchFromValues(parsed.values);
  const skills = parseSkills(getStrings(parsed.values, "skill"));
  const globalAgentDir = getString(parsed.values, "global-agent-dir");
  const input: RecruitEmployeeInput = {
    name,
    ...(description === undefined ? {} : { description }),
    ...(model === undefined ? {} : { model: parseModelSpec(model) }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(tools === undefined ? {} : { tools }),
    ...(skills === undefined ? {} : { skills }),
    ...(agentsFile === undefined ? {} : { agentsMd: readFileSync(resolve(agentsFile), "utf8") }),
  };
  const result = recruitEmployee(input, {
    workspaceRoot: companyRootFromCwd(),
    ...(globalAgentDir === undefined ? {} : { globalAgentDir: resolve(globalAgentDir) }),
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
  --permission <name=true>      Change a permission
  --tool-allow <name>           Replace allow list (repeatable)
  --tool-deny <name>            Replace deny list (repeatable)
  --tool-extension <name>       Replace extension tool list (repeatable)
  --setting <key=json>          Deep-merge a settings key (repeatable)
  --agents <file>               Replace AGENTS.md
  --skill <dir>                 Install a skill directory
  --remove-skill <name>         Remove a skill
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

function runUpdate(args: string[]): number {
  const parsed = parseCommand(
    args,
    {
      description: { type: "string" },
      model: { type: "string" },
      "clear-model": { type: "boolean" },
      permission: { type: "string", multiple: true },
      "tool-allow": { type: "string", multiple: true },
      "tool-deny": { type: "string", multiple: true },
      "tool-extension": { type: "string", multiple: true },
      setting: { type: "string", multiple: true },
      agents: { type: "string" },
      skill: { type: "string", multiple: true },
      "remove-skill": { type: "string", multiple: true },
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
  const description = getString(parsed.values, "description");
  const model = getString(parsed.values, "model");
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
  const result = updateEmployee(companyRootFromCwd(), name, input);
  if (parsed.values.json) {
    printJson(result);
  } else {
    process.stdout.write(`Updated ${result.employee.metadata.name}\n`);
    process.stdout.write(`Changed: ${result.changed.length > 0 ? result.changed.join(", ") : "(metadata only)"}\n`);
    for (const message of result.cacheInvalidation) process.stderr.write(`rteam: cache: ${message}\n`);
    printDiagnostics(result.warnings);
  }
  return 0;
}

function fireUsage(): string {
  return "Usage: rteam fire <name> [--purge --yes] [--json]";
}

function runFire(args: string[]): number {
  const parsed = parseCommand(
    args,
    { purge: { type: "boolean" }, yes: { type: "boolean" } },
    fireUsage(),
  );
  if (parsed.values.help) {
    process.stdout.write(`${fireUsage()}\n`);
    return 0;
  }
  const name = requiredPositional(parsed.positionals, 0, "employee name", fireUsage());
  assertNoExtraPositionals(parsed.positionals, 1, fireUsage());
  const result = fireEmployee(companyRootFromCwd(), name, {
    ...(parsed.values.purge === true ? { purge: true } : {}),
    ...(parsed.values.yes === true ? { confirmPurge: true } : {}),
  });
  if (parsed.values.json) {
    printJson(result);
  } else if (result.purged) {
    process.stdout.write(`Purged employee ${result.name} (${result.employeeDir})\n`);
  } else {
    process.stdout.write(`Fired ${result.name}; sessions preserved in ${result.employeeDir}\n`);
  }
  return 0;
}

function notImplemented(command: string): number {
  process.stderr.write(
    `rteam: ${command} is not implemented in the task-group-2 core yet; it will be added with the RPC runner.\n`,
  );
  return 2;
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
  delegate|consult|compact|chat|status
                               Added with the RPC runner in task group 3

Run "rteam <command> --help" for command options.`;

export function main(argv: string[] = process.argv.slice(2)): number {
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
        return runInit(args);
      case "list":
        return runList(args);
      case "show":
        return runShow(args);
      case "history":
        return runHistory(args);
      case "recruit":
        return runRecruit(args);
      case "update":
        return runUpdate(args);
      case "fire":
        return runFire(args);
      case "delegate":
      case "consult":
      case "compact":
      case "chat":
      case "status":
        return notImplemented(command);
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
    if (isRteamError(error) === false && error instanceof Error) {
      process.stderr.write(`rteam: ${error.message}\n`);
      if (process.env.RTEAM_DEBUG) process.stderr.write(`${error.stack ?? ""}\n`);
      return 1;
    }
    process.stderr.write(`rteam: ${asErrorMessage(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = main();
}
