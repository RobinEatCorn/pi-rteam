import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  PRESENTATION_RESOURCE_MODE,
  PRESENTATION_SETTING_KEYS,
  absolutizeResourceEntries,
  absolutizeResourceEntry,
  buildPresentationOverlay,
  loadGlobalPresentation,
  mergeKeybindings,
  mergePresentationSettings,
  overlayPathFor,
  presentationRootFor,
  removePresentationOverlay,
  resolvePresentationSource,
  type PresentationEmployee,
  type PresentationLinkOps,
} from "../src/chat-presentation.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const GLOBAL_THEME = {
  name: "global-theme",
  colors: { accent: "#00ff00", text: "#ffffff" },
};
const EMPLOYEE_THEME = {
  name: "employee-theme",
  colors: { accent: "#ff0000", text: "#ffffff" },
};

function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function isPosix(): boolean {
  return process.platform !== "win32";
}

/** Workspace + recruited employee + operator profile with display settings. */
function setup(options: { globalSettings?: Record<string, unknown>; globalKeybindings?: unknown } = {}) {
  const workspace = makeWorkspace("rteam-presentation-");
  const recruited = recruitTestEmployee(workspace);
  const employee = recruited.employee;
  const sourceDir = join(workspace.root, "operator-agent");
  mkdirSync(sourceDir, { recursive: true });
  writeJson(join(sourceDir, "settings.json"), options.globalSettings ?? {
    tuiMode: "regular",
    theme: "global-theme",
    hideThinkingBlock: true,
    editorPaddingX: 4,
    terminal: { trueColor: true },
    // Behavior keys that must never be inherited:
    defaultProvider: "global-provider",
    defaultModel: "global-model",
    defaultThinkingLevel: "max",
    defaultTools: ["+codemode"],
    compaction: { enabled: true },
    sessionDir: "/tmp/not-inherited",
    packages: [{ source: "npm:leak" }],
    extensions: ["/tmp/leak.ts"],
    skills: ["/tmp/leak-skill"],
    lastChangelogVersion: "9.9.9",
  });
  const keybindings = options.globalKeybindings ?? { "app.exit": "ctrl+e" };
  if (keybindings !== undefined) writeJson(join(sourceDir, "keybindings.json"), keybindings);
  mkdirSync(join(sourceDir, "themes"), { recursive: true });
  writeJson(join(sourceDir, "themes", "global-theme.json"), GLOBAL_THEME);

  // Employee top-level resources that are not in any fixed list: the overlay must
  // link all of them (mcp.json, system prompts, custom files/directories, caches).
  writeFileSync(join(employee.employeeDir, "mcp.json"), '{"servers":{}}\n', "utf8");
  writeFileSync(join(employee.employeeDir, "SYSTEM.md"), "# SYSTEM\n", "utf8");
  writeFileSync(join(employee.employeeDir, "APPEND_SYSTEM.md"), "# APPEND\n", "utf8");
  writeFileSync(join(employee.employeeDir, "CLAUDE.md"), "# CLAUDE\n", "utf8");
  writeFileSync(join(employee.employeeDir, "custom-notes.txt"), "custom notes\n", "utf8");
  mkdirSync(join(employee.employeeDir, "cache"), { recursive: true });
  writeFileSync(join(employee.employeeDir, "cache", "cached.txt"), "cached\n", "utf8");

  return { workspace, employee, sourceDir };
}

function build(
  employee: PresentationEmployee,
  sourceDir: string,
  extra: Partial<Parameters<typeof buildPresentationOverlay>[2]> = {},
) {
  const source = resolvePresentationSource(employee, { globalAgentDir: sourceDir });
  return buildPresentationOverlay(employee, source, extra);
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

test("presentation keys exclude every behavior key", () => {
  const forbidden = [
    "defaultProvider",
    "defaultModel",
    "defaultThinkingLevel",
    "modelThinkingLevels",
    "thinkingBudgets",
    "enabledModels",
    "defaultTools",
    "codemode",
    "compaction",
    "branchSummary",
    "retry",
    "transport",
    "httpProxy",
    "httpIdleTimeoutMs",
    "websocketConnectTimeoutMs",
    "cacheWarming",
    "shellPath",
    "shellCommandPrefix",
    "npmCommand",
    "selfUpdateCommand",
    "sessionDir",
    "defaultProjectTrust",
    "packages",
    "extensions",
    "skills",
    "prompts",
    "themes",
    "lastChangelogVersion",
    "enableAnalytics",
    "trackingId",
    "deviceId",
    "$schema",
  ];
  for (const key of forbidden) {
    assert.ok(
      !(PRESENTATION_SETTING_KEYS as readonly string[]).includes(key),
      `${key} must not be a presentation key`,
    );
  }
  for (const key of ["tuiMode", "theme", "hideThinkingBlock", "terminal", "externalEditor"]) {
    assert.ok((PRESENTATION_SETTING_KEYS as readonly string[]).includes(key), `${key} must be inherited`);
  }
  assert.equal(PRESENTATION_RESOURCE_MODE, "symlink");
});

// ---------------------------------------------------------------------------
// Settings merge
// ---------------------------------------------------------------------------

test("mergePresentationSettings inherits display keys, keeps employee behavior keys", () => {
  const global = {
    themes: ["themes/global-theme.json"],
    tuiMode: "fullscreen",
    theme: "global-theme",
    hideThinkingBlock: true,
    editorPaddingX: 4,
    terminal: { trueColor: true, scrollback: 1000 },
    doubleEscapeAction: "tree",
    defaultProvider: "global-provider",
    defaultModel: "global-model",
    defaultThinkingLevel: "max",
    defaultTools: ["+codemode"],
    compaction: { enabled: true },
    sessionDir: "/tmp/not-inherited",
    packages: ["npm:leak"],
    extensions: ["/tmp/leak.ts"],
  };
  const employee = {
    defaultTools: ["read", "bash"],
    compaction: { enabled: false },
    defaultModel: "employee-model",
    tuiMode: "regular",
    terminal: { scrollback: 5 },
    themes: ["themes/employee-theme.json"],
  };
  const globalSnapshot = JSON.stringify(global);
  const employeeSnapshot = JSON.stringify(employee);

  const merged = mergePresentationSettings({
    global,
    employee,
    globalAgentDir: "/operator/.pi/agent",
    employeeDir: "/company/.rteam/employees/alice",
  });

  // Inherited display keys.
  assert.equal(merged.theme, "global-theme");
  assert.equal(merged.hideThinkingBlock, true);
  assert.equal(merged.editorPaddingX, 4);
  assert.equal(merged.doubleEscapeAction, "tree");
  // Employee wins for a display key it sets explicitly.
  assert.equal(merged.tuiMode, "regular");
  // Nested objects deep-merge; arrays replace.
  assert.deepEqual(merged.terminal, { trueColor: true, scrollback: 5 });
  // Behavior keys stay the employee's.
  assert.deepEqual(merged.defaultTools, ["read", "bash"]);
  assert.deepEqual(merged.compaction, { enabled: false });
  assert.equal(merged.defaultModel, "employee-model");
  // Operator behavior keys never leak.
  assert.equal(merged.defaultProvider, undefined);
  assert.equal(merged.defaultThinkingLevel, undefined);
  assert.equal(merged.sessionDir, undefined);
  assert.equal(merged.packages, undefined);
  assert.equal(merged.extensions, undefined);

  // themes: employee entries first (kept relative), then absolute operator entries.
  assert.deepEqual(merged.themes, [
    "themes/employee-theme.json",
    "/operator/.pi/agent/themes/global-theme.json",
  ]);

  // Inputs untouched.
  assert.equal(JSON.stringify(global), globalSnapshot);
  assert.equal(JSON.stringify(employee), employeeSnapshot);
});

test("mergePresentationSettings merges themes with prefixes and de-duplicates", () => {
  const merged = mergePresentationSettings({
    global: { themes: ["themes/a.json", "!themes/b.json", "-/abs/c.json", "npm:pkg", "themes/a.json"] },
    employee: { themes: ["/abs/employee.json", "themes/a.json"] },
    globalAgentDir: "/g",
    employeeDir: "/e",
  });
  assert.deepEqual(merged.themes, [
    "/abs/employee.json",
    "themes/a.json",
    "/g/themes/a.json",
    "!/g/themes/b.json",
    "-/abs/c.json",
    "npm:pkg",
  ]);
});

test("mergePresentationSettings drops themes when neither side has them", () => {
  const merged = mergePresentationSettings({
    global: { tuiMode: "regular" },
    employee: { defaultTools: ["read"] },
    globalAgentDir: "/g",
    employeeDir: "/e",
  });
  assert.equal("themes" in merged, false);
  assert.equal(merged.tuiMode, "regular");
});

test("absolutizeResourceEntry handles relative, absolute, ~, prefixes and remote sources", () => {
  assert.equal(absolutizeResourceEntry("themes/a.json", "/g"), "/g/themes/a.json");
  assert.equal(absolutizeResourceEntry("/abs/a.json", "/g"), "/abs/a.json");
  assert.equal(absolutizeResourceEntry("~/a.json", "/g"), join(homedir(), "a.json"));
  assert.equal(absolutizeResourceEntry("!themes/a.json", "/g"), "!/g/themes/a.json");
  assert.equal(absolutizeResourceEntry("+themes/a.json", "/g"), "+/g/themes/a.json");
  assert.equal(absolutizeResourceEntry("-/abs/a.json", "/g"), "-/abs/a.json");
  assert.equal(absolutizeResourceEntry("npm:pi-web", "/g"), "npm:pi-web");
  assert.equal(absolutizeResourceEntry("builtin:mcp", "/g"), "builtin:mcp");
  assert.equal(absolutizeResourceEntry("git:github.com/x/y", "/g"), "git:github.com/x/y");
  assert.deepEqual(absolutizeResourceEntries(["a.json", 3, "npm:x"], "/g"), ["/g/a.json", "npm:x"]);
  assert.deepEqual(absolutizeResourceEntries("not-an-array", "/g"), []);
});

// ---------------------------------------------------------------------------
// Keybindings
// ---------------------------------------------------------------------------

test("mergeKeybindings is a shallow merge where employee actions win", () => {
  const merged = mergeKeybindings(
    { "app.exit": "ctrl+e", "app.clear": "ctrl+u" },
    { "app.exit": "ctrl+q" },
  );
  assert.deepEqual(merged, { "app.exit": "ctrl+q", "app.clear": "ctrl+u" });

  assert.deepEqual(mergeKeybindings(undefined, { a: "b" }), { a: "b" });
  assert.deepEqual(mergeKeybindings({ a: "b" }, undefined), { a: "b" });
  assert.deepEqual(mergeKeybindings({ a: "b" }, [1, 2] as unknown as Record<string, unknown>), { a: "b" });
  assert.deepEqual(mergeKeybindings("nope" as unknown as Record<string, unknown>, undefined), {});
});

// ---------------------------------------------------------------------------
// Source resolution
// ---------------------------------------------------------------------------

test("resolvePresentationSource: flag > env > default, ignores PI_CODING_AGENT_DIR", () => {
  const { workspace, employee } = setup();
  try {
    const envDir = join(workspace.root, "env-agent");
    mkdirSync(envDir, { recursive: true });
    const flagDir = join(workspace.root, "flag-agent");
    mkdirSync(flagDir, { recursive: true });

    const fromFlag = resolvePresentationSource(employee, {
      globalAgentDir: flagDir,
      env: { RTEAM_GLOBAL_AGENT_DIR: envDir, PI_CODING_AGENT_DIR: join(workspace.root, "nested") },
    });
    assert.equal(fromFlag.mode, "global");
    assert.equal(fromFlag.mode === "global" ? fromFlag.agentDir : undefined, resolve(flagDir));

    const fromEnv = resolvePresentationSource(employee, {
      env: { RTEAM_GLOBAL_AGENT_DIR: envDir, PI_CODING_AGENT_DIR: join(workspace.root, "nested") },
    });
    assert.equal(fromEnv.mode, "global");
    assert.equal(fromEnv.mode === "global" ? fromEnv.agentDir : undefined, resolve(envDir));

    // PI_CODING_AGENT_DIR alone must fall back to ~/.pi/agent (or report it missing).
    const piOnly = resolvePresentationSource(employee, {
      env: { PI_CODING_AGENT_DIR: join(workspace.root, "nested") },
    });
    const defaultDir = resolve(join(homedir(), ".pi", "agent"));
    if (piOnly.mode === "global") {
      assert.equal(piOnly.agentDir, defaultDir);
    } else {
      assert.notEqual(
        piOnly.warnings.find((entry) => entry.code === "presentation-source-employee"),
        undefined,
      );
      assert.equal(existsSync(defaultDir), false);
    }
    assert.ok(!JSON.stringify(piOnly).includes(join(workspace.root, "nested")));
  } finally {
    workspace.cleanup();
  }
});

test("resolvePresentationSource rejects the employee profile and missing/non-directory sources", () => {
  const { workspace, employee } = setup();
  try {
    const same = resolvePresentationSource(employee, { globalAgentDir: employee.employeeDir });
    assert.equal(same.mode, "off");
    assert.ok(same.warnings.some((entry) => entry.code === "presentation-source-employee"));

    const nested = resolvePresentationSource(employee, {
      globalAgentDir: join(employee.employeeDir, "skills"),
    });
    assert.equal(nested.mode, "off");

    const missing = resolvePresentationSource(employee, {
      globalAgentDir: join(workspace.root, "does-not-exist"),
    });
    assert.equal(missing.mode, "off");
    assert.equal(
      missing.warnings.find((entry) => entry.code === "presentation-source-missing")?.severity,
      "warning",
    );

    const filePath = join(workspace.root, "not-a-dir");
    writeFileSync(filePath, "x", "utf8");
    const notDir = resolvePresentationSource(employee, { globalAgentDir: filePath });
    assert.equal(notDir.mode, "off");
    assert.ok(notDir.warnings.some((entry) => entry.code === "presentation-source-not-directory"));

    // Another rteam employee profile is never an operator source.
    const otherEmployee = join(workspace.root, ".rteam", "employees", "other");
    mkdirSync(otherEmployee, { recursive: true });
    writeJson(join(otherEmployee, "settings.json"), { tuiMode: "regular" });
    const other = resolvePresentationSource(employee, { globalAgentDir: otherEmployee });
    assert.equal(other.mode, "off");
    assert.ok(other.warnings.some((entry) => entry.code === "presentation-source-employee"));

    const employeesRoot = join(workspace.root, ".rteam", "employees");
    const employeesAsSource = resolvePresentationSource(employee, { globalAgentDir: employeesRoot });
    assert.equal(employeesAsSource.mode, "off");
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Loading the operator profile
// ---------------------------------------------------------------------------

test("loadGlobalPresentation returns no presentation for an empty profile", () => {
  const { workspace } = setup();
  try {
    const empty = join(workspace.root, "empty-agent");
    mkdirSync(empty, { recursive: true });
    const loaded = loadGlobalPresentation(empty);
    assert.equal(loaded.hasPresentation, false);
    assert.deepEqual(loaded.settings, {});
    assert.deepEqual(loaded.themeFiles, []);
    assert.ok(loaded.warnings.some((entry) => entry.code === "presentation-settings-missing"));

    const missing = loadGlobalPresentation(join(workspace.root, "nope"));
    assert.equal(missing.hasPresentation, false);
    assert.ok(missing.warnings.some((entry) => entry.code === "presentation-source-missing"));
  } finally {
    workspace.cleanup();
  }
});

test("loadGlobalPresentation keeps only presentation keys and reports invalid files", () => {
  const { workspace, employee, sourceDir } = setup({
    globalKeybindings: "{ not json",
  });
  try {
    const loaded = loadGlobalPresentation(sourceDir);
    assert.equal(loaded.hasPresentation, true);
    assert.equal(loaded.settings.tuiMode, "regular");
    assert.equal(loaded.settings.defaultModel, undefined);
    assert.equal(loaded.settings.packages, undefined);
    assert.equal(loaded.keybindings, undefined);
    assert.ok(loaded.warnings.some((entry) => entry.code === "presentation-keybindings-invalid"));
    assert.deepEqual(loaded.themeFiles, [join(sourceDir, "themes", "global-theme.json")]);

    const corruptDir = join(workspace.root, "corrupt-agent");
    mkdirSync(corruptDir, { recursive: true });
    writeFileSync(join(corruptDir, "settings.json"), "{ nope", "utf8");
    const corrupt = loadGlobalPresentation(corruptDir);
    assert.ok(corrupt.warnings.some((entry) => entry.code === "presentation-settings-invalid"));
    assert.equal(corrupt.hasPresentation, false);
    assert.ok(employee.employeeDir.length > 0);
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Overlay construction
// ---------------------------------------------------------------------------

test("buildPresentationOverlay links employee resources and generates display files", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    // Employee theme + keybinding override, and an operator settings.themes entry.
    mkdirSync(join(employee.employeeDir, "themes"), { recursive: true });
    writeJson(join(employee.employeeDir, "themes", "employee-theme.json"), EMPLOYEE_THEME);
    writeJson(join(employee.employeeDir, "keybindings.json"), {
      "app.exit": "ctrl+q",
      "app.clear": "ctrl+u",
    });
    writeJson(join(sourceDir, "settings.json"), {
      tuiMode: "regular",
      theme: "global-theme",
      hideThinkingBlock: true,
      editorPaddingX: 4,
      terminal: { trueColor: true },
      themes: ["themes/global-theme.json"],
    });

    const result = build(employee, sourceDir);
    assert.equal(result.mode, "overlay");
    assert.equal(result.resourceMode, "symlink");
    assert.equal(result.agentDir, overlayPathFor(employee, sourceDir));
    assert.deepEqual(result.warnings.filter((entry) => entry.severity === "warning"), []);

    const overlay = result.agentDir;
    assert.equal(existsSync(overlay), true);
    assert.equal(lstatSync(overlay).isDirectory(), true);

    // Employee resources are links, not copies.
    for (const name of ["AGENTS.md", "employee.json", "auth.json", "models.json", "sessions", "extensions", "skills"]) {
      const entry = lstatSync(join(overlay, name));
      assert.equal(entry.isSymbolicLink(), true, `${name} must be a symlink`);
    }
    assert.equal(statSync(join(overlay, "sessions")).ino, statSync(join(employee.employeeDir, "sessions")).ino);

    // Generated settings.
    const settings = json(join(overlay, "settings.json"));
    assert.equal(settings.tuiMode, "regular");
    assert.equal(settings.theme, "global-theme");
    assert.equal(settings.hideThinkingBlock, true);
    assert.equal(settings.editorPaddingX, 4);
    assert.equal(settings.defaultProvider, undefined);
    assert.equal(settings.defaultThinkingLevel, undefined);
    assert.equal(settings.sessionDir, undefined);
    assert.equal(settings.lastChangelogVersion, undefined);
    // The employee's own tool settings stay authoritative; the operator's
    // "+codemode" defaultTools entry must never be inherited.
    assert.deepEqual(settings.defaultTools, employee.settings.defaultTools);
    assert.deepEqual(settings.defaultTools, ["read", "bash", "edit", "write", "codemode"]);

    // Generated settings keep the operator's explicit theme paths (absolute).
    assert.deepEqual(settings.themes, [join(resolve(sourceDir), "themes", "global-theme.json")]);

    // Generated keybindings: operator + employee, employee action wins.
    assert.deepEqual(json(join(overlay, "keybindings.json")), {
      "app.exit": "ctrl+q",
      "app.clear": "ctrl+u",
    });
    const meta = json(join(overlay, "meta.json"));
    assert.equal(meta.sourceAgentDir, resolve(sourceDir));
    assert.equal(meta.employeeDir, resolve(employee.employeeDir));
    assert.equal(meta.resourceMode, "symlink");
    assert.equal(typeof meta.createdAt, "string");
    assert.equal(meta.createdAt, meta.updatedAt);
    assert.equal(typeof meta.rteamVersion, "string");

    // themes: real directory, global file linked in.
    assert.equal(lstatSync(join(overlay, "themes")).isDirectory(), true);
    assert.equal(lstatSync(join(overlay, "themes")).isSymbolicLink(), false);
    assert.equal(
      readlinkSync(join(overlay, "themes", "global-theme.json")),
      join(resolve(sourceDir), "themes", "global-theme.json"),
    );
    assert.equal(
      readlinkSync(join(overlay, "themes", "employee-theme.json")),
      join(resolve(employee.employeeDir), "themes", "employee-theme.json"),
    );

    if (isPosix()) {
      assert.equal(statSync(overlay).mode & 0o777, 0o700);
      assert.equal(statSync(join(overlay, "settings.json")).mode & 0o777, 0o600);
      assert.equal(statSync(join(overlay, "keybindings.json")).mode & 0o777, 0o600);
      assert.equal(statSync(join(overlay, "meta.json")).mode & 0o777, 0o600);
      assert.equal(statSync(join(overlay, "themes")).mode & 0o777, 0o700);
    }
  } finally {
    workspace.cleanup();
  }
});

test("buildPresentationOverlay never writes the employee profile or the operator profile", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    mkdirSync(join(employee.employeeDir, "themes"), { recursive: true });
    writeJson(join(employee.employeeDir, "themes", "employee-theme.json"), EMPLOYEE_THEME);
    const employeeThemesDir = join(employee.employeeDir, "themes");
    const before = {
      employeeSettings: sha(join(employee.employeeDir, "settings.json")),
      employeeJson: sha(join(employee.employeeDir, "employee.json")),
      agents: sha(join(employee.employeeDir, "AGENTS.md")),
      globalSettings: sha(join(sourceDir, "settings.json")),
      globalKeybindings: sha(join(sourceDir, "keybindings.json")),
      employeeTheme: sha(join(employeeThemesDir, "employee-theme.json")),
      employeeThemesListing: readdirSync(employeeThemesDir).sort().join(","),
    };

    const first = build(employee, sourceDir);
    assert.equal(first.mode, "overlay");
    build(employee, sourceDir);

    assert.equal(sha(join(employee.employeeDir, "settings.json")), before.employeeSettings);
    assert.equal(sha(join(employee.employeeDir, "employee.json")), before.employeeJson);
    assert.equal(sha(join(employee.employeeDir, "AGENTS.md")), before.agents);
    assert.equal(sha(join(sourceDir, "settings.json")), before.globalSettings);
    assert.equal(sha(join(sourceDir, "keybindings.json")), before.globalKeybindings);
    assert.equal(sha(join(employeeThemesDir, "employee-theme.json")), before.employeeTheme);
    assert.equal(readdirSync(employeeThemesDir).sort().join(","), before.employeeThemesListing);
  } finally {
    workspace.cleanup();
  }
});

test("rebuild is idempotent, preserves createdAt and cleans stale entries", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const first = build(employee, sourceDir, { now: new Date("2026-02-01T00:00:00.000Z") });
    assert.equal(first.mode, "overlay");
    const overlay = first.agentDir;
    const metaPath = join(overlay, "meta.json");
    const createdAt = json(metaPath).createdAt;

    // Stale top-level link and stale theme file from an older build.
    symlinkSync(join(employee.employeeDir, "AGENTS.md"), join(overlay, "stale-link.md"), "file");
    writeFileSync(join(overlay, "themes", "stale-theme.json"), "{}\n", "utf8");

    writeJson(join(sourceDir, "settings.json"), {
      tuiMode: "fullscreen",
      theme: "global-theme",
      hideThinkingBlock: false,
    });

    const second = build(employee, sourceDir, { now: new Date("2026-02-02T00:00:00.000Z") });
    assert.equal(second.mode, "overlay");
    assert.equal(second.agentDir, overlay);
    assert.equal(json(metaPath).createdAt, createdAt);
    assert.equal(json(metaPath).updatedAt, "2026-02-02T00:00:00.000Z");
    assert.equal(existsSync(join(overlay, "stale-link.md")), false);
    assert.equal(existsSync(join(overlay, "themes", "stale-theme.json")), false);
    // Rebuilt settings follow the operator's current values.
    assert.equal(json(join(overlay, "settings.json")).tuiMode, "fullscreen");
    assert.equal(json(join(overlay, "settings.json")).hideThinkingBlock, false);
  } finally {
    workspace.cleanup();
  }
});

test("employee theme with the same file name overrides the operator theme", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    writeJson(join(sourceDir, "themes", "shared.json"), { name: "shared-global", colors: {} });
    mkdirSync(join(employee.employeeDir, "themes"), { recursive: true });
    writeJson(join(employee.employeeDir, "themes", "shared.json"), { name: "shared-employee", colors: {} });

    const result = build(employee, sourceDir);
    assert.equal(result.mode, "overlay");
    assert.equal(
      readlinkSync(join(result.agentDir, "themes", "shared.json")),
      join(resolve(employee.employeeDir), "themes", "shared.json"),
    );
  } finally {
    workspace.cleanup();
  }
});

test("overlay is off (and no directory is created) when the operator has no presentation", () => {
  const { workspace, employee } = setup();
  try {
    const emptyDir = join(workspace.root, "empty-agent");
    mkdirSync(emptyDir, { recursive: true });
    const result = build(employee, emptyDir);
    assert.equal(result.mode, "off");
    assert.equal(result.agentDir, employee.employeeDir);
    assert.equal(existsSync(presentationRootFor(employee)), false);
    assert.ok(result.warnings.some((entry) => entry.code === "presentation-empty"));
    assert.equal(result.failed, undefined);

    const rejected = buildPresentationOverlay(
      employee,
      { mode: "off", warnings: [{ severity: "warning", code: "x", message: "y" }] },
    );
    assert.equal(rejected.mode, "off");
    assert.equal(rejected.agentDir, employee.employeeDir);
  } finally {
    workspace.cleanup();
  }
});

test("buildPresentationOverlay links every employee top-level resource", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const result = build(employee, sourceDir);
    assert.equal(result.mode, "overlay");
    const overlay = result.agentDir;

    const files = [
      "AGENTS.md",
      "employee.json",
      "auth.json",
      "models.json",
      "models-store.json",
      "mcp.json",
      "SYSTEM.md",
      "APPEND_SYSTEM.md",
      "CLAUDE.md",
      "custom-notes.txt",
    ];
    const dirs = ["sessions", "extensions", "skills", "bin", "cache"];
    for (const name of files) {
      const path = join(overlay, name);
      if (!existsSync(join(employee.employeeDir, name))) continue;
      assert.equal(lstatSync(path).isSymbolicLink(), true, `${name} must be a symlink`);
      assert.equal(
        readFileSync(path, "utf8"),
        readFileSync(join(employee.employeeDir, name), "utf8"),
        `${name} content must match the employee profile`,
      );
    }
    for (const name of dirs) {
      const path = join(overlay, name);
      if (!existsSync(join(employee.employeeDir, name))) continue;
      assert.equal(lstatSync(path).isSymbolicLink(), true, `${name} must be a symlink`);
      assert.equal(
        statSync(path).ino,
        statSync(join(employee.employeeDir, name)).ino,
        `${name} must point at the employee directory`,
      );
    }
    assert.equal(readFileSync(join(overlay, "cache", "cached.txt"), "utf8"), "cached\n");

    // Generated entries stay regular files, and `themes` stays a real directory.
    for (const name of ["settings.json", "keybindings.json", "meta.json"]) {
      const entry = lstatSync(join(overlay, name));
      assert.equal(entry.isSymbolicLink(), false, `${name} must be generated, not linked`);
      assert.equal(entry.isFile(), true);
    }
    assert.equal(lstatSync(join(overlay, "themes")).isSymbolicLink(), false);
    assert.equal(lstatSync(join(overlay, "themes")).isDirectory(), true);
    // The employee themes directory is consumed into `themes/`, never linked wholesale.
    mkdirSync(join(employee.employeeDir, "themes"), { recursive: true });
    writeJson(join(employee.employeeDir, "themes", "late-theme.json"), { name: "late", colors: {} });
    const rebuilt = build(employee, sourceDir);
    assert.equal(rebuilt.mode, "overlay");
    assert.equal(lstatSync(join(rebuilt.agentDir, "themes")).isSymbolicLink(), false);
    assert.equal(
      readlinkSync(join(rebuilt.agentDir, "themes", "late-theme.json")),
      join(resolve(employee.employeeDir), "themes", "late-theme.json"),
    );
  } finally {
    workspace.cleanup();
  }
});

test("rebuild drops top-level entries the employee no longer has", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const extra = join(employee.employeeDir, "temporary-resource.txt");
    writeFileSync(extra, "temporary\n", "utf8");
    const first = build(employee, sourceDir);
    assert.equal(first.mode, "overlay");
    assert.equal(existsSync(join(first.agentDir, "temporary-resource.txt")), true);

    rmSync(extra, { force: true });
    const second = build(employee, sourceDir);
    assert.equal(second.mode, "overlay");
    assert.equal(existsSync(join(second.agentDir, "temporary-resource.txt")), false);
    // Generated entries survive the cleanup.
    assert.equal(existsSync(join(second.agentDir, "settings.json")), true);
    assert.equal(existsSync(join(second.agentDir, "themes")), true);

    // An unknown leftover in the overlay root is removed as well.
    writeFileSync(join(second.agentDir, "leftover.txt"), "leftover\n", "utf8");
    const third = build(employee, sourceDir);
    assert.equal(third.mode, "overlay");
    assert.equal(existsSync(join(third.agentDir, "leftover.txt")), false);
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Link fallbacks
// ---------------------------------------------------------------------------

test("directory link failure aborts the overlay instead of copying sessions", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const ops: Partial<PresentationLinkOps> = {
      symlink() {
        throw Object.assign(new Error("EPERM: symlink not permitted"), { code: "EPERM" });
      },
    };
    const result = build(employee, sourceDir, { link: ops });
    assert.equal(result.mode, "off");
    assert.equal(result.agentDir, employee.employeeDir);
    assert.ok(result.warnings.some((entry) => entry.code === "presentation-overlay-aborted"));
    assert.equal(result.failed, true);
    // No copied sessions directory.
    const overlay = overlayPathFor(employee, sourceDir);
    const sessionsPath = join(overlay, "sessions");
    if (existsSync(sessionsPath)) {
      assert.equal(lstatSync(sessionsPath).isSymbolicLink(), true);
    }
  } finally {
    workspace.cleanup();
  }
});

test("file links fall back to hardlink and then to copy", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const symlinkFailsForFiles: Partial<PresentationLinkOps> = {
      symlink(target, path, type) {
        if (type === "file") throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        symlinkSync(target, path, type);
      },
    };
    const hardlinked = build(employee, sourceDir, { link: symlinkFailsForFiles });
    assert.equal(hardlinked.mode, "overlay");
    const authPath = join(hardlinked.agentDir, "auth.json");
    assert.equal(lstatSync(authPath).isSymbolicLink(), false);
    assert.equal(statSync(authPath).ino, statSync(join(employee.employeeDir, "auth.json")).ino);

    // Now force copy: symlink and hardlink both fail for files.
    const copyOnly: Partial<PresentationLinkOps> = {
      symlink(target, path, type) {
        if (type === "file") throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        symlinkSync(target, path, type);
      },
      hardlink() {
        throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      },
    };
    const copied = build(employee, sourceDir, { link: copyOnly });
    assert.equal(copied.mode, "overlay");
    const copiedAuth = join(copied.agentDir, "auth.json");
    assert.equal(lstatSync(copiedAuth).isSymbolicLink(), false);
    assert.equal(
      readFileSync(copiedAuth, "utf8"),
      readFileSync(join(employee.employeeDir, "auth.json"), "utf8"),
    );
    assert.ok(copied.warnings.some((entry) => entry.code === "presentation-resource-copied"));
    assert.ok(
      copied.warnings.some(
        (entry) => entry.code === "presentation-resource-copied" && entry.message.includes("credential"),
      ),
    );
    if (isPosix()) assert.equal(statSync(copiedAuth).mode & 0o777, 0o600);
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Purge helper
// ---------------------------------------------------------------------------

test("removePresentationOverlay removes the per-employee root only", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const built = build(employee, sourceDir);
    assert.equal(built.mode, "overlay");
    const root = presentationRootFor(employee);
    assert.equal(existsSync(root), true);

    const removed = removePresentationOverlay(employee);
    assert.equal(removed.path, root);
    assert.equal(removed.removed, true);
    assert.equal(existsSync(root), false);
    // Employee profile is untouched.
    assert.equal(existsSync(join(employee.employeeDir, "sessions")), true);
    assert.equal(existsSync(join(employee.employeeDir, "settings.json")), true);

    const again = removePresentationOverlay(employee);
    assert.equal(again.removed, false);
  } finally {
    workspace.cleanup();
  }
});

test("overlay path is stable per source and separated per operator", () => {
  const { workspace, employee, sourceDir } = setup();
  try {
    const other = join(workspace.root, "operator-two");
    mkdirSync(other, { recursive: true });
    writeJson(join(other, "settings.json"), { tuiMode: "regular" });
    const a = overlayPathFor(employee, sourceDir);
    const b = overlayPathFor(employee, sourceDir);
    const c = overlayPathFor(employee, other);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(a, /v1-[0-9a-f]{8}$/);
    assert.ok(a.startsWith(join(resolve(workspace.root), ".rteam", "runtime", "chat", "alice")));

    const first = build(employee, sourceDir);
    const second = build(employee, other);
    assert.equal(first.mode, "overlay");
    assert.equal(second.mode, "overlay");
    assert.notEqual(first.agentDir, second.agentDir);
    rmSync(first.agentDir, { recursive: true, force: true });
  } finally {
    workspace.cleanup();
  }
});
