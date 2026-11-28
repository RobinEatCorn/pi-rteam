import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { findCompanyRoot, initCompany, loadCompany } from "../src/company.js";
import { isRteamError } from "../src/errors.js";
import { makeWorkspace, readJson } from "./helpers.js";

test("initCompany creates company.json and employees/", () => {
  const workspace = makeWorkspace();
  try {
    const company = loadCompany(workspace.root);
    assert.equal(company.schemaVersion, 1);
    assert.equal(company.createdAt, "2026-01-02T03:04:05.000Z");
    assert.ok(existsSync(join(workspace.root, ".rteam", "employees")));
    assert.deepEqual(readJson(join(workspace.root, ".rteam", "company.json")), company);
  } finally {
    workspace.cleanup();
  }
});

test("initCompany refuses an initialized company and leaves it intact", () => {
  const workspace = makeWorkspace();
  try {
    assert.throws(
      () => initCompany({ workspaceRoot: workspace.root }),
      (error) => isRteamError(error) && error.code === "COMPANY_ALREADY_INITIALIZED",
    );
    assert.equal(loadCompany(workspace.root).schemaVersion, 1);
  } finally {
    workspace.cleanup();
  }
});

test("findCompanyRoot discovers from nested directories", () => {
  const workspace = makeWorkspace();
  try {
    const nested = join(workspace.root, "a", "b");
    mkdirSync(nested, { recursive: true });
    assert.equal(findCompanyRoot(nested).workspaceRoot, workspace.root);
  } finally {
    workspace.cleanup();
  }
});

test("findCompanyRoot reports a missing company clearly", () => {
  const workspace = makeWorkspace();
  try {
    const nested = join(workspace.root, "a");
    mkdirSync(nested, { recursive: true });
    // Remove the company file; the directory now looks like a broken init.
    rmSync(join(workspace.root, ".rteam", "company.json"));
    assert.throws(
      () => findCompanyRoot(nested),
      (error) => isRteamError(error) && error.code === "COMPANY_NOT_INITIALIZED",
    );
  } finally {
    workspace.cleanup();
  }
});

test("initCompany accepts an empty .rteam directory but rejects an uninitialized non-empty one", () => {
  const workspace = makeWorkspace();
  try {
    // This workspace is already initialized by the helper; make a separate one.
    const root = join(workspace.root, "fresh");
    mkdirSync(join(root, ".rteam"), { recursive: true });
    const result = initCompany({ workspaceRoot: root });
    assert.equal(result.created, true);

    const broken = join(workspace.root, "broken");
    mkdirSync(join(broken, ".rteam"), { recursive: true });
    writeFileSync(join(broken, ".rteam", "junk.txt"), "junk", "utf8");
    assert.throws(
      () => initCompany({ workspaceRoot: broken }),
      (error) => isRteamError(error) && error.code === "COMPANY_NOT_INITIALIZED",
    );
  } finally {
    workspace.cleanup();
  }
});

test("initCompany leaves no temporary files beside company.json", () => {
  const workspace = makeWorkspace();
  try {
    const files = readdirSync(join(workspace.root, ".rteam"));
    assert.deepEqual(files.sort(), ["company.json", "employees"]);
  } finally {
    workspace.cleanup();
  }
});
