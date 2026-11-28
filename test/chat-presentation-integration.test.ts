import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { chatEmployee } from "../src/chat.js";
import { fireEmployee } from "../src/operations.js";
import { delegateEmployee } from "../src/runtime.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function readLog(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Operator display config in the test workspace's global agent dir. */
function writeOperatorDisplay(globalAgentDir: string, theme = "probe-theme"): void {
  writeFileSync(
    join(globalAgentDir, "settings.json"),
    `${JSON.stringify(
      {
        tuiMode: "regular",
        theme,
        hideThinkingBlock: true,
        editorPaddingX: 3,
        // Behavior keys that must stay the employee's.
        defaultProvider: "global-provider",
        defaultModel: "global-model",
        defaultTools: ["+codemode"],
        compaction: { enabled: true },
        sessionDir: "/tmp/not-inherited",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  writeFileSync(
    join(globalAgentDir, "keybindings.json"),
    `${JSON.stringify({ "app.exit": "ctrl+e" }, null, 2)}\n`,
    "utf8",
  );
  mkdirSync(join(globalAgentDir, "themes"), { recursive: true });
  writeFileSync(
    join(globalAgentDir, "themes", `${theme}.json`),
    `${JSON.stringify({ name: theme, colors: { accent: "#00ff00", text: "#ffffff" } }, null, 2)}\n`,
    "utf8",
  );
}

function tuiStarts(logPath: string): Array<Record<string, unknown>> {
  return readLog(logPath).filter((entry) => entry.event === "start" && entry.mode !== "rpc");
}

function argValue(entry: Record<string, unknown>, name: string): string | undefined {
  const args = entry.args as string[];
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

test("chat runs the TUI on a stable presentation overlay", async () => {
  const workspace = makeWorkspace("rteam-chat-pres-");
  try {
    const recruited = recruitTestEmployee(workspace);
    const employeeDir = recruited.employee.employeeDir;
    writeOperatorDisplay(workspace.globalAgentDir);
    const log = join(workspace.root, "chat-overlay.log");
    const employeeSettingsHash = sha(join(employeeDir, "settings.json"));
    const globalSettingsHash = sha(join(workspace.globalAgentDir, "settings.json"));

    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
    });

    assert.equal(result.exitCode, 0);
    assert.equal(result.presentation.mode, "overlay");
    assert.match(result.presentation.agentDir, /\.rteam\/runtime\/chat\/alice\/v1-[0-9a-f]{8}$/);
    assert.equal(result.presentation.resourceMode, "symlink");

    const starts = tuiStarts(log);
    assert.equal(starts.length, 1);
    const start = starts[0]!;
    assert.equal(start.agentDir, result.presentation.agentDir);
    assert.equal(start.envAgentDir, result.presentation.agentDir);
    assert.equal(argValue(start, "--agent-dir"), result.presentation.agentDir);
    // The session stays the employee generation file; no --session-dir is passed.
    assert.equal(argValue(start, "--session"), recruited.sessionFile);
    assert.equal((start.args as string[]).includes("--session-dir"), false);
    // rteam handoff keeps pointing at the employee profile.
    assert.equal(start.rteamHandoff, join(employeeDir, "sessions", "handoff.json"));
    assert.deepEqual(start.handoff, start.rteamHandoff);

    // Overlay content: operator display keys + employee behavior keys.
    const overlaySettings = json(join(result.presentation.agentDir, "settings.json"));
    assert.equal(overlaySettings.tuiMode, "regular");
    assert.equal(overlaySettings.theme, "probe-theme");
    assert.equal(overlaySettings.hideThinkingBlock, true);
    assert.equal(overlaySettings.defaultModel, undefined);
    assert.equal(overlaySettings.sessionDir, undefined);
    // Employee tools win; the operator's "+codemode" entry is not inherited.
    assert.deepEqual(overlaySettings.defaultTools, ["read", "bash", "edit", "write", "codemode"]);
    assert.deepEqual(json(join(result.presentation.agentDir, "keybindings.json")), { "app.exit": "ctrl+e" });
    assert.equal(existsSync(join(result.presentation.agentDir, "themes", "probe-theme.json")), true);
    // Employee resources are visible through the overlay.
    assert.equal(existsSync(join(result.presentation.agentDir, "sessions")), true);
    assert.equal(existsSync(join(result.presentation.agentDir, "extensions", "rteam-agent.ts")), true);

    // Stable overlay survives the chat and nothing wrote the profiles.
    assert.equal(existsSync(result.presentation.agentDir), true);
    assert.equal(sha(join(employeeDir, "settings.json")), employeeSettingsHash);
    assert.equal(sha(join(workspace.globalAgentDir, "settings.json")), globalSettingsHash);
  } finally {
    workspace.cleanup();
  }
});

test("chat uses RTEAM_GLOBAL_AGENT_DIR when no --global-agent-dir is passed", async () => {
  const workspace = makeWorkspace("rteam-chat-env-source-");
  try {
    const recruited = recruitTestEmployee(workspace);
    writeOperatorDisplay(workspace.globalAgentDir);
    const log = join(workspace.root, "chat-env.log");
    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: {
        FAKE_PI_LOG: log,
        RTEAM_GLOBAL_AGENT_DIR: workspace.globalAgentDir,
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.presentation.mode, "overlay");
    assert.notEqual(result.presentation.agentDir, recruited.employee.employeeDir);
    assert.equal(tuiStarts(log)[0]?.agentDir, result.presentation.agentDir);
  } finally {
    workspace.cleanup();
  }
});

test("inheritUserSettings:false keeps the employee agentDir and reports off", async () => {
  const workspace = makeWorkspace("rteam-chat-no-user-");
  try {
    const recruited = recruitTestEmployee(workspace);
    writeOperatorDisplay(workspace.globalAgentDir);
    const log = join(workspace.root, "chat-off.log");
    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
      inheritUserSettings: false,
    });
    assert.equal(result.presentation.mode, "off");
    assert.equal(result.presentation.agentDir, recruited.employee.employeeDir);
    const start = tuiStarts(log)[0]!;
    assert.equal(start.agentDir, recruited.employee.employeeDir);
    assert.equal(start.envAgentDir, recruited.employee.employeeDir);
    assert.equal(existsSync(join(workspace.root, ".rteam", "runtime")), false);
  } finally {
    workspace.cleanup();
  }
});

test("chat still starts when the operator has no presentation settings", async () => {
  const workspace = makeWorkspace("rteam-chat-empty-");
  try {
    const recruited = recruitTestEmployee(workspace);
    const log = join(workspace.root, "chat-empty.log");
    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      // The test workspace global dir has auth/models but no settings.json.
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.presentation.mode, "off");
    assert.equal(result.presentation.agentDir, recruited.employee.employeeDir);
    assert.equal(tuiStarts(log)[0]?.agentDir, recruited.employee.employeeDir);
  } finally {
    workspace.cleanup();
  }
});

test("a failed overlay build falls back to the employee dir with display flags", async () => {
  const workspace = makeWorkspace("rteam-chat-fallback-");
  try {
    const recruited = recruitTestEmployee(workspace);
    writeOperatorDisplay(workspace.globalAgentDir);
    // Block the overlay path: `.rteam/runtime` cannot be a directory.
    writeFileSync(join(workspace.root, ".rteam", "runtime"), "not a directory\n", "utf8");
    const log = join(workspace.root, "chat-fallback.log");

    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
    });

    assert.equal(result.exitCode, 0);
    assert.equal(result.presentation.mode, "fallback");
    assert.equal(result.presentation.agentDir, recruited.employee.employeeDir);
    const start = tuiStarts(log)[0]!;
    assert.equal(start.agentDir, recruited.employee.employeeDir);
    const args = start.args as string[];
    assert.equal(argValue(start, "--tui-mode"), "regular");
    assert.equal(argValue(start, "--use-theme"), "probe-theme");
    assert.equal(argValue(start, "--theme"), join(workspace.globalAgentDir, "themes"));
    assert.equal(args.includes("--session-dir"), false);
  } finally {
    workspace.cleanup();
  }
});

test("compaction restart reuses the same presentation overlay", async () => {
  const workspace = makeWorkspace("rteam-chat-restart-");
  try {
    const recruited = recruitTestEmployee(workspace);
    const header = { type: "session", version: 3, id: "pres-restart", timestamp: "2026-01-01T00:00:00.000Z", cwd: workspace.root };
    const message = { type: "message", id: "u1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "hi" }] } };
    const compaction = {
      type: "compaction",
      id: "c1",
      parentId: "u1",
      timestamp: "2026-01-01T00:00:02.000Z",
      summary: "summary",
      firstKeptEntryId: "u1",
      tokensBefore: 10,
      systemMessage: { role: "system", content: "old" },
      details: {},
    };
    writeFileSync(
      recruited.sessionFile,
      [header, message, compaction].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
      "utf8",
    );
    writeOperatorDisplay(workspace.globalAgentDir);

    const log = join(workspace.root, "chat-restart.log");
    const marker = join(workspace.root, "tui-marker");
    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: {
        FAKE_PI_LOG: log,
        FAKE_PI_TUI_HANDOFF: "1",
        FAKE_PI_TUI_MARKER: marker,
        FAKE_PI_TUI_CONTINUE: "CONTINUE",
      },
      maxRestarts: 2,
      globalAgentDir: workspace.globalAgentDir,
    });

    assert.equal(result.restarts, 1);
    assert.equal(result.presentation.mode, "overlay");
    const starts = tuiStarts(log);
    assert.equal(starts.length, 2);
    assert.equal(starts[0]?.agentDir, result.presentation.agentDir);
    assert.equal(starts[1]?.agentDir, result.presentation.agentDir);
    assert.equal(starts[1]?.envAgentDir, result.presentation.agentDir);
  } finally {
    workspace.cleanup();
  }
});

test("delegate still runs RPC on the employee agentDir", async () => {
  const workspace = makeWorkspace("rteam-rpc-agentdir-");
  try {
    const recruited = recruitTestEmployee(workspace);
    writeOperatorDisplay(workspace.globalAgentDir);
    const log = join(workspace.root, "rpc.log");
    await delegateEmployee(
      workspace.root,
      "alice",
      { task: "check", from: "bob" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: { FAKE_PI_LOG: log, FAKE_PI_REPLY: "RPC-OK" },
        timeoutMs: 3_000,
      },
    );
    const start = readLog(log).find((entry) => entry.event === "start");
    assert.ok(start);
    assert.equal(start.agentDir, recruited.employee.employeeDir);
    assert.equal(start.envAgentDir, recruited.employee.employeeDir);
  } finally {
    workspace.cleanup();
  }
});

test("fire --purge removes the chat overlay", async () => {
  const workspace = makeWorkspace("rteam-purge-overlay-");
  try {
    const recruited = recruitTestEmployee(workspace);
    writeOperatorDisplay(workspace.globalAgentDir);
    const chat = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "purge-chat.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(chat.presentation.mode, "overlay");
    const overlayRoot = join(workspace.root, ".rteam", "runtime", "chat", "alice");
    assert.equal(existsSync(overlayRoot), true);

    const fired = fireEmployee(workspace.root, "alice", { purge: true, confirmPurge: true });
    assert.equal(fired.purged, true);
    assert.equal(existsSync(overlayRoot), false);
    assert.equal(existsSync(recruited.employee.employeeDir), false);
  } finally {
    workspace.cleanup();
  }
});

test("ordinary fire keeps the overlay so resume still works", async () => {
  const workspace = makeWorkspace("rteam-fire-keep-");
  try {
    recruitTestEmployee(workspace);
    writeOperatorDisplay(workspace.globalAgentDir);
    const chat = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "keep-chat.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(chat.presentation.mode, "overlay");
    fireEmployee(workspace.root, "alice");
    assert.equal(existsSync(join(workspace.root, ".rteam", "runtime", "chat", "alice")), true);
  } finally {
    workspace.cleanup();
  }
});

test("chat enables behaviour application and never passes --model/--thinking", async () => {
  const workspace = makeWorkspace("rteam-chat-behavior-");
  const previous = process.env.RTEAM_APPLY_BEHAVIOR;
  try {
    recruitTestEmployee(workspace, "alice", { model: { provider: "p", modelId: "m" }, thinking: "high" });
    const log = join(workspace.root, "chat-behavior.log");

    // A stale value in the parent env must not leak into the authoritative TUI run.
    process.env.RTEAM_APPLY_BEHAVIOR = "0";
    const result = await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(result.exitCode, 0);

    const starts = tuiStarts(log);
    assert.equal(starts.length, 1);
    assert.equal(starts[0]?.applyBehavior, "1");
    const args = (starts[0]?.args ?? []) as string[];
    assert.equal(args.includes("--model"), false);
    assert.equal(args.includes("--thinking"), false);
  } finally {
    if (previous === undefined) delete process.env.RTEAM_APPLY_BEHAVIOR;
    else process.env.RTEAM_APPLY_BEHAVIOR = previous;
    workspace.cleanup();
  }
});
