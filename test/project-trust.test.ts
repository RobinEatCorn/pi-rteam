import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  globalTrustPath,
  readProjectTrustState,
  readTrustEntry,
  resolveChatTrust,
  resolveGlobalAgentDir,
  resolveReadOnlyTrust,
  resolveRpcTrust,
} from "../src/project-trust.js";

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "rteam-trust-"));
  const globalAgentDir = join(root, "global-agent");
  const project = join(root, "project");
  mkdirSync(globalAgentDir, { recursive: true });
  mkdirSync(project, { recursive: true });
  return {
    root,
    globalAgentDir,
    project,
    trustFile: globalTrustPath(globalAgentDir),
    writeTrust(data: unknown): void {
      writeFileSync(join(globalAgentDir, "trust.json"), `${JSON.stringify(data)}\n`, "utf8");
    },
    cleanup(): void {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("resolveGlobalAgentDir prefers the flag, then RTEAM_GLOBAL_AGENT_DIR, then ~/.pi/agent", () => {
  const flagDir = join(tmpdir(), "flag-agent");
  const envDir = join(tmpdir(), "env-agent");

  assert.equal(
    resolveGlobalAgentDir({ globalAgentDir: flagDir, env: { RTEAM_GLOBAL_AGENT_DIR: envDir } }),
    flagDir,
  );
  assert.equal(resolveGlobalAgentDir({ env: { RTEAM_GLOBAL_AGENT_DIR: envDir } }), envDir);
  assert.equal(resolveGlobalAgentDir({ env: {} }), join(process.env.HOME ?? "", ".pi", "agent"));
  // PI_CODING_AGENT_DIR must never be used: inside rteam it points at the employee.
  assert.equal(
    resolveGlobalAgentDir({ env: { PI_CODING_AGENT_DIR: "/tmp/employee-profile" } }),
    join(process.env.HOME ?? "", ".pi", "agent"),
  );
});

test("readProjectTrustState mirrors pi's nearest-ancestor lookup", () => {
  const ws = workspace();
  try {
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "unknown");

    ws.writeTrust({ [ws.project]: true });
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "trusted");
    assert.equal(readProjectTrustState(ws.globalAgentDir, join(ws.project, "nested", "deeper")), "trusted");

    ws.writeTrust({ [ws.project]: false });
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "untrusted");
    assert.equal(readProjectTrustState(ws.globalAgentDir, join(ws.project, "nested")), "untrusted");

    // Nearest entry wins: a nested explicit decision overrides the ancestor.
    ws.writeTrust({ [ws.project]: true, [join(ws.project, "nested")]: false });
    assert.equal(readProjectTrustState(ws.globalAgentDir, join(ws.project, "nested")), "untrusted");
    assert.equal(readProjectTrustState(ws.globalAgentDir, join(ws.project, "other")), "trusted");
    assert.deepEqual(readTrustEntry(ws.globalAgentDir, join(ws.project, "nested")), {
      path: join(ws.project, "nested"),
      decision: false,
    });

    // Unrelated project stays unknown.
    assert.equal(readProjectTrustState(ws.globalAgentDir, join(ws.root, "unrelated")), "unknown");
  } finally {
    ws.cleanup();
  }
});

test("readProjectTrustState falls back to unknown for missing or malformed stores", () => {
  const ws = workspace();
  try {
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "unknown");

    writeFileSync(ws.trustFile, "{not json", "utf8");
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "unknown");

    writeFileSync(ws.trustFile, "[]\n", "utf8");
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "unknown");

    writeFileSync(ws.trustFile, "null\n", "utf8");
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "unknown");

    // Non-boolean values are not decisions.
    ws.writeTrust({ [ws.project]: "yes" });
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "unknown");

    // BOM-prefixed files are tolerated (pi strips a BOM too).
    writeFileSync(ws.trustFile, `\uFEFF${JSON.stringify({ [ws.project]: true })}\n`, "utf8");
    assert.equal(readProjectTrustState(ws.globalAgentDir, ws.project), "trusted");
  } finally {
    ws.cleanup();
  }
});

test("readProjectTrustState matches symlinked and trailing-slash keys", () => {
  const ws = workspace();
  try {
    const link = join(ws.root, "project-link");
    symlinkSync(ws.project, link, "dir");
    ws.writeTrust({ [ws.project]: true });
    // The key is the real path; a symlinked cwd must still match it.
    assert.equal(readProjectTrustState(ws.globalAgentDir, `${link}/`), "trusted");
  } finally {
    ws.cleanup();
  }
});

test("chat inherits trust with -a, leaves the decision to pi when untrusted, and honours --no-trust-project", () => {
  const ws = workspace();
  try {
    const base = { workspaceRoot: ws.project, globalAgentDir: ws.globalAgentDir };

    // unknown: no trust flag at all, so pi's native /trust can run.
    assert.deepEqual(resolveChatTrust(base), { trusted: false, flags: [], state: "unknown" });

    ws.writeTrust({ [ws.project]: false });
    assert.deepEqual(resolveChatTrust(base), { trusted: false, flags: [], state: "untrusted" });
    assert.deepEqual(resolveChatTrust({ ...base, noTrustProject: true }), {
      trusted: false,
      flags: ["-na"],
      state: "untrusted",
    });

    ws.writeTrust({ [ws.project]: true });
    assert.deepEqual(resolveChatTrust(base), { trusted: true, flags: ["-a"], state: "trusted" });
    assert.deepEqual(resolveChatTrust({ ...base, noTrustProject: true }), {
      trusted: false,
      flags: ["-na"],
      state: "trusted",
    });
  } finally {
    ws.cleanup();
  }
});

test("RPC trusts with -a and isolates by default; status is always isolated", () => {
  const ws = workspace();
  try {
    const base = { workspaceRoot: ws.project, globalAgentDir: ws.globalAgentDir };

    // RPC never leaves the decision to an interactive prompt.
    assert.deepEqual(resolveRpcTrust(base), { trusted: false, flags: ["-na"], state: "unknown" });
    ws.writeTrust({ [ws.project]: false });
    assert.deepEqual(resolveRpcTrust(base), { trusted: false, flags: ["-na"], state: "untrusted" });
    ws.writeTrust({ [ws.project]: true });
    assert.deepEqual(resolveRpcTrust(base), { trusted: true, flags: ["-a"], state: "trusted" });
    assert.deepEqual(resolveRpcTrust({ ...base, noTrustProject: true }), {
      trusted: false,
      flags: ["-na"],
      state: "trusted",
    });

    // status must never execute project extension code, even when trusted.
    assert.deepEqual(resolveReadOnlyTrust(base), { trusted: false, flags: ["-na"], state: "trusted" });
    assert.deepEqual(resolveReadOnlyTrust({ ...base, noTrustProject: true }), {
      trusted: false,
      flags: ["-na"],
      state: "trusted",
    });
  } finally {
    ws.cleanup();
  }
});

test("RTEAM_GLOBAL_AGENT_DIR is used when no flag is given", () => {
  const ws = workspace();
  try {
    ws.writeTrust({ [ws.project]: true });
    assert.equal(
      resolveRpcTrust({ workspaceRoot: ws.project, env: { RTEAM_GLOBAL_AGENT_DIR: ws.globalAgentDir } }).trusted,
      true,
    );
    // The env var must not be picked up from process.env when an env object is given.
    assert.equal(
      resolveRpcTrust({ workspaceRoot: ws.project, env: { RTEAM_GLOBAL_AGENT_DIR: join(ws.root, "nope") } }).trusted,
      false,
    );
  } finally {
    ws.cleanup();
  }
});
