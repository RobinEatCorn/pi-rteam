import assert from "node:assert/strict";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import {
  computeToolAllowlist,
  computeTrustedToolPolicy,
  matchesToolPattern,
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

test("matchesToolPattern supports exact names and * globs", () => {
  assert.equal(matchesToolPattern("probe_tool", "probe_tool"), true);
  assert.equal(matchesToolPattern("probe_tool", "probe_tool_2"), false);
  assert.equal(matchesToolPattern("probe_*", "probe_tool"), true);
  assert.equal(matchesToolPattern("probe_*", "probe_"), true);
  assert.equal(matchesToolPattern("probe_*", "x_probe_tool"), false);
  assert.equal(matchesToolPattern("*", "anything"), true);
  assert.equal(matchesToolPattern("web_*", "web_search"), true);
  assert.equal(matchesToolPattern("a*b*c", "axxbyyc"), true);
  assert.equal(matchesToolPattern("a.b", "aXb"), false);
});

test("trusted tool policy is deny-only and forwards exact names plus globs", () => {
  const empty = computeTrustedToolPolicy({ employeeTools: { allow: [], deny: [], extensions: ["rteam"] } });
  assert.deepEqual(empty.excludeTools, []);
  assert.deepEqual(empty.warnings, []);
  assert.equal(empty.protectedRteam, false);

  const denied = computeTrustedToolPolicy({
    employeeTools: { allow: [], deny: ["bash", "probe_*"], extensions: ["rteam"] },
  });
  assert.deepEqual(denied.excludeTools, ["bash", "probe_*"]);
  assert.deepEqual(denied.warnings, []);

  // `+`/`-` prefixes are accepted for compatibility and stripped.
  const prefixed = computeTrustedToolPolicy({ employeeTools: { deny: ["-bash"], extensions: [] } });
  assert.deepEqual(prefixed.excludeTools, ["bash"]);
});

test("trusted mode warns that tools.allow cannot act as a whitelist", () => {
  const policy = computeTrustedToolPolicy({
    employeeTools: { allow: ["read", "probe_tool"], deny: [], extensions: ["rteam"] },
  });
  assert.deepEqual(policy.excludeTools, []);
  assert.equal(policy.warnings.length, 1);
  assert.equal(policy.warnings[0]?.code, "trusted-allow-ignored");
  assert.match(policy.warnings[0]?.message ?? "", /Deny-only semantics/);
});

test("trusted mode protects the required rteam tool from deny entries", () => {
  for (const deny of [["rteam"], ["rte*"], ["*"]]) {
    const policy = computeTrustedToolPolicy({ employeeTools: { deny, extensions: [] } });
    assert.equal(policy.protectedRteam, true, `${deny.join(",")} must be caught`);
    assert.deepEqual(policy.excludeTools, []);
    assert.ok(policy.warnings.some((entry) => entry.code === "tool-rteam-protected"));
  }

  // A deny list that does not touch rteam keeps every entry.
  const policy = computeTrustedToolPolicy({ employeeTools: { deny: ["bash", "probe_*"], extensions: [] } });
  assert.equal(policy.protectedRteam, false);
  assert.deepEqual(policy.excludeTools, ["bash", "probe_*"]);
});

test("trusted mode rejects malformed deny entries", () => {
  const policy = computeTrustedToolPolicy({ employeeTools: { deny: ["a,b"], extensions: [] } });
  assert.equal(policy.errors.length, 1);
  assert.equal(policy.errors[0]?.code, "tool-entry-comma");
});
