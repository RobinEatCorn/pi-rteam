import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertNotProtectedPath,
  checkProtectedBash,
  checkProtectedToolCall,
  checkProtectedWrite,
  isProtectedCompanyPath,
  realResolve,
} from "../src/guard.js";
import { makeWorkspace } from "./helpers.js";

test("blocks direct, relative, and dot-dot writes into .rteam", () => {
  const workspace = makeWorkspace();
  try {
    mkdirSync(join(workspace.root, "sub"), { recursive: true });
    for (const target of [
      join(workspace.root, ".rteam", "evil.txt"),
      ".rteam/evil.txt",
      "sub/../.rteam/evil.txt",
    ]) {
      assert.equal(isProtectedCompanyPath(target, { workspaceRoot: workspace.root }), true, target);
      assert.equal(
        checkProtectedWrite("write", { path: target }, { workspaceRoot: workspace.root })?.block,
        true,
      );
    }
    assert.equal(
      checkProtectedWrite("edit", { path: ".rteam/employee.json" }, { workspaceRoot: workspace.root })?.block,
      true,
    );
    assert.equal(
      checkProtectedWrite("bash", { command: "echo hi > .rteam/evil" }, { workspaceRoot: workspace.root }),
      undefined,
    );
    assert.equal(
      checkProtectedToolCall("edit", { file_path: ".rteam/employee.json" }, { workspaceRoot: workspace.root })?.block,
      true,
    );
    assert.equal(
      checkProtectedWrite("write", { path: "@.rteam/evil.txt" }, { workspaceRoot: workspace.root })?.block,
      true,
    );
  } finally {
    workspace.cleanup();
  }
});

test("blocks a symlink alias to .rteam via realpath", () => {
  const workspace = makeWorkspace();
  try {
    symlinkSync(join(workspace.root, ".rteam"), join(workspace.root, "company-link"), "dir");
    assert.equal(
      isProtectedCompanyPath("company-link/evil.txt", { workspaceRoot: workspace.root }),
      true,
    );
    assert.equal(
      checkProtectedWrite("write", { path: "company-link/evil.txt" }, { workspaceRoot: workspace.root })?.block,
      true,
    );
  } finally {
    workspace.cleanup();
  }
});

test("best-effort bash guard blocks obvious .rteam writes but allows reads", () => {
  const workspace = makeWorkspace();
  try {
    for (const command of [
      "echo pwned > .rteam/evil.txt",
      "echo pwned >> .rteam/evil.txt",
      "rm -rf .rteam/employees",
      "cp notes.txt .rteam/employees/alice/notes.txt",
      "tee .rteam/evil.txt < notes.txt",
    ]) {
      assert.equal(checkProtectedBash({ command })?.block, true, command);
    }
    for (const command of [
      "cat .rteam/company.json",
      "grep -R alice .rteam/employees",
      "ls -la .rteam",
      "node -e \"console.log('.rteam')\"",
    ]) {
      assert.equal(checkProtectedBash({ command }), undefined, command);
    }
  } finally {
    workspace.cleanup();
  }
});

test("allows writes outside the company including symlinks pointing outside", () => {
  const workspace = makeWorkspace();
  try {
    const outside = join(workspace.root, "outside");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(workspace.root, ".rteam", "out-link"), "dir");
    assert.equal(isProtectedCompanyPath("outside/file.txt", { workspaceRoot: workspace.root }), false);
    assert.equal(isProtectedCompanyPath(".rteam/out-link/file.txt", { workspaceRoot: workspace.root }), false);
    assert.equal(
      checkProtectedWrite("write", { path: "outside/file.txt" }, { workspaceRoot: workspace.root }),
      undefined,
    );
    assert.doesNotThrow(() =>
      assertNotProtectedPath("write", "outside/file.txt", { workspaceRoot: workspace.root }),
    );
    assert.throws(() =>
      assertNotProtectedPath("write", ".rteam/evil.txt", { workspaceRoot: workspace.root }),
    );
  } finally {
    workspace.cleanup();
  }
});

test("realResolve resolves the nearest existing ancestor for non-existent targets", () => {
  const workspace = makeWorkspace();
  try {
    const resolved = realResolve("new-dir/new-file.txt", workspace.root);
    assert.equal(resolved, join(workspace.root, "new-dir", "new-file.txt"));
    writeFileSync(join(workspace.root, "marker"), "x", "utf8");
    assert.equal(realResolve("marker", workspace.root), join(workspace.root, "marker"));
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------- manage access

test("a manage employee may write and edit anywhere inside .rteam", () => {
  const workspace = makeWorkspace();
  try {
    const allow = { workspaceRoot: workspace.root, allowCompanyWrite: true };
    for (const target of [
      ".rteam/company.json",
      ".rteam/employees/alice/employee.json",
      ".rteam/employees/alice/settings.json",
      ".rteam/locks/.company",
      join(workspace.root, ".rteam", "brand-new-dir", "nested", "file.json"),
      "@.rteam/employees/bob/AGENTS.md",
      "sub/../.rteam/company.json",
    ]) {
      assert.equal(checkProtectedWrite("write", { path: target }, allow), undefined, target);
      assert.equal(checkProtectedWrite("edit", { file_path: target }, allow), undefined, target);
      assert.equal(checkProtectedToolCall("write", { path: target }, allow), undefined, target);
      assert.equal(checkProtectedToolCall("edit", { path: target }, allow), undefined, target);
    }
    // The same paths are still blocked without the permission, and the reason
    // names the permission so an agent knows what to ask an operator for.
    for (const target of [".rteam/company.json", ".rteam/new-dir/new-file.txt"]) {
      const blocked = checkProtectedWrite("write", { path: target }, { workspaceRoot: workspace.root });
      assert.equal(blocked?.block, true, target);
      // The message is unchanged from before the manage exception existed.
      assert.equal(blocked?.reason, `BLOCKED: write may not write inside .rteam (${target})`, target);
    }
  } finally {
    workspace.cleanup();
  }
});

test("a manage employee is not stopped by the bash heuristic, others still are", () => {
  const workspace = makeWorkspace();
  try {
    const allow = { workspaceRoot: workspace.root, allowCompanyWrite: true };
    for (const command of [
      "rm -rf .rteam/employees/alice",
      "echo x \u003e .rteam/company.json",
      "ln -s a .rteam/b",
    ]) {
      assert.equal(checkProtectedBash({ command }, allow), undefined, command);
      assert.equal(checkProtectedToolCall("bash", { command }, allow), undefined, command);
      // Non-manage callers keep the original behaviour.
      assert.equal(checkProtectedBash({ command })?.block, true, command);
      assert.equal(checkProtectedToolCall("bash", { command }, { workspaceRoot: workspace.root })?.block, true);
    }
  } finally {
    workspace.cleanup();
  }
});

test("the manage allowance does not change how paths outside .rteam are classified", () => {
  const workspace = makeWorkspace();
  try {
    const allow = { workspaceRoot: workspace.root, allowCompanyWrite: true };
    // `..` out of the company directory lands outside it, so no caller is blocked
    // there - and the manage flag cannot re-classify that path either way.
    assert.equal(isProtectedCompanyPath(".rteam/../src/app.ts", { workspaceRoot: workspace.root }), false);
    assert.equal(checkProtectedWrite("write", { path: ".rteam/../src/app.ts" }, allow), undefined);
    assert.equal(
      checkProtectedWrite("write", { path: ".rteam/../src/app.ts" }, { workspaceRoot: workspace.root }),
      undefined,
    );

    const outside = join(workspace.root, "outside");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(workspace.root, ".rteam", "out-link"), "dir");
    assert.equal(isProtectedCompanyPath(".rteam/out-link/file.txt", { workspaceRoot: workspace.root }), false);
    assert.equal(checkProtectedWrite("write", { path: ".rteam/out-link/file.txt" }, allow), undefined);

    // A symlink that points *into* the company directory is still recognised as
    // protected, so a non-manage employee cannot use it to reach the company data.
    symlinkSync(join(workspace.root, ".rteam"), join(workspace.root, "company-link"), "dir");
    assert.equal(isProtectedCompanyPath("company-link/company.json", { workspaceRoot: workspace.root }), true);
    assert.equal(
      checkProtectedWrite("write", { path: "company-link/company.json" }, { workspaceRoot: workspace.root })?.block,
      true,
    );
    assert.equal(checkProtectedWrite("write", { path: "company-link/company.json" }, allow), undefined);
    // `assertNotProtectedPath` (used by rteam's own writers) is unchanged.
    assert.throws(() => assertNotProtectedPath("write", ".rteam/company.json", allow));
  } finally {
    workspace.cleanup();
  }
});
