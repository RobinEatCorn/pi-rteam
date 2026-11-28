import { accessSync, constants, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isAbsolute, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findCompanyRoot, type CompanyPaths } from "./company.js";
import { asErrorMessage, isRteamError } from "./errors.js";
import { defaultGlobalAgentDir } from "./scaffold.js";

export const MIN_NODE_VERSION = { major: 20, minor: 0, patch: 0 } as const;
export const MIN_PI_VERSION = { major: 1, minor: 7, patch: 0 } as const;

export type DoctorStatus = "ok" | "warning" | "error" | "skip";

export interface Semver {
  major: number;
  minor: number;
  patch: number;
}

export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorStatus;
  message: string;
  hint?: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface DoctorSummary {
  ok: number;
  warnings: number;
  errors: number;
  skipped: number;
}

export interface DoctorReport {
  ok: boolean;
  cwd: string;
  packageRoot: string;
  globalAgentDir: string;
  checks: DoctorCheck[];
  summary: DoctorSummary;
}

export interface DoctorOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Override the global agent directory that contains auth.json/models.json. */
  globalAgentDir?: string;
  /** Override the package root; mainly for tests and embedding. */
  packageRoot?: string;
  /** Override the reported Node.js version; mainly for tests. */
  nodeVersion?: string;
  /** Timeout for the `pi --version` probe. */
  piVersionTimeoutMs?: number;
}

interface CheckOptions {
  hint?: string;
  details?: Record<string, string | number | boolean | null>;
}

function check(
  id: string,
  label: string,
  status: DoctorStatus,
  message: string,
  options: CheckOptions = {},
): DoctorCheck {
  return {
    id,
    label,
    status,
    message,
    ...(options.hint === undefined ? {} : { hint: options.hint }),
    ...(options.details === undefined ? {} : { details: options.details }),
  };
}

function truncate(text: string, length = 300): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

export function parseSemver(text: string): Semver | undefined {
  const match = /(?:^|[^0-9])(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isInteger)) return undefined;
  return { major, minor, patch };
}

export function compareSemver(left: Semver, right: Semver): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  return 0;
}

function formatSemver(version: Semver): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

function checkNode(nodeVersion: string): DoctorCheck {
  const parsed = parseSemver(nodeVersion);
  if (parsed === undefined) {
    return check("node", "Node.js", "error", `Cannot parse version "${nodeVersion}"`, {
      hint: "Run `node --version` manually and use Node.js 20 or newer.",
      details: { version: nodeVersion, required: ">=20.0.0" },
    });
  }
  const supported = compareSemver(parsed, MIN_NODE_VERSION) >= 0;
  return check(
    "node",
    "Node.js",
    supported ? "ok" : "error",
    supported
      ? `${formatSemver(parsed)} (requires >= 20)`
      : `${formatSemver(parsed)} is older than the required >= 20`,
    supported
      ? { details: { version: formatSemver(parsed), required: ">=20.0.0" } }
      : {
          hint: "Install Node.js 20 or newer and rerun `rteam doctor`.",
          details: { version: formatSemver(parsed), required: ">=20.0.0" },
        },
  );
}

function looksLikePath(value: string): boolean {
  return isAbsolute(value) || value.includes("/") || value.includes("\\");
}

function executablePathError(path: string): string | undefined {
  if (!existsSync(path)) return `does not exist: ${path}`;
  let info;
  try {
    info = statSync(path);
  } catch (error) {
    return `cannot be inspected: ${path} (${asErrorMessage(error)})`;
  }
  if (!info.isFile()) return `is not a file: ${path}`;
  try {
    accessSync(path, constants.X_OK);
  } catch (error) {
    return `is not executable: ${path} (${asErrorMessage(error)})`;
  }
  return undefined;
}

interface PiProbe {
  source: "RTEAM_PI_BIN" | "PATH";
  command: string;
  spawnError?: string;
  exitCode: number | null;
  output: string;
}

function probePi(cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): PiProbe {
  const configured = env.RTEAM_PI_BIN ?? "";
  const source: PiProbe["source"] = configured.length > 0 ? "RTEAM_PI_BIN" : "PATH";
  let command = configured.length > 0 ? configured : "pi";

  if (source === "RTEAM_PI_BIN" && looksLikePath(command)) {
    const target = resolve(cwd, command);
    const pathError = executablePathError(target);
    if (pathError !== undefined) {
      return {
        source,
        command: target,
        spawnError: pathError,
        exitCode: null,
        output: "",
      };
    }
    command = target;
  }

  const result = spawnSync(command, ["--version"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
  });
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  return {
    source,
    command,
    ...(result.error === undefined ? {} : { spawnError: asErrorMessage(result.error) }),
    exitCode: result.status,
    output: `${stdout}${stderr}`.trim(),
  };
}

function checkPiCommand(probe: PiProbe): DoctorCheck {
  const sourceLabel = probe.source === "RTEAM_PI_BIN" ? "RTEAM_PI_BIN" : "PATH";
  if (probe.spawnError !== undefined) {
    return check(
      "pi-command",
      "pi command",
      "error",
      `Cannot run pi from ${sourceLabel}: ${probe.command} ${probe.spawnError}`,
      {
        hint:
          probe.source === "RTEAM_PI_BIN"
            ? "Fix RTEAM_PI_BIN or unset it to use pi from PATH."
            : "Install pi >= 1.7.0 and ensure it is on PATH, or set RTEAM_PI_BIN.",
        details: { source: sourceLabel, command: probe.command, error: probe.spawnError },
      },
    );
  }
  return check(
    "pi-command",
    "pi command",
    "ok",
    probe.source === "RTEAM_PI_BIN"
      ? `Using RTEAM_PI_BIN=${probe.command}`
      : `Found pi on PATH: ${probe.command}`,
    { details: { source: sourceLabel, command: probe.command, exitCode: probe.exitCode } },
  );
}

function checkPiVersion(probe: PiProbe): DoctorCheck {
  if (probe.spawnError !== undefined) {
    return check("pi-version", "pi version", "skip", "pi command is unavailable; version not checked");
  }
  if (probe.exitCode !== 0) {
    return check(
      "pi-version",
      "pi version",
      "error",
      `--version exited with code ${probe.exitCode === null ? "unknown" : probe.exitCode}`,
      {
        hint: "Run `pi --version` manually; if it fails, repair the pi installation.",
        details: { command: probe.command, exitCode: probe.exitCode, output: truncate(probe.output) },
      },
    );
  }
  const parsed = parseSemver(probe.output);
  if (parsed === undefined) {
    return check(
      "pi-version",
      "pi version",
      "warning",
      `Could not parse the version from "${truncate(probe.output, 120)}"`,
      {
        hint: "Run `pi --version` manually and ensure pi >= 1.7.0.",
        details: { command: probe.command, output: truncate(probe.output), required: ">=1.7.0" },
      },
    );
  }
  const supported = compareSemver(parsed, MIN_PI_VERSION) >= 0;
  return check(
    "pi-version",
    "pi version",
    supported ? "ok" : "error",
    supported
      ? `${formatSemver(parsed)} (requires >= 1.7.0)`
      : `${formatSemver(parsed)} is older than the required >= 1.7.0`,
    supported
      ? { details: { version: formatSemver(parsed), required: ">=1.7.0" } }
      : {
          hint: "Upgrade pi to 1.7.0 or newer; rteam relies on --agent-dir support.",
          details: { version: formatSemver(parsed), required: ">=1.7.0" },
        },
  );
}

function checkDist(packageRoot: string): DoctorCheck {
  const cliPath = join(packageRoot, "dist", "cli.js");
  let info;
  try {
    info = statSync(cliPath);
  } catch (error) {
    return check("dist", "dist CLI", "error", `Cannot find ${cliPath}`, {
      hint: "In a source checkout run `npm run compile` and commit dist/; otherwise reinstall rteam.",
      details: { path: cliPath, packageRoot, error: asErrorMessage(error) },
    });
  }
  if (!info.isFile()) {
    return check("dist", "dist CLI", "error", `${cliPath} is not a regular file`, {
      hint: "Reinstall rteam or rebuild dist/.",
      details: { path: cliPath, packageRoot },
    });
  }
  try {
    accessSync(cliPath, constants.X_OK);
  } catch (error) {
    return check("dist", "dist CLI", "error", `${cliPath} is not executable`, {
      hint: "Run `npm run compile` and commit the file mode, or reinstall rteam.",
      details: { path: cliPath, packageRoot, error: asErrorMessage(error) },
    });
  }
  let firstLine = "";
  try {
    firstLine = readFileSync(cliPath, "utf8").split(/\r?\n/, 1)[0] ?? "";
  } catch (error) {
    return check("dist", "dist CLI", "error", `Cannot read ${cliPath}`, {
      hint: "Reinstall rteam or rebuild dist/.",
      details: { path: cliPath, packageRoot, error: asErrorMessage(error) },
    });
  }
  if (firstLine !== "#!/usr/bin/env node") {
    return check("dist", "dist CLI", "error", `${cliPath} does not start with the Node shebang`, {
      hint: "Run `npm run compile`; do not edit dist/ by hand.",
      details: { path: cliPath, packageRoot, firstLine },
    });
  }
  return check("dist", "dist CLI", "ok", `Found executable ${cliPath}`, {
    details: { path: cliPath, packageRoot },
  });
}

function checkResource(resource: "auth.json" | "models.json", globalAgentDir: string): DoctorCheck {
  const path = join(globalAgentDir, resource);
  let info;
  try {
    info = statSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return check(
      `global-${resource}`,
      resource,
      "warning",
      code === "ENOENT" ? `${resource} not found at ${path}` : `Cannot inspect ${path}: ${asErrorMessage(error)}`,
      {
        hint: "Configure pi credentials/models or set RTEAM_GLOBAL_AGENT_DIR.",
        details: { path, exists: code !== "ENOENT" },
      },
    );
  }
  if (!info.isFile()) {
    return check(`global-${resource}`, resource, "warning", `${path} is not a regular file`, {
      hint: "Point RTEAM_GLOBAL_AGENT_DIR at the directory containing pi's auth.json/models.json.",
      details: { path, exists: true },
    });
  }
  try {
    accessSync(path, constants.R_OK);
  } catch (error) {
    return check(`global-${resource}`, resource, "warning", `Cannot read ${path}: ${asErrorMessage(error)}`, {
      hint: "Check file permissions or point RTEAM_GLOBAL_AGENT_DIR at a readable profile.",
      details: { path, exists: true },
    });
  }
  return check(`global-${resource}`, resource, "ok", `Found ${path}`, {
    details: { path, exists: true },
  });
}

interface WorkspaceCheck {
  check: DoctorCheck;
  company?: CompanyPaths;
}

function checkWorkspace(cwd: string): WorkspaceCheck {
  try {
    const company = findCompanyRoot(cwd);
    return {
      company,
      check: check("workspace", "Workspace", "ok", `Company found at ${company.companyDir}`, {
        details: { cwd, workspaceRoot: company.workspaceRoot, companyDir: company.companyDir },
      }),
    };
  } catch (error) {
    if (isRteamError(error) && error.code === "COMPANY_NOT_FOUND") {
      return {
        check: check("workspace", "Workspace", "warning", `No rteam company found from ${cwd}`, {
          hint: "Run `rteam init` in the workspace root to create .rteam/.",
          details: { cwd },
        }),
      };
    }
    return {
      check: check("workspace", "Workspace", "error", asErrorMessage(error), {
        ...(isRteamError(error) && error.hint !== undefined ? { hint: error.hint } : {}),
        details: { cwd },
      }),
    };
  }
}

function checkLockDirectory(company: CompanyPaths): DoctorCheck {
  const lockDir = join(company.companyDir, "locks");
  let target = lockDir;
  let lockDirExists = false;
  try {
    const info = statSync(lockDir);
    if (!info.isDirectory()) {
      return check("lock-dir", "Lock directory", "error", `${lockDir} is not a directory`, {
        hint: "Remove or rename the path, then rerun `rteam doctor`.",
        details: { path: lockDir },
      });
    }
    lockDirExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return check("lock-dir", "Lock directory", "error", `Cannot inspect ${lockDir}: ${asErrorMessage(error)}`, {
        hint: "Check .rteam permissions.",
        details: { path: lockDir },
      });
    }
    // The locks directory is created lazily. Probe the company directory so a
    // read-only doctor run does not create persistent state.
    target = company.companyDir;
  }

  const probe = join(target, `.rteam-doctor-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    writeFileSync(probe, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    return check(
      "lock-dir",
      "Lock directory",
      "error",
      `Cannot write a lock probe in ${target}: ${asErrorMessage(error)}`,
      {
        hint: `Make ${target} writable for the user running rteam.`,
        details: { path: lockDir, probe: target, locksDirExists: lockDirExists },
      },
    );
  } finally {
    try {
      unlinkSync(probe);
    } catch {
      // Best-effort cleanup; a leftover probe is harmless and clearly named.
    }
  }

  return check(
    "lock-dir",
    "Lock directory",
    "ok",
    lockDirExists
      ? `Lock directory is writable: ${lockDir}`
      : `Company directory is writable; locks/ will be created on demand: ${lockDir}`,
    { details: { path: lockDir, locksDirExists: lockDirExists } },
  );
}

function skipLockDirectory(): DoctorCheck {
  return check("lock-dir", "Lock directory", "skip", "No company; lock directory not checked", {
    hint: "Run `rteam init` to create a workspace, then rerun `rteam doctor`.",
  });
}

function defaultPackageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const cwd = resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const packageRoot = resolve(options.packageRoot ?? defaultPackageRoot());
  const globalAgentDir = resolve(options.globalAgentDir ?? defaultGlobalAgentDir(env));
  const probe = probePi(cwd, env, options.piVersionTimeoutMs ?? 5_000);

  const checks: DoctorCheck[] = [
    checkNode(options.nodeVersion ?? process.versions.node),
    checkPiCommand(probe),
    checkPiVersion(probe),
    checkDist(packageRoot),
    checkResource("auth.json", globalAgentDir),
    checkResource("models.json", globalAgentDir),
  ];

  const workspace = checkWorkspace(cwd);
  checks.push(workspace.check);
  checks.push(workspace.company === undefined ? skipLockDirectory() : checkLockDirectory(workspace.company));

  const summary: DoctorSummary = { ok: 0, warnings: 0, errors: 0, skipped: 0 };
  for (const entry of checks) {
    switch (entry.status) {
      case "ok":
        summary.ok += 1;
        break;
      case "warning":
        summary.warnings += 1;
        break;
      case "error":
        summary.errors += 1;
        break;
      case "skip":
        summary.skipped += 1;
        break;
    }
  }

  return {
    ok: summary.errors === 0,
    cwd,
    packageRoot,
    globalAgentDir,
    checks,
    summary,
  };
}
