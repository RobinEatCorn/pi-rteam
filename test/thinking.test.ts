import assert from "node:assert/strict";
import test from "node:test";
import { isRteamError } from "../src/errors.js";
import {
  THINKING_LEVELS,
  formatConfiguredModel,
  formatConfiguredThinking,
  isThinkingLevel,
  parseThinkingLevel,
  readConfiguredBehavior,
  validateDefaultThinkingLevelSetting,
} from "../src/thinking.js";

test("THINKING_LEVELS matches pi 1.7.0", () => {
  assert.deepEqual([...THINKING_LEVELS], ["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
});

test("parseThinkingLevel accepts every valid level and trims whitespace", () => {
  for (const level of THINKING_LEVELS) {
    assert.equal(parseThinkingLevel(level), level);
  }
  assert.equal(parseThinkingLevel(" high "), "high");
  assert.equal(isThinkingLevel("max"), true);
  assert.equal(isThinkingLevel("MAX"), false);
});

test("parseThinkingLevel rejects invalid and non-string values with INVALID_INPUT", () => {
  for (const value of ["banana", "HIGH", "", 42, true, null, undefined]) {
    assert.throws(
      () => parseThinkingLevel(value),
      (error: unknown) => isRteamError(error) && error.code === "INVALID_INPUT",
    );
  }
  assert.throws(
    () => parseThinkingLevel("banana", "settings.defaultThinkingLevel"),
    /Invalid thinking level "banana"/,
  );
});

test("validateDefaultThinkingLevelSetting accepts null and valid levels only", () => {
  assert.doesNotThrow(() => validateDefaultThinkingLevelSetting(null));
  for (const level of THINKING_LEVELS) {
    assert.doesNotThrow(() => validateDefaultThinkingLevelSetting(level));
  }
  for (const value of ["banana", 3, true, undefined]) {
    assert.throws(
      () => validateDefaultThinkingLevelSetting(value),
      (error: unknown) => isRteamError(error) && error.code === "INVALID_INPUT",
    );
  }
});

test("readConfiguredBehavior derives model/thinking from employee settings", () => {
  assert.deepEqual(readConfiguredBehavior({}), {});
  assert.deepEqual(readConfiguredBehavior({ defaultProvider: "p", defaultModel: "m" }), {
    provider: "p",
    modelId: "m",
    model: "p/m",
  });
  assert.deepEqual(readConfiguredBehavior({ defaultModel: "m" }), { modelId: "m", model: "m" });
  // A provider without a model id is not a usable model spec.
  assert.deepEqual(readConfiguredBehavior({ defaultProvider: "p" }), { provider: "p" });
  assert.deepEqual(readConfiguredBehavior({ defaultThinkingLevel: "max" }), { thinking: "max" });
  // Invalid or empty values are ignored instead of leaking into display output.
  assert.deepEqual(readConfiguredBehavior({ defaultThinkingLevel: "banana" }), {});
  assert.deepEqual(readConfiguredBehavior({ defaultThinkingLevel: 5 }), {});
  assert.deepEqual(readConfiguredBehavior({ defaultProvider: "", defaultModel: "" }), {});
});

test("configured formatting falls back to (not set)", () => {
  assert.equal(formatConfiguredModel({}), "(not set)");
  assert.equal(formatConfiguredModel({ model: "p/m" }), "p/m");
  assert.equal(formatConfiguredThinking({}), "(not set)");
  assert.equal(formatConfiguredThinking({ thinking: "low" }), "low");
});
