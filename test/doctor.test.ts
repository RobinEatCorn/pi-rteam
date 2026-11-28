import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { initCompany } from "../src/company.js";
import { runDoctor, type DoctorCheck, type DoctorReport } from "../src/doctor.js";

const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");
const CLI = resolve("dist/cli.js");

function makeRoot(prefix: string): { root: string; globalAgentDir: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  return { root, globalAgentDir };
}

function makeWorkspace(prefix: string): { root: string; globalAgentDir: string } {
  const workspace = makeRoot(prefix);
  initCompany({ workspaceRoot: workspace.root });
  return workspace;
}

function envFor(globalAgentDir: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    RTEAM_PI_BIN: FAKE_PI,
    RTEAM_GLOBAL_AGENT_DIR: globalAgentDir,
    ...extra,
  };
}

function getCheck(report: DoctorReport, id: string): DoctorCheck {
  const result = report.checks.find((entry) => entry.id === id);
  assert.ok(result, `missing doctor check ${id}`);
  return result;
}

test("doctor reports a healthy local installation", () => {
  const workspace = makeWorkspace("rteam-doctor-ok-");
  try {
    const report = runDoctor({
      cwd: workspace.root,
      env: envFor(workspace.globalAgentDir),
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(report.ok, true);
    assert.deepEqual(getCheck(report, "node").status, "ok");
    assert.deepEqual(getCheck(report, "pi-command").status, "ok");
    assert.deepEqual(getCheck(report, "pi-version").status, "ok");
    assert.deepEqual(getCheck(report, "dist").status, "ok");
    assert.deepEqual(getCheck(report, "global-auth.json").status, "ok");
    assert.deepEqual(getCheck(report, "global-models.json").status, "ok");
    assert.deepEqual(getCheck(report, "workspace").status, "ok");
    assert.deepEqual(getCheck(report, "lock-dir").status, "ok");
    assert.equal(report.summary.errors, 0);
    assert.equal(report.summary.warnings, 0);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("doctor fails for an unsupported Node.js version", () => {
  const workspace = makeWorkspace("rteam-doctor-node-");
  try {
    const report = runDoctor({
      cwd: workspace.root,
      env: envFor(workspace.globalAgentDir),
      globalAgentDir: workspace.globalAgentDir,
      nodeVersion: "18.19.0",
    });
    assert.equal(report.ok, false);
    assert.equal(getCheck(report, "node").status, "error");
    assert.match(getCheck(report, "node").message, /older than/);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("doctor fails for an old pi version", () => {
  const workspace = makeWorkspace("rteam-doctor-pi-old-");
  try {
    const report = runDoctor({
      cwd: workspace.root,
      env: envFor(workspace.globalAgentDir, { FAKE_PI_VERSION: "1.6.0" }),
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(report.ok, false);
    assert.equal(getCheck(report, "pi-version").status, "error");
    assert.match(getCheck(report, "pi-version").message, /older than/);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("doctor diagnoses an invalid RTEAM_PI_BIN", () => {
  const workspace = makeWorkspace("rteam-doctor-pi-env-");
  try {
    const missing = join(workspace.root, "missing-pi");
    const report = runDoctor({
      cwd: workspace.root,
      env: envFor(workspace.globalAgentDir, { RTEAM_PI_BIN: missing }),
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(report.ok, false);
    assert.equal(getCheck(report, "pi-command").status, "error");
    assert.match(getCheck(report, "pi-command").message, /RTEAM_PI_BIN/);
    assert.match(getCheck(report, "pi-command").message, /does not exist/);
    assert.equal(getCheck(report, "pi-version").status, "skip");
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("doctor fails for a non-executable RTEAM_PI_BIN", {
  skip: process.platform === "win32",
}, () => {
  const workspace = makeWorkspace("rteam-doctor-pi-mode-");
  try {
    const piPath = join(workspace.root, "pi-no-exec");
    writeFileSync(piPath, "#!/bin/sh\nprintf '1.7.0\\n'\n", "utf8");
    chmodSync(piPath, 0o644);
    const report = runDoctor({
      cwd: workspace.root,
      env: envFor(workspace.globalAgentDir, { RTEAM_PI_BIN: piPath }),
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(report.ok, false);
    assert.equal(getCheck(report, "pi-command").status, "error");
    assert.match(getCheck(report, "pi-command").message, /not executable/);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("doctor falls back to pi on PATH when RTEAM_PI_BIN is unset", {
  skip: process.platform === "win32",
}, () => {
  const workspace = makeWorkspace("rteam-doctor-pi-path-");
  try {
    const binDir = join(workspace.root, "bin");
    mkdirSync(binDir, { recursive: true });
    const piPath = join(binDir, "pi");
    writeFileSync(piPath, "#!/bin/sh\nprintf '1.7.0\\n'\n", "utf8");
    chmodSync(piPath, 0o755);
    const env = { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH ?? ""}` };
    delete env.RTEAM_PI_BIN;
    const report = runDoctor({
      cwd: workspace.root,
      env,
      globalAgentDir: workspace.globalAgentDir,
    });
    assert.equal(report.ok, true);
    const command = getCheck(report, "pi-command");
    assert.equal(command.status, "ok");
    assert.equal(command.details?.source, "PATH");
    assert.equal(getCheck(report, "pi-version").status, "ok");
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("doctor diagnoses a missing dist CLI", () => {
  const workspace = makeWorkspace("rteam-doctor-dist-");
  const emptyPackage = mkdtempSync(join(tmpdir(), "rteam-doctor-package-"));
  try {
    const report = runDoctor({
      cwd: workspace.root,
      env: envFor(workspace.globalAgentDir),
      globalAgentDir: workspace.globalAgentDir,
      packageRoot: emptyPackage,
    });
    assert.equal(report.ok, false);
    assert.equal(getCheck(report, "dist").status, "error");
    assert.match(getCheck(report, "dist").message, /dist\/cli\.js/);
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
    rmSync(emptyPackage, { recursive: true, force: true });
  }
});

test("doctor treats a missing workspace and credentials as warnings", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-doctor-empty-"));
  const emptyGlobal = join(root, "empty-global");
  mkdirSync(emptyGlobal, { recursive: true });
  try {
    const report = runDoctor({
      cwd: root,
      env: envFor(emptyGlobal),
      globalAgentDir: emptyGlobal,
    });
    assert.equal(report.ok, true);
    assert.equal(getCheck(report, "workspace").status, "warning");
    assert.equal(getCheck(report, "lock-dir").status, "skip");
    assert.equal(getCheck(report, "global-auth.json").status, "warning");
    assert.equal(getCheck(report, "global-models.json").status, "warning");
    assert.equal(report.summary.errors, 0);
    assert.ok(report.summary.warnings >= 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("doctor reports a broken .rteam directory as an error", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-doctor-broken-"));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(join(root, ".rteam"), { recursive: true });
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), "{}\n", "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), "{}\n", "utf8");
  try {
    const report = runDoctor({
      cwd: root,
      env: envFor(globalAgentDir),
      globalAgentDir,
    });
    assert.equal(report.ok, false);
    assert.equal(getCheck(report, "workspace").status, "error");
    assert.match(getCheck(report, "workspace").message, /company\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rteam doctor --json works through the CLI", () => {
  const workspace = makeWorkspace("rteam-doctor-cli-");
  try {
    const result = spawnSync(
      process.execPath,
      [CLI, "doctor", "--json", "--global-agent-dir", workspace.globalAgentDir],
      {
        cwd: workspace.root,
        encoding: "utf8",
        timeout: 30_000,
        env: envFor(workspace.globalAgentDir),
      },
    );
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout) as DoctorReport;
    assert.equal(report.ok, true);
    assert.equal(report.summary.errors, 0);
    assert.ok(report.checks.some((entry) => entry.id === "dist" && entry.status === "ok"));
  } finally {
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
