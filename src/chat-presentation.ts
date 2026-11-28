/**
 * Presentation overlay for `rteam chat` (Phase 3, D1=A / D2=A / D3=A).
 *
 * `rteam chat` runs pi with the employee profile as `agentDir`, so an operator's
 * global display preferences (tuiMode, theme, keybindings, terminal/editor ...) do
 * not apply. This module builds a stable shadow `agentDir` ("overlay") per operator:
 *
 * - employee resources are linked in (symlink, with hardlink/copy fallback for files);
 * - `settings.json` merges only the operator presentation keys, then the employee
 *   settings (so employee behavior keys always win);
 * - `keybindings.json` merges operator + employee (employee action wins);
 * - `themes/` is a real directory (global theme files linked in, employee themes win).
 *
 * The overlay path is stable because pi's resume hint points at it
 * (`pi --agent-dir <overlay> --session-dir <overlay>/sessions --session <id>`).
 * Deleting it breaks that resume command, so nothing here removes it implicitly.
 *
 * This module never loads global extensions/skills/prompts/MCP/AGENTS, never reads
 * `PI_CODING_AGENT_DIR` as the operator source, and never writes to the employee
 * profile or the operator's global agent directory.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDir, isPlainObject, relativeInside, writeJsonAtomicSync } from "./fs-utils.js";
import type { Diagnostic } from "./types.js";
import { TRUST_FILE_NAME, globalTrustPath } from "./project-trust.js";

// ---------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------

/**
 * Display/interaction settings inherited from the operator's global profile.
 *
 * Deliberately excludes every behavior key: model/thinking/thinkingBudgets,
 * tools/codemode, compaction/branchSummary/retry/transport/http*, shell/npm/selfUpdate,
 * sessionDir/defaultProjectTrust, packages/extensions/skills/prompts, telemetry,
 * `$schema`, and the deprecation shims. `themes` is handled separately (path merge).
 */
export const PRESENTATION_SETTING_KEYS = [
  "theme",
  "tuiMode",
  "fullscreenExitOutput",
  "fullscreenScrollbar",
  "fullscreenCopyOnSelect",
  "fullscreenWheelScrollLines",
  "quietStartup",
  "collapseChangelog",
  "editorPaddingX",
  "outputPad",
  "autocompleteMaxVisible",
  "showHardwareCursor",
  "externalEditor",
  "doubleEscapeAction",
  "treeFilterMode",
  "steeringMode",
  "followUpMode",
  "hideThinkingBlock",
  "enableSkillCommands",
  "sessionShareDestination",
  "terminal",
  "images",
  "markdown",
  "warnings",
  "notices",
] as const;

export type PresentationSettingKey = (typeof PRESENTATION_SETTING_KEYS)[number];

/** How employee resources are exposed in the overlay. TG1 fixed this to symlinks. */
export const PRESENTATION_RESOURCE_MODE = "symlink" as const;
export type PresentationResourceMode = typeof PRESENTATION_RESOURCE_MODE;

export const PRESENTATION_OVERLAY_VERSION = 1 as const;
export const PRESENTATION_OVERLAY_DIR_NAME = `v${PRESENTATION_OVERLAY_VERSION}`;

/** Directory name segment for the per-company overlay root. */
export const PRESENTATION_RUNTIME_DIR = "runtime";
export const PRESENTATION_CHAT_DIR = "chat";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The subset of an employee profile this module needs. `LoadedEmployee` satisfies it. */
export interface PresentationEmployee {
  employeeDir: string;
  companyDir?: string;
  name?: string;
  settings: Record<string, unknown>;
}

export interface ResolvePresentationSourceOptions {
  /** Explicit `--global-agent-dir` value. Highest priority. */
  globalAgentDir?: string;
  /** Environment used for `RTEAM_GLOBAL_AGENT_DIR`; defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
}

export type PresentationSource =
  | { mode: "global"; agentDir: string; warnings: Diagnostic[] }
  | { mode: "off"; warnings: Diagnostic[] };

export interface GlobalPresentation {
  sourceAgentDir: string;
  /** True when the operator profile has any display content to inherit. */
  hasPresentation: boolean;
  /** Inherited presentation settings (never behavior keys, never `themes`). */
  settings: Record<string, unknown>;
  /** Operator keybindings, when the file parsed. */
  keybindings?: Record<string, unknown>;
  /** Operator `settings.themes` entries, made absolute against the global dir. */
  themePaths: string[];
  /** `*.json` files found in `<global>/themes` (absolute, sorted). */
  themeFiles: string[];
  warnings: Diagnostic[];
}

export interface MergePresentationSettingsOptions {
  /** Presentation-only settings from `loadGlobalPresentation`. */
  global: Record<string, unknown>;
  employee: Record<string, unknown>;
  globalAgentDir: string;
  employeeDir: string;
}

export interface PresentationLinkOps {
  symlink(target: string, path: string, type: "file" | "dir" | "junction"): void;
  hardlink(target: string, path: string): void;
  copyFile(target: string, path: string): void;
}

export interface BuildPresentationOverlayOptions {
  now?: Date;
  /** Recorded in `meta.json`; defaults to rteam's package version. */
  rteamVersion?: string;
  /** Injected for tests; defaults to the real `node:fs` operations. */
  link?: Partial<PresentationLinkOps>;
  /** Injected for tests; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

export interface PresentationOverlay {
  /**
   * `overlay`: chat should use `agentDir`.
   * `off`: no presentation content or the overlay could not be built; chat keeps
   * the employee directory (and may pass best-effort TUI flags).
   */
  mode: "overlay" | "off";
  agentDir: string;
  resourceMode: PresentationResourceMode;
  /**
   * Only set when the overlay could not be built (link/write failure). `rteam chat`
   * reports this as a `fallback`, versus a plain `off` when the operator has nothing
   * to inherit. On `off`, `agentDir` is the employee directory.
   */
  failed?: true;
  warnings: Diagnostic[];
}

export interface PresentationOverlayMeta {
  version: typeof PRESENTATION_OVERLAY_VERSION;
  sourceAgentDir: string;
  employeeDir: string;
  createdAt: string;
  updatedAt: string;
  rteamVersion: string;
  resourceMode: PresentationResourceMode;
}

export interface RemovePresentationOverlayResult {
  /** Path that was targeted (whether or not it existed). */
  path: string;
  removed: boolean;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const CREDENTIAL_FILES = new Set(["auth.json", "models.json"]);

/**
 * Names the overlay generates itself. Every other top-level employee entry is linked
 * dynamically, so `mcp.json`, `SYSTEM.md`, `APPEND_SYSTEM.md`, `AGENTS.override.md`,
 * `CLAUDE.md`, npm/git caches, and any custom file or directory are visible in the
 * overlay without a fixed allowlist.
 */
const GENERATED_ENTRIES = new Set([
  "settings.json",
  "keybindings.json",
  "themes",
  "meta.json",
]);

/**
 * Top-level entries pi owns inside the overlay and rteam must never delete:
 *
 * - `bin/` holds the fd/ripgrep binaries pi downloads into `<agentDir>/bin`. Deleting
 *   it made every fresh overlay re-download them; keeping it makes the overlay a
 *   per-employee cache. An employee that ships its own `bin/` is still linked.
 * - `trust.json` is a symlink to the operator's global trust store (see
 *   `syncTrustStore`), so `/trust` persists operator-wide instead of per overlay.
 */
const PRESERVED_ENTRIES = new Set<string>(["bin", TRUST_FILE_NAME]);

interface TopLevelEntry {
  name: string;
  kind: "file" | "dir";
}

function isGeneratedEntryName(name: string): boolean {
  return GENERATED_ENTRIES.has(name) || name.startsWith(".") || name.includes(".tmp-");
}

/**
 * List the employee's top-level resources, following symlinks to learn whether they
 * are files or directories. Broken links and special files are skipped.
 */
function listEmployeeTopLevel(employeeDir: string): TopLevelEntry[] {
  const entries: TopLevelEntry[] = [];
  let dirEntries;
  try {
    dirEntries = readdirSync(employeeDir, { withFileTypes: true });
  } catch {
    return entries;
  }
  for (const entry of dirEntries) {
    if (isGeneratedEntryName(entry.name)) continue;
    let isDirectory = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const stats = statSync(join(employeeDir, entry.name));
        isDirectory = stats.isDirectory();
        isFile = stats.isFile();
      } catch {
        // Broken symlink: nothing to link.
        continue;
      }
    }
    if (isDirectory) entries.push({ name: entry.name, kind: "dir" });
    else if (isFile) entries.push({ name: entry.name, kind: "file" });
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}

function warning(code: string, message: string): Diagnostic {
  return { severity: "warning", code, message };
}

function info(code: string, message: string): Diagnostic {
  return { severity: "info", code, message };
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** Clone plain JSON-ish data so callers' inputs are never mutated or aliased. */
function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => cloneValue(entry)) as unknown as T;
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) copy[key] = cloneValue(entry);
    return copy as unknown as T;
  }
  return value;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function isNonLocalResource(entry: string): boolean {
  const trimmed = entry.trim();
  return (
    trimmed.startsWith("npm:") ||
    trimmed.startsWith("git:") ||
    trimmed.startsWith("github:") ||
    trimmed.startsWith("http:") ||
    trimmed.startsWith("https:") ||
    trimmed.startsWith("ssh:") ||
    trimmed.startsWith("builtin:")
  );
}

/**
 * Make a resource entry absolute against `baseDir`, keeping any `+`/`-`/`!` prefix
 * and leaving non-local sources (`npm:`, `git:`, `builtin:` ...) untouched.
 */
export function absolutizeResourceEntry(entry: string, baseDir: string): string {
  const trimmed = entry.trim();
  if (trimmed.length === 0) return trimmed;
  const prefix = trimmed.startsWith("+") || trimmed.startsWith("-") || trimmed.startsWith("!")
    ? trimmed.slice(0, 1)
    : "";
  const rest = prefix ? trimmed.slice(1) : trimmed;
  if (rest.length === 0 || isNonLocalResource(rest)) return `${prefix}${rest}`;
  let expanded = rest;
  if (expanded === "~") expanded = homedir();
  else if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = join(homedir(), expanded.slice(2));
  }
  const absolute = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded);
  return `${prefix}${absolute}`;
}

/** Absolute-ize every local entry, preserving order and prefixes. */
export function absolutizeResourceEntries(entries: unknown, baseDir: string): string[] {
  return stringArray(entries).map((entry) => absolutizeResourceEntry(entry, baseDir));
}

function dedupe(entries: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function readJsonObjectIfExists(
  path: string,
  code: string,
  warnings: Diagnostic[],
): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    warnings.push(warning(code, `Cannot read ${path}: ${messageOf(error)}`));
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    warnings.push(warning(code, `Ignoring invalid JSON in ${path}: ${messageOf(error)}`));
    return undefined;
  }
  if (!isPlainObject(parsed)) {
    warnings.push(warning(code, `Ignoring ${path}: expected a JSON object`));
    return undefined;
  }
  return parsed;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function realResolve(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function entryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function listThemeFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .sort()
    .map((name) => join(dir, name));
}

function defaultLinkOps(): PresentationLinkOps {
  return {
    symlink(target, path, type) {
      symlinkSync(target, path, type);
    },
    hardlink(target, path) {
      linkSync(target, path);
    },
    copyFile(target, path) {
      copyFileSync(target, path);
      try {
        chmodSync(path, 0o600);
      } catch {
        // Best effort: mode is advisory on some filesystems.
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Naming / paths
// ---------------------------------------------------------------------------

/** Employee directory name: explicit `name`, else the profile directory basename. */
export function presentationEmployeeName(employee: PresentationEmployee): string {
  const explicit = employee.name?.trim();
  if (explicit) return explicit;
  return basename(resolve(employee.employeeDir));
}

/** Company directory: explicit, else `<employeeDir>/../..` (employees/<name>). */
export function presentationCompanyDir(employee: PresentationEmployee): string {
  if (employee.companyDir?.trim()) return resolve(employee.companyDir);
  return dirname(dirname(resolve(employee.employeeDir)));
}

/** `<companyDir>/runtime/chat/<employee>/` (companyDir is the `.rteam` directory), the stable per-employee root. */
export function presentationRootFor(employee: PresentationEmployee): string {
  return join(
    presentationCompanyDir(employee),
    PRESENTATION_RUNTIME_DIR,
    PRESENTATION_CHAT_DIR,
    presentationEmployeeName(employee),
  );
}

/**
 * Stable overlay directory for an operator source:
 * `<company>/.rteam/runtime/chat/<employee>/v1-<sha256(realpath(source))[:8]>/`.
 */
export function overlayPathFor(employee: PresentationEmployee, sourceAgentDir: string): string {
  const hash = createHash("sha256").update(realResolve(sourceAgentDir)).digest("hex").slice(0, 8);
  return join(presentationRootFor(employee), `${PRESENTATION_OVERLAY_DIR_NAME}-${hash}`);
}

// ---------------------------------------------------------------------------
// Source resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the operator's global agent directory.
 *
 * Precedence: `options.globalAgentDir` (the `--global-agent-dir` flag) >
 * `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`. `PI_CODING_AGENT_DIR` is deliberately
 * ignored: when rteam runs inside pi it points at the employee profile, not the
 * operator's global profile.
 */
export function resolvePresentationSource(
  employee: PresentationEmployee,
  options: ResolvePresentationSourceOptions = {},
): PresentationSource {
  const env = options.env ?? process.env;
  const warnings: Diagnostic[] = [];

  const flag = options.globalAgentDir?.trim();
  const envDir = env.RTEAM_GLOBAL_AGENT_DIR?.trim();
  const explicitSource = Boolean((flag && flag.length > 0) || (envDir && envDir.length > 0));
  const candidate = flag && flag.length > 0
    ? flag
    : envDir && envDir.length > 0
      ? envDir
      : join(homedir(), ".pi", "agent");
  const sourceAgentDir = resolve(candidate);

  const employeeDir = resolve(employee.employeeDir);
  const employeesDir = join(presentationCompanyDir(employee), "employees");
  if (
    // Any rteam employee profile (this one or another one) is never an operator source.
    relativeInside(employeesDir, sourceAgentDir) !== undefined ||
    relativeInside(employeeDir, sourceAgentDir) !== undefined ||
    relativeInside(sourceAgentDir, employeeDir) !== undefined
  ) {
    warnings.push(
      warning(
        "presentation-source-employee",
        `Ignoring presentation source ${sourceAgentDir}: it is or contains an rteam employee profile (${employeesDir}); chat keeps the employee profile`,
      ),
    );
    return { mode: "off", warnings };
  }

  if (!existsSync(sourceAgentDir)) {
    // A missing default is normal (fresh install); an explicitly requested source
    // is a user mistake worth surfacing as a warning.
    warnings.push(
      (explicitSource ? warning : info)(
        "presentation-source-missing",
        `Global agent directory ${sourceAgentDir} does not exist; chat keeps the employee profile`,
      ),
    );
    return { mode: "off", warnings };
  }
  let stats;
  try {
    stats = statSync(sourceAgentDir);
  } catch (error) {
    warnings.push(
      warning("presentation-source-unreadable", `Cannot read ${sourceAgentDir}: ${messageOf(error)}`),
    );
    return { mode: "off", warnings };
  }
  if (!stats.isDirectory()) {
    warnings.push(
      warning("presentation-source-not-directory", `${sourceAgentDir} is not a directory`),
    );
    return { mode: "off", warnings };
  }

  return { mode: "global", agentDir: sourceAgentDir, warnings };
}

// ---------------------------------------------------------------------------
// Loading the operator profile (presentation keys only)
// ---------------------------------------------------------------------------

export function loadGlobalPresentation(sourceAgentDir: string): GlobalPresentation {
  const warnings: Diagnostic[] = [];
  const settings: Record<string, unknown> = {};

  const settingsPath = join(sourceAgentDir, "settings.json");
  if (!existsSync(sourceAgentDir)) {
    warnings.push(
      info("presentation-source-missing", `Global agent directory ${sourceAgentDir} does not exist`),
    );
  } else if (!existsSync(settingsPath)) {
    warnings.push(
      info("presentation-settings-missing", `No settings.json in ${sourceAgentDir}; nothing to inherit from it`),
    );
  }

  const rawSettings = readJsonObjectIfExists(
    settingsPath,
    "presentation-settings-invalid",
    warnings,
  );
  if (rawSettings) {
    for (const key of PRESENTATION_SETTING_KEYS) {
      if (hasOwn(rawSettings, key) && rawSettings[key] !== undefined) {
        settings[key] = cloneValue(rawSettings[key]);
      }
    }
  }

  const rawKeybindings = readJsonObjectIfExists(
    join(sourceAgentDir, "keybindings.json"),
    "presentation-keybindings-invalid",
    warnings,
  );

  const themePaths = absolutizeResourceEntries(rawSettings?.themes, sourceAgentDir);
  if (rawSettings && hasOwn(rawSettings, "themes") && !Array.isArray(rawSettings.themes)) {
    warnings.push(
      warning("presentation-themes-invalid", `Ignoring settings.themes in ${sourceAgentDir}: expected an array`),
    );
  }

  const themeFiles = listThemeFiles(join(sourceAgentDir, "themes"));

  const hasPresentation =
    Object.keys(settings).length > 0 ||
    themePaths.length > 0 ||
    themeFiles.length > 0 ||
    (rawKeybindings !== undefined && Object.keys(rawKeybindings).length > 0);

  const result: GlobalPresentation = {
    sourceAgentDir,
    hasPresentation,
    settings,
    themePaths,
    themeFiles,
    warnings,
  };
  if (rawKeybindings !== undefined) result.keybindings = rawKeybindings;
  return result;
}

// ---------------------------------------------------------------------------
// Merging
// ---------------------------------------------------------------------------

/**
 * Merge operator presentation settings with the employee settings.
 *
 * Precedence (low to high): pi defaults < operator presentation keys < employee
 * settings. Employee behavior keys pass through untouched, and operator behavior
 * keys never appear. `themes` is merged as a path list: employee entries first
 * (so an employee theme of the same name wins in pi's de-duplication), then the
 * operator entries made absolute against `globalAgentDir`.
 *
 * Inputs are not mutated.
 */
export function mergePresentationSettings(
  options: MergePresentationSettingsOptions,
): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  for (const key of PRESENTATION_SETTING_KEYS) {
    if (hasOwn(options.global, key) && options.global[key] !== undefined) {
      base[key] = cloneValue(options.global[key]);
    }
  }

  const merged = deepMergeOwn(base, options.employee);

  const employeeHasThemes = hasOwn(options.employee, "themes");
  const employeeThemes = employeeHasThemes ? stringArray(options.employee.themes) : [];
  const globalThemes = absolutizeResourceEntries(options.global.themes, options.globalAgentDir);
  if (employeeHasThemes || globalThemes.length > 0) {
    merged.themes = dedupe([...employeeThemes, ...globalThemes]);
  } else {
    delete merged.themes;
  }

  return merged;
}

/** Deep merge plain objects; arrays and primitives replace. Never mutates inputs. */
function deepMergeOwn(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = cloneValue(base);
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const previous = result[key];
    result[key] = isPlainObject(previous) && isPlainObject(value)
      ? deepMergeOwn(previous, value)
      : cloneValue(value);
  }
  return result;
}

/**
 * Shallow-merge keybindings: employee actions win over operator actions. Invalid or
 * non-object inputs are ignored (the loader already reports parse warnings).
 */
export function mergeKeybindings(
  global: Record<string, unknown> | undefined,
  employee: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const source of [global, employee]) {
    if (!isPlainObject(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue;
      result[key] = cloneValue(value);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Overlay construction
// ---------------------------------------------------------------------------

export function buildPresentationOverlay(
  employee: PresentationEmployee,
  source: PresentationSource,
  options: BuildPresentationOverlayOptions = {},
): PresentationOverlay {
  const warnings: Diagnostic[] = [...source.warnings];
  const off = (failed = false): PresentationOverlay => ({
    mode: "off",
    agentDir: employee.employeeDir,
    resourceMode: PRESENTATION_RESOURCE_MODE,
    ...(failed ? { failed: true as const } : {}),
    warnings,
  });

  if (source.mode === "off") return off();

  const global = loadGlobalPresentation(source.agentDir);
  warnings.push(...global.warnings);
  if (!global.hasPresentation) {
    warnings.push(
      info(
        "presentation-empty",
        `No presentation settings found in ${source.agentDir}; chat keeps the employee profile`,
      ),
    );
    return off();
  }

  const linkOps: PresentationLinkOps = { ...defaultLinkOps(), ...options.link };
  const platform = options.platform ?? process.platform;
  const overlayDir = overlayPathFor(employee, source.agentDir);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const rteamVersion = options.rteamVersion ?? rteamVersionFromPackage();

  try {
    ensurePrivateDir(presentationRootFor(employee));
    ensurePrivateDir(overlayDir);
  } catch (error) {
    warnings.push(
      warning("presentation-overlay-unwritable", `Cannot create presentation overlay ${overlayDir}: ${messageOf(error)}`),
    );
    return off(true);
  }

  // 1. Employee resources: every top-level entry except the generated ones is linked.
  //    `settings.json`, `keybindings.json`, `themes/`, and `meta.json` are generated below.
  const expected = new Set<string>([...GENERATED_ENTRIES, ...PRESERVED_ENTRIES]);
  for (const entry of listEmployeeTopLevel(employee.employeeDir)) {
    // The operator's global trust store is authoritative; an employee-local
    // trust.json must never shadow it.
    if (entry.name === TRUST_FILE_NAME) continue;
    const target = join(employee.employeeDir, entry.name);
    const path = join(overlayDir, entry.name);
    if (entry.kind === "dir") {
      const linked = linkDirectory({ target, path, platform, ops: linkOps });
      if (!linked.ok) {
        warnings.push(
          warning(
            "presentation-overlay-aborted",
            `Cannot link employee directory ${entry.name} into ${overlayDir}: ${linked.error ?? "unknown error"}; chat keeps the employee profile`,
          ),
        );
        return off(true);
      }
      if (linked.warning) warnings.push(linked.warning);
    } else {
      const linked = linkFile({ target, path, ops: linkOps });
      if (!linked.ok) {
        warnings.push(
          warning(
            "presentation-overlay-aborted",
            `Cannot link employee file ${entry.name} into ${overlayDir}: ${linked.error ?? "unknown error"}; chat keeps the employee profile`,
          ),
        );
        return off(true);
      }
      if (linked.warning) warnings.push(linked.warning);
      if (linked.copied && CREDENTIAL_FILES.has(entry.name)) {
        warnings.push(
          warning(
            "presentation-resource-copied",
            `Symlink/hardlink unavailable; copied ${entry.name} into the overlay (plaintext credential risk)`,
          ),
        );
      }
    }
    expected.add(entry.name);
  }

  // 2. Generated files.
  try {
    const globalForMerge = cloneValue(global.settings);
    if (global.themePaths.length > 0) globalForMerge.themes = [...global.themePaths];
    const settings = mergePresentationSettings({
      global: globalForMerge,
      employee: employee.settings,
      globalAgentDir: global.sourceAgentDir,
      employeeDir: employee.employeeDir,
    });
    writeJsonAtomicSync(join(overlayDir, "settings.json"), settings, { mode: 0o600 });

    // Employee keybindings live in `<employeeDir>/keybindings.json`, like pi's own file.
    const employeeKeybindings = readJsonObjectIfExists(
      join(employee.employeeDir, "keybindings.json"),
      "presentation-employee-keybindings-invalid",
      warnings,
    );
    const keybindings = mergeKeybindings(global.keybindings, employeeKeybindings);
    const keybindingsPath = join(overlayDir, "keybindings.json");
    if (Object.keys(keybindings).length > 0) {
      writeJsonAtomicSync(keybindingsPath, keybindings, { mode: 0o600 });
    } else {
      removeStaleEntry(keybindingsPath);
    }

    warnings.push(...syncThemes({ overlayDir, employeeDir: employee.employeeDir, global, ops: linkOps }));
    warnings.push(...syncTrustStore({ overlayDir, globalAgentDir: global.sourceAgentDir, platform }));

    const meta = readMeta(join(overlayDir, "meta.json"));
    const nextMeta: PresentationOverlayMeta = {
      version: PRESENTATION_OVERLAY_VERSION,
      sourceAgentDir: global.sourceAgentDir,
      employeeDir: employee.employeeDir,
      createdAt: meta?.createdAt ?? nowIso,
      updatedAt: nowIso,
      rteamVersion,
      resourceMode: PRESENTATION_RESOURCE_MODE,
    };
    writeJsonAtomicSync(join(overlayDir, "meta.json"), nextMeta, { mode: 0o600 });
  } catch (error) {
    warnings.push(
      warning("presentation-overlay-unwritable", `Cannot write presentation overlay ${overlayDir}: ${messageOf(error)}`),
    );
    return off(true);
  }

  // 3. A preserved `bin` may be a dangling link (the employee deleted its own bin).
  //    Remove it so pi recreates a real directory and its fd/rg cache works again.
  pruneDanglingBin(overlayDir);

  // 4. Drop stale top-level entries: only this build's links plus generated files stay.
  cleanupStaleTopLevel(overlayDir, expected);

  return {
    mode: "overlay",
    agentDir: overlayDir,
    resourceMode: PRESENTATION_RESOURCE_MODE,
    warnings,
  };
}

/** Remove the whole per-employee overlay root (for `fire --purge`). */
export function removePresentationOverlay(
  employee: PresentationEmployee,
): RemovePresentationOverlayResult {
  const path = presentationRootFor(employee);
  if (!existsSync(path)) return { path, removed: false };
  try {
    rmSync(path, { recursive: true, force: true });
    return { path, removed: true };
  } catch {
    return { path, removed: false };
  }
}

// ---------------------------------------------------------------------------
// Filesystem plumbing (internal, exported only for tests via types)
// ---------------------------------------------------------------------------

function ensurePrivateDir(path: string): void {
  ensureDir(path);
  try {
    chmodSync(path, 0o700);
  } catch {
    // Best effort on platforms without POSIX modes.
  }
}

function removeStaleEntry(path: string): void {
  if (!entryExists(path)) return;
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Leaving a stale entry is better than failing the rebuild.
  }
}

interface LinkOutcome {
  ok: boolean;
  copied?: boolean;
  warning?: Diagnostic;
  error?: string;
}

function linkDirectory(input: {
  target: string;
  path: string;
  platform: NodeJS.Platform;
  ops: PresentationLinkOps;
}): LinkOutcome {
  removeStaleEntry(input.path);
  const type = input.platform === "win32" ? "junction" : "dir";
  try {
    input.ops.symlink(input.target, input.path, type);
    return { ok: true };
  } catch (error) {
    // Directories are never copied: a copy of `sessions/` would fork session history.
    return { ok: false, error: messageOf(error) };
  }
}

function linkFile(input: {
  target: string;
  path: string;
  ops: PresentationLinkOps;
}): LinkOutcome {
  removeStaleEntry(input.path);
  let symlinkError: string | undefined;
  try {
    input.ops.symlink(input.target, input.path, "file");
    return { ok: true };
  } catch (error) {
    symlinkError = messageOf(error);
  }
  // Follow an intermediate symlink (employee auth.json/models.json are links to the
  // operator files): hardlinking the link itself would keep the overlay entry a symlink.
  const resolvedTarget = realResolve(input.target);
  removeStaleEntry(input.path);
  try {
    input.ops.hardlink(resolvedTarget, input.path);
    return { ok: true };
  } catch {
    // fall through to copy
  }
  removeStaleEntry(input.path);
  try {
    input.ops.copyFile(resolvedTarget, input.path);
    return {
      ok: true,
      copied: true,
      warning: warning(
        "presentation-resource-copied",
        `Symlink unavailable (${symlinkError ?? "unknown error"}); copied ${basename(input.path)} into the overlay`,
      ),
    };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

/**
 * Make `<overlay>/trust.json` a symlink to the operator's global trust store.
 *
 * pi's `/trust` calls `ProjectTrustStore(agentDir).setMany()`, which writes the
 * overlay's `trust.json` with a plain `writeFileSync` — that follows a symlink and
 * leaves the link in place (verified against pi 1.7.0). So the operator's decision
 * lands in `<globalAgentDir>/trust.json` once and every employee inherits it.
 *
 * A leftover regular `trust.json` in the overlay (older rteam, or an employee file)
 * is not authoritative and is replaced. If symlinking is unavailable, the global
 * file is copied so this run still inherits the decision, and a warning records that
 * `/trust` will not persist.
 */
function syncTrustStore(input: {
  overlayDir: string;
  globalAgentDir: string;
  platform: NodeJS.Platform;
}): Diagnostic[] {
  const warnings: Diagnostic[] = [];
  const linkPath = join(input.overlayDir, TRUST_FILE_NAME);
  const globalPath = globalTrustPath(input.globalAgentDir);

  if (resolve(globalPath) === resolve(linkPath)) return warnings;

  let alreadyLinked = false;
  if (entryExists(linkPath)) {
    try {
      alreadyLinked = lstatSync(linkPath).isSymbolicLink() &&
        resolve(readlinkSync(linkPath)) === resolve(globalPath);
    } catch {
      alreadyLinked = false;
    }
  }
  if (alreadyLinked) return warnings;

  // A legacy overlay-local / employee copy may hold decisions; the global store wins.
  if (entryExists(linkPath)) {
    let legacyDecisions = 0;
    try {
      if (lstatSync(linkPath).isSymbolicLink()) {
        legacyDecisions = 0;
      } else {
        const parsed = JSON.parse(readFileSync(linkPath, "utf8")) as unknown;
        if (isPlainObject(parsed)) legacyDecisions = Object.keys(parsed).length;
      }
    } catch {
      legacyDecisions = 0;
    }
    if (legacyDecisions > 0) {
      warnings.push(
        warning(
          "presentation-trust-ignored",
          `Ignoring ${linkPath}: project trust is decided by the operator's global ${globalPath}`,
        ),
      );
    }
    removeStaleEntry(linkPath);
  }

  try {
    // A file symlink (pi writes through it with writeFileSync; no rename).
    symlinkSync(globalPath, linkPath, "file");
    return warnings;
  } catch (error) {
    // Symlinks need extra privileges on Windows; a copy still inherits the decision.
    let inherited = false;
    if (existsSync(globalPath)) {
      try {
        copyFileSync(globalPath, linkPath);
        inherited = true;
      } catch {
        inherited = false;
      }
    }
    warnings.push(
      warning(
        "presentation-trust-unlinked",
        `Cannot symlink ${globalPath} to ${linkPath} (${messageOf(error)}); ${
          inherited
            ? "the current trust decisions were copied, but /trust will not persist globally"
            : "project trust decisions will not be inherited or persisted"
        }`,
      ),
    );
    return warnings;
  }
}

function syncThemes(input: {
  overlayDir: string;
  employeeDir: string;
  global: GlobalPresentation;
  ops: PresentationLinkOps;
}): Diagnostic[] {
  const warnings: Diagnostic[] = [];
  const themeDir = join(input.overlayDir, "themes");

  // The overlay theme directory must be a real directory: writing a generated theme
  // through a symlinked directory would write into the employee profile.
  if (entryExists(themeDir)) {
    let isDirectory = false;
    try {
      isDirectory = lstatSync(themeDir).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) removeStaleEntry(themeDir);
  }
  ensurePrivateDir(themeDir);

  const expected = new Map<string, string>();
  for (const file of input.global.themeFiles) expected.set(basename(file), file);
  // Employee themes override global themes with the same file name.
  for (const file of listThemeFiles(join(input.employeeDir, "themes"))) {
    expected.set(basename(file), file);
  }

  for (const [name, target] of expected) {
    const path = join(themeDir, name);
    let current: string | undefined;
    try {
      current = lstatSync(path).isSymbolicLink() ? readlinkTarget(path) : undefined;
    } catch {
      current = undefined;
    }
    if (current !== undefined && realResolve(current) === realResolve(target)) continue;
    removeStaleEntry(path);
    try {
      input.ops.symlink(target, path, "file");
    } catch (symlinkError) {
      try {
        input.ops.copyFile(target, path);
        warnings.push(
          warning(
            "presentation-theme-copied",
            `Symlink unavailable (${messageOf(symlinkError)}); copied theme ${name} into the overlay`,
          ),
        );
      } catch (error) {
        warnings.push(
          warning("presentation-theme-skipped", `Cannot add theme ${name} to the overlay: ${messageOf(error)}`),
        );
      }
    }
  }

  for (const name of readDirNames(themeDir)) {
    if (name.startsWith(".")) continue;
    if (expected.has(name)) continue;
    removeStaleEntry(join(themeDir, name));
  }

  return warnings;
}

function readlinkTarget(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

function readDirNames(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Drop `<overlay>/bin` when it is a symlink to a deleted employee directory.
 * A dangling link would make pi's fd/ripgrep installer fail (`EEXIST`/`ENOENT`).
 */
function pruneDanglingBin(overlayDir: string): void {
  const path = join(overlayDir, "bin");
  let isLink = false;
  try {
    isLink = lstatSync(path).isSymbolicLink();
  } catch {
    return;
  }
  if (!isLink) return;
  try {
    if (statSync(path).isDirectory()) return;
  } catch {
    // Dangling: the target is gone.
  }
  removeStaleEntry(path);
}

function cleanupStaleTopLevel(overlayDir: string, expected: ReadonlySet<string>): void {
  for (const name of readDirNames(overlayDir)) {
    if (name.startsWith(".")) continue;
    if (expected.has(name)) continue;
    removeStaleEntry(join(overlayDir, name));
  }
}

function readMeta(path: string): PresentationOverlayMeta | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!isPlainObject(parsed)) return undefined;
    if (typeof parsed.createdAt !== "string") return undefined;
    return parsed as unknown as PresentationOverlayMeta;
  } catch {
    return undefined;
  }
}

function rteamVersionFromPackage(): string {
  try {
    const url = new URL("../package.json", import.meta.url);
    const path = fileURLToPath(url);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/** Ensure the runtime overlay root exists (used by chat before building). */
export function ensurePresentationRoot(employee: PresentationEmployee): string {
  const root = presentationRootFor(employee);
  ensurePrivateDir(root);
  return root;
}
