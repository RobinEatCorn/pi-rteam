import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { chatEmployee } from "../src/chat.js";
import { fireEmployee } from "../src/operations.js";
import { consultEmployee, delegateEmployee, getEmployeeStatus } from "../src/runtime.js";
import { globalTrustPath } from "../src/project-trust.js";
import { loadEmployee } from "../src/employee.js";
import { overlayPathFor } from "../src/chat-presentation.js";
import { resolvePresentationSource } from "../src/chat-presentation.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

function readLog(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function startArgs(entry: Record<string, unknown>): string[] {
  return (entry.args ?? []) as string[];
}

function toolsValue(args: string[]): string | undefined {
  const index = args.indexOf("--tools");
  return index === -1 ? undefined : String(args[index + 1] ?? "");
}

function excludeValue(args: string[]): string | undefined {
  const index = args.indexOf("--exclude-tools");
  return index === -1 ? undefined : String(args[index + 1] ?? "");
}

/** Give the operator profile a presentation setting so chat builds an overlay. */
function withPresentation(globalAgentDir: string): void {
  writeFileSync(join(globalAgentDir, "settings.json"), '{"tuiMode":"regular"}\n', "utf8");
}

function trustProject(workspaceRoot: string, globalAgentDir: string, decision = true): void {
  writeFileSync(
    globalTrustPath(globalAgentDir),
    `${JSON.stringify({ [workspaceRoot]: decision })}\n`,
    "utf8",
  );
}

function overlayDirFor(workspaceRoot: string, employeeDir: string, globalAgentDir: string): string {
  const source = resolvePresentationSource(
    { employeeDir, workspaceRoot, companyDir: join(workspaceRoot, ".rteam") } as never,
    { globalAgentDir },
  );
  assert.notEqual(source.mode, "off", JSON.stringify(source.warnings));
  return overlayPathFor(
    { employeeDir, workspaceRoot, companyDir: join(workspaceRoot, ".rteam") } as never,
    source.agentDir,
  );
}

// ---------------------------------------------------------------------------
// RPC: trust inheritance and tool strategy
// ---------------------------------------------------------------------------

test("RPC runs inherit project trust with -a and switch to deny-only tools", async () => {
  const workspace = makeWorkspace("rteam-trust-rpc-");
  try {
    recruitTestEmployee(workspace);
    const log = join(workspace.root, "trusted.log");
    trustProject(workspace.root, workspace.globalAgentDir);

    // A deny list that must reach pi as --exclude-tools.
    const employee = loadEmployee(workspace.root, "alice");
    writeFileSync(
      join(employee.employeeDir, "employee.json"),
      `${JSON.stringify({ ...JSON.parse(readFileSync(join(employee.employeeDir, "employee.json"), "utf8")) as object, tools: { allow: [], deny: ["probe_*"], extensions: ["rteam"] } }, null, 2)}\n`,
      "utf8",
    );

    await delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log, FAKE_PI_REPLY: "TRUSTED-OK" },
      timeoutMs: 5_000,
      globalAgentDir: workspace.globalAgentDir,
    });

    const start = readLog(log).find((entry) => entry.event === "start");
    assert.ok(start);
    const args = startArgs(start);
    assert.ok(args.includes("-a"), `expected -a in ${args.join(" ")}`);
    assert.equal(args.includes("-na"), false);
    // Trusted mode must not send the static allowlist (it would hide project tools).
    assert.equal(toolsValue(args), undefined);
    assert.equal(excludeValue(args), "probe_*");
  } finally {
    workspace.cleanup();
  }
});

test("RPC stays isolated with -na and strict --tools when untrusted or --no-trust-project", async () => {
  const workspace = makeWorkspace("rteam-trust-rpc-off-");
  try {
    recruitTestEmployee(workspace);

    // Unknown (no trust.json at all).
    let log = join(workspace.root, "unknown.log");
    await delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log, FAKE_PI_REPLY: "OK" },
      timeoutMs: 5_000,
      globalAgentDir: workspace.globalAgentDir,
    });
    let args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-na"));
    assert.equal(args.includes("-a"), false);
    assert.match(String(toolsValue(args)), /read/);
    assert.equal(excludeValue(args), undefined);

    // Operator trusts the project, but this run opts out.
    trustProject(workspace.root, workspace.globalAgentDir);
    log = join(workspace.root, "forced-off.log");
    await delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log, FAKE_PI_REPLY: "OK" },
      timeoutMs: 5_000,
      globalAgentDir: workspace.globalAgentDir,
      noTrustProject: true,
    });
    args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-na"));
    assert.equal(args.includes("-a"), false);
    assert.match(String(toolsValue(args)), /read/);

    // consult and compact use the same policy surface.
    log = join(workspace.root, "consult-trusted.log");
    await consultEmployee(workspace.root, "alice", { question: "state?" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log, FAKE_PI_REPLY: "OK" },
      timeoutMs: 5_000,
      globalAgentDir: workspace.globalAgentDir,
    });
    args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-a"));
    assert.equal(toolsValue(args), undefined);
  } finally {
    workspace.cleanup();
  }
});

test("status never loads project trust even when the operator trusted the project", async () => {
  const workspace = makeWorkspace("rteam-trust-status-");
  try {
    recruitTestEmployee(workspace);
    trustProject(workspace.root, workspace.globalAgentDir);
    const log = join(workspace.root, "status.log");
    const status = await getEmployeeStatus(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(status.target, "alice");
    const args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-na"), "status must stay isolated");
    assert.equal(args.includes("-a"), false);
    assert.match(String(toolsValue(args)), /read/);
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------------------
// chat: trust flags + overlay trust.json bridge
// ---------------------------------------------------------------------------

test("chat passes -a when trusted, no trust flag when unknown, and -na with --no-trust-project", async () => {
  const workspace = makeWorkspace("rteam-trust-chat-");
  try {
    withPresentation(workspace.globalAgentDir);
    const recruited = recruitTestEmployee(workspace);

    // unknown: pi's native /trust must be reachable, so no trust flag at all.
    let log = join(workspace.root, "chat-unknown.log");
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
    });
    let args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.equal(args.includes("-na"), false);
    assert.equal(args.includes("-a"), false);
    assert.match(String(toolsValue(args)), /read/);

    // trusted: -a and no static --tools (dynamic project tools stay usable).
    trustProject(workspace.root, workspace.globalAgentDir);
    log = join(workspace.root, "chat-trusted.log");
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
    });
    args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-a"));
    assert.equal(args.includes("-na"), false);
    assert.equal(toolsValue(args), undefined);

    // off presentation (--no-user-settings): trusted still inherits, but no overlay
    // trust store; it must not fall back to -na or write employee-local trust.
    log = join(workspace.root, "chat-trusted-off.log");
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
      inheritUserSettings: false,
    });
    args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-a"));
    assert.equal(args.includes("-na"), false);
    assert.equal(toolsValue(args), undefined);

    // explicit opt-out wins over the operator's decision.
    log = join(workspace.root, "chat-forced-off.log");
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log },
      globalAgentDir: workspace.globalAgentDir,
      noTrustProject: true,
    });
    args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    assert.ok(args.includes("-na"));
    assert.match(String(toolsValue(args)), /read/);
    assert.equal(existsSync(recruited.sessionFile), true);
  } finally {
    workspace.cleanup();
  }
});

test("overlay links trust.json to the operator store and keeps bin across rebuilds", async () => {
  const workspace = makeWorkspace("rteam-trust-overlay-");
  try {
    withPresentation(workspace.globalAgentDir);
    const recruited = recruitTestEmployee(workspace);
    const employeeDir = recruited.employee.employeeDir;

    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat-1.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    const overlay = overlayDirFor(workspace.root, employeeDir, workspace.globalAgentDir);
    const trustLink = join(overlay, "trust.json");
    assert.equal(lstatSync(trustLink).isSymbolicLink(), true);
    assert.equal(resolve(readlinkSync(trustLink)), resolve(globalTrustPath(workspace.globalAgentDir)));

    // pi (or the user) writes the fd/rg cache into the overlay.
    mkdirSync(join(overlay, "bin"), { recursive: true });
    writeFileSync(join(overlay, "bin", "fd"), "fd-binary", "utf8");
    writeFileSync(join(overlay, "bin", "rg"), "rg-binary", "utf8");

    // Rebuild: cached binaries and the trust symlink survive.
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat-2.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(readFileSync(join(overlay, "bin", "fd"), "utf8"), "fd-binary");
    assert.equal(readFileSync(join(overlay, "bin", "rg"), "utf8"), "rg-binary");
    assert.equal(lstatSync(trustLink).isSymbolicLink(), true);

    // An employee-local trust.json is ignored: the global store stays authoritative.
    writeFileSync(join(employeeDir, "trust.json"), `${JSON.stringify({ "/somewhere": true })}\n`, "utf8");
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat-3.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(lstatSync(trustLink).isSymbolicLink(), true);
    assert.equal(resolve(readlinkSync(trustLink)), resolve(globalTrustPath(workspace.globalAgentDir)));
    rmSync(join(employeeDir, "trust.json"), { force: true });
  } finally {
    workspace.cleanup();
  }
});

test("an employee bin directory is linked, and a deleted one leaves no dangling link", async () => {
  const workspace = makeWorkspace("rteam-trust-bin-");
  try {
    withPresentation(workspace.globalAgentDir);
    const recruited = recruitTestEmployee(workspace);
    const employeeDir = recruited.employee.employeeDir;
    mkdirSync(join(employeeDir, "bin"), { recursive: true });
    writeFileSync(join(employeeDir, "bin", "fd"), "employee-fd", "utf8");

    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat-1.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    const overlay = overlayDirFor(workspace.root, employeeDir, workspace.globalAgentDir);
    assert.equal(lstatSync(join(overlay, "bin")).isSymbolicLink(), true);
    assert.equal(readFileSync(join(overlay, "bin", "fd"), "utf8"), "employee-fd");

    // The employee removes its own bin: the overlay link becomes dangling and must go.
    rmSync(join(employeeDir, "bin"), { recursive: true, force: true });
    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat-2.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(existsSync(join(overlay, "bin")), false);
  } finally {
    workspace.cleanup();
  }
});

test("fire --purge removes the overlay root including the fd/rg cache", async () => {
  const workspace = makeWorkspace("rteam-trust-purge-");
  try {
    withPresentation(workspace.globalAgentDir);
    const recruited = recruitTestEmployee(workspace, "bob");
    const employeeDir = recruited.employee.employeeDir;
    await chatEmployee(workspace.root, "bob", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    const overlay = overlayDirFor(workspace.root, employeeDir, workspace.globalAgentDir);
    mkdirSync(join(overlay, "bin"), { recursive: true });
    writeFileSync(join(overlay, "bin", "fd"), "fd-binary", "utf8");
    assert.equal(existsSync(join(overlay, "bin", "fd")), true);

    fireEmployee(workspace.root, "bob", { purge: true, confirmPurge: true });
    assert.equal(existsSync(overlay), false);
  } finally {
    workspace.cleanup();
  }
});

test("a broken operator trust store does not block a launch", async () => {
  const workspace = makeWorkspace("rteam-trust-broken-");
  try {
    recruitTestEmployee(workspace);
    writeFileSync(globalTrustPath(workspace.globalAgentDir), "{not json", "utf8");
    const log = join(workspace.root, "broken.log");
    const result = await delegateEmployee(workspace.root, "alice", { task: "hi" }, {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: log, FAKE_PI_REPLY: "OK" },
      timeoutMs: 5_000,
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(result.text, "OK");
    const args = startArgs(readLog(log).find((entry) => entry.event === "start") as Record<string, unknown>);
    // Unknown -> isolated, never trusted by accident.
    assert.ok(args.includes("-na"));
  } finally {
    workspace.cleanup();
  }
});

test("a symlinked employee bin that resolves is preserved", async () => {
  const workspace = makeWorkspace("rteam-trust-binlink-");
  try {
    withPresentation(workspace.globalAgentDir);
    const recruited = recruitTestEmployee(workspace);
    const employeeDir = recruited.employee.employeeDir;
    const realBin = join(workspace.root, "shared-bin");
    mkdirSync(realBin, { recursive: true });
    writeFileSync(join(realBin, "rg"), "shared-rg", "utf8");
    symlinkSync(realBin, join(employeeDir, "bin"), "dir");

    await chatEmployee(workspace.root, "alice", {
      piCommand: [process.execPath, FAKE_PI],
      env: { FAKE_PI_LOG: join(workspace.root, "chat.log") },
      globalAgentDir: workspace.globalAgentDir,
    });
    const overlay = overlayDirFor(workspace.root, employeeDir, workspace.globalAgentDir);
    assert.equal(readFileSync(join(overlay, "bin", "rg"), "utf8"), "shared-rg");
  } finally {
    workspace.cleanup();
  }
});
