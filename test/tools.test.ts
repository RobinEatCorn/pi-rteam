import assert from "node:assert/strict";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import {
  computeToolAllowlist,
  mergeToolConfig,
  resolveSettingsDefaultTools,
  validateToolConfig,
} from "../src/tools.js";

test("defaults match pi and always include rteam", () => {
  const result = computeToolAllowlist({ settings: {} });
  assert.deepEqual(result.tools, ["read", "bash", "edit", "write", "rteam"]);
  assert.equal(result.errors.length, 0);
  assert.ok(result.warnings.some((entry) => entry.code === "rteam-tool-forced"));
});

test("settings plain names replace the default set", () => {
  const result = computeToolAllowlist({
    settings: { defaultTools: ["read", "bash"] },
  });
  assert.deepEqual(result.tools, ["read", "bash", "rteam"]);
});

test("settings modifiers apply in order", () => {
  const diagnostics: Parameters<typeof resolveSettingsDefaultTools>[1] = [];
  const tools = resolveSettingsDefaultTools({ defaultTools: ["-edit", "+grep"] }, diagnostics);
  assert.deepEqual(tools, ["read", "bash", "write", "grep"]);
  assert.equal(diagnostics.length, 0);
});

test("an explicitly empty defaultTools stays empty before rteam is forced", () => {
  const result = computeToolAllowlist({ settings: { defaultTools: [] } });
  assert.deepEqual(result.tools, ["rteam"]);
});

test("employee allow/deny/extensions are applied and deny wins", () => {
  const result = computeToolAllowlist({
    settings: { defaultTools: ["read", "bash", "edit", "write"] },
    employeeTools: {
      allow: ["+ls", "-bash"],
      deny: ["write"],
      extensions: ["rteam"],
    },
  });
  assert.deepEqual(result.tools, ["read", "edit", "rteam", "ls"]);
  assert.ok(result.warnings.some((entry) => entry.code === "tool-conflict"));
});

test("denying rteam is diagnosed and rteam is forcibly re-added", () => {
  const result = computeToolAllowlist({
    settings: {},
    employeeTools: { allow: [], deny: ["rteam"], extensions: ["rteam"] },
  });
  assert.ok(result.tools.includes("rteam"));
  assert.ok(result.warnings.some((entry) => entry.code === "rteam-tool-forced"));
  assert.ok(result.warnings.some((entry) => entry.code === "tool-conflict"));
});

test("unknown tools are warned about but kept", () => {
  const result = computeToolAllowlist({
    settings: { defaultTools: ["read", "magic"] },
  });
  assert.deepEqual(result.tools, ["read", "magic", "rteam"]);
  assert.ok(result.warnings.some((entry) => entry.code === "tool-unknown" && entry.message.includes("magic")));
});

test("declared extension tools are considered known", () => {
  const result = computeToolAllowlist({
    settings: { defaultTools: ["read"] },
    employeeTools: { allow: ["my_tool"], deny: [], extensions: ["my_tool"] },
  });
  assert.deepEqual(result.tools, ["read", "my_tool", "rteam"]);
  assert.equal(result.warnings.some((entry) => entry.code === "tool-unknown"), false);
});

test("invalid settings entries produce errors", () => {
  const result = computeToolAllowlist({
    settings: { defaultTools: ["read,bash"] },
  });
  assert.ok(result.errors.some((entry) => entry.code === "tool-entry-comma"));
});

test("validateToolConfig rejects malformed config", () => {
  assert.throws(
    () => validateToolConfig({ allow: "read", deny: [], extensions: [] }),
    (error) => isRteamError(error) && error.code === "EMPLOYEE_INVALID",
  );
  assert.deepEqual(validateToolConfig({ allow: ["read"], deny: [], extensions: [] }), {
    allow: ["read"],
    deny: [],
    extensions: [],
  });
});

test("mergeToolConfig replaces provided fields and preserves the rest", () => {
  const base = { allow: ["read"], deny: ["bash"], extensions: ["rteam"] };
  assert.deepEqual(mergeToolConfig(base, { deny: ["write"] }), {
    allow: ["read"],
    deny: ["write"],
    extensions: ["rteam"],
  });
});
