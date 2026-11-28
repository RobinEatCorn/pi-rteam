import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import { deepMerge, writeFileAtomicSync, writeJsonAtomicSync } from "../src/fs-utils.js";

test("exclusive atomic writes never overwrite and leave no temp files", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-atomic-"));
  try {
    const file = join(root, "company.json");
    writeFileAtomicSync(file, "first\n", { overwrite: false });
    assert.throws(
      () => writeFileAtomicSync(file, "second\n", { overwrite: false }),
      (error) => isRteamError(error) && error.code === "ATOMIC_WRITE_FAILED",
    );
    assert.equal(readFileSync(file, "utf8"), "first\n");
    assert.deepEqual(readdirSync(root), ["company.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("atomic JSON writes create parents and end with a newline", () => {
  const root = mkdtempSync(join(tmpdir(), "rteam-atomic-json-"));
  try {
    const file = join(root, "nested", "employee.json");
    writeJsonAtomicSync(file, { a: 1 }, { overwrite: false });
    assert.ok(existsSync(file));
    assert.equal(readFileSync(file, "utf8"), '{\n  "a": 1\n}\n');
    assert.deepEqual(readdirSync(join(root, "nested")), ["employee.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deepMerge replaces arrays and merges plain objects", () => {
  assert.deepEqual(
    deepMerge({ a: { b: 1, c: 2 }, list: [1, 2] }, { a: { c: 3 }, list: [9] }),
    { a: { b: 1, c: 3 }, list: [9] },
  );
});
