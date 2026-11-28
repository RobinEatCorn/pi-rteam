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
import type { Diagnostic } from "./types.js";
/**
 * Display/interaction settings inherited from the operator's global profile.
 *
 * Deliberately excludes every behavior key: model/thinking/thinkingBudgets,
 * tools/codemode, compaction/branchSummary/retry/transport/http*, shell/npm/selfUpdate,
 * sessionDir/defaultProjectTrust, packages/extensions/skills/prompts, telemetry,
 * `$schema`, and the deprecation shims. `themes` is handled separately (path merge).
 */
export declare const PRESENTATION_SETTING_KEYS: readonly ["theme", "tuiMode", "fullscreenExitOutput", "fullscreenScrollbar", "fullscreenCopyOnSelect", "fullscreenWheelScrollLines", "quietStartup", "collapseChangelog", "editorPaddingX", "outputPad", "autocompleteMaxVisible", "showHardwareCursor", "externalEditor", "doubleEscapeAction", "treeFilterMode", "steeringMode", "followUpMode", "hideThinkingBlock", "enableSkillCommands", "sessionShareDestination", "terminal", "images", "markdown", "warnings", "notices"];
export type PresentationSettingKey = (typeof PRESENTATION_SETTING_KEYS)[number];
/** How employee resources are exposed in the overlay. TG1 fixed this to symlinks. */
export declare const PRESENTATION_RESOURCE_MODE: "symlink";
export type PresentationResourceMode = typeof PRESENTATION_RESOURCE_MODE;
export declare const PRESENTATION_OVERLAY_VERSION: 1;
export declare const PRESENTATION_OVERLAY_DIR_NAME: string;
/** Directory name segment for the per-company overlay root. */
export declare const PRESENTATION_RUNTIME_DIR = "runtime";
export declare const PRESENTATION_CHAT_DIR = "chat";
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
export type PresentationSource = {
    mode: "global";
    agentDir: string;
    warnings: Diagnostic[];
} | {
    mode: "off";
    warnings: Diagnostic[];
};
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
/**
 * Make a resource entry absolute against `baseDir`, keeping any `+`/`-`/`!` prefix
 * and leaving non-local sources (`npm:`, `git:`, `builtin:` ...) untouched.
 */
export declare function absolutizeResourceEntry(entry: string, baseDir: string): string;
/** Absolute-ize every local entry, preserving order and prefixes. */
export declare function absolutizeResourceEntries(entries: unknown, baseDir: string): string[];
/** Employee directory name: explicit `name`, else the profile directory basename. */
export declare function presentationEmployeeName(employee: PresentationEmployee): string;
/** Company directory: explicit, else `<employeeDir>/../..` (employees/<name>). */
export declare function presentationCompanyDir(employee: PresentationEmployee): string;
/** `<companyDir>/runtime/chat/<employee>/` (companyDir is the `.rteam` directory), the stable per-employee root. */
export declare function presentationRootFor(employee: PresentationEmployee): string;
/**
 * Stable overlay directory for an operator source:
 * `<company>/.rteam/runtime/chat/<employee>/v1-<sha256(realpath(source))[:8]>/`.
 */
export declare function overlayPathFor(employee: PresentationEmployee, sourceAgentDir: string): string;
/**
 * Resolve the operator's global agent directory.
 *
 * Precedence: `options.globalAgentDir` (the `--global-agent-dir` flag) >
 * `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`. `PI_CODING_AGENT_DIR` is deliberately
 * ignored: when rteam runs inside pi it points at the employee profile, not the
 * operator's global profile.
 */
export declare function resolvePresentationSource(employee: PresentationEmployee, options?: ResolvePresentationSourceOptions): PresentationSource;
export declare function loadGlobalPresentation(sourceAgentDir: string): GlobalPresentation;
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
export declare function mergePresentationSettings(options: MergePresentationSettingsOptions): Record<string, unknown>;
/**
 * Shallow-merge keybindings: employee actions win over operator actions. Invalid or
 * non-object inputs are ignored (the loader already reports parse warnings).
 */
export declare function mergeKeybindings(global: Record<string, unknown> | undefined, employee: Record<string, unknown> | undefined): Record<string, unknown>;
export declare function buildPresentationOverlay(employee: PresentationEmployee, source: PresentationSource, options?: BuildPresentationOverlayOptions): PresentationOverlay;
/** Remove the whole per-employee overlay root (for `fire --purge`). */
export declare function removePresentationOverlay(employee: PresentationEmployee): RemovePresentationOverlayResult;
/** Ensure the runtime overlay root exists (used by chat before building). */
export declare function ensurePresentationRoot(employee: PresentationEmployee): string;
//# sourceMappingURL=chat-presentation.d.ts.map