import assert from "node:assert/strict";
import test from "node:test";
import {
  DELEGATION_CHAIN_ENV,
  MAX_DELEGATION_DEPTH,
  assertDelegationAllowed,
  delegationPath,
  parseDelegationChain,
  readDelegationPath,
} from "../src/delegation.js";

test("parseDelegationChain accepts valid ancestor lists", () => {
  assert.deepEqual(parseDelegationChain(undefined), { ok: true, ancestors: [], invalid: [] });
  assert.deepEqual(parseDelegationChain(""), { ok: true, ancestors: [], invalid: [] });
  assert.deepEqual(parseDelegationChain("  "), { ok: true, ancestors: [], invalid: [] });
  assert.deepEqual(parseDelegationChain("alice"), { ok: true, ancestors: ["alice"], invalid: [] });
  assert.deepEqual(parseDelegationChain("alice,bob"), { ok: true, ancestors: ["alice", "bob"], invalid: [] });
  assert.deepEqual(parseDelegationChain(" alice , bob "), { ok: true, ancestors: ["alice", "bob"], invalid: [] });
});

test("parseDelegationChain flags damaged entries instead of dropping them", () => {
  for (const raw of ["alice,,bob", ",", "alice,Bob", "../etc", "alice bob", "-x", "alice,9lives"]) {
    const parsed = parseDelegationChain(raw);
    assert.equal(parsed.ok, false, `expected ${JSON.stringify(raw)} to be invalid`);
    assert.ok(parsed.invalid.length > 0);
  }
});

test("readDelegationPath appends the current employee and fails closed on damage", () => {
  assert.deepEqual(readDelegationPath({}, "alice"), ["alice"]);
  assert.deepEqual(readDelegationPath({ [DELEGATION_CHAIN_ENV]: "lead" }, "alice"), ["lead", "alice"]);
  assert.throws(
    () => readDelegationPath({ [DELEGATION_CHAIN_ENV]: "lead,,x" }, "alice"),
    (error: { code?: string }) => error.code === "DELEGATION_CHAIN_INVALID",
  );
});

test("delegationPath keeps ancestor order", () => {
  assert.deepEqual(delegationPath([], "alice"), ["alice"]);
  assert.deepEqual(delegationPath(["lead"], "alice"), ["lead", "alice"]);
  assert.deepEqual(delegationPath(["lead", "alice"], "bob"), ["lead", "alice", "bob"]);
});

test("assertDelegationAllowed rejects cycles back to any employee in the path", () => {
  assert.throws(
    () => assertDelegationAllowed(["alice"], ["alice"]),
    (error: { code?: string }) => error.code === "DELEGATION_CYCLE",
  );
  assert.throws(
    () => assertDelegationAllowed(["lead", "alice"], ["lead"]),
    (error: { code?: string }) => error.code === "DELEGATION_CYCLE",
  );
  // B -> A after A -> B
  assert.throws(
    () => assertDelegationAllowed(["alice", "bob"], ["alice"]),
    (error: { code?: string }) => error.code === "DELEGATION_CYCLE",
  );
  // Unrelated targets are allowed.
  assert.doesNotThrow(() => assertDelegationAllowed(["alice"], ["bob", "carol"]));
});

test("assertDelegationAllowed enforces the 3-employee depth limit", () => {
  assert.equal(MAX_DELEGATION_DEPTH, 3);
  // depth 1 -> 2 and 2 -> 3 are allowed
  assert.doesNotThrow(() => assertDelegationAllowed(["alice"], ["bob"]));
  assert.doesNotThrow(() => assertDelegationAllowed(["alice", "bob"], ["carol"]));
  // depth 3 cannot delegate to a 4th employee
  assert.throws(
    () => assertDelegationAllowed(["alice", "bob", "carol"], ["dave"]),
    (error: { code?: string }) => error.code === "DELEGATION_DEPTH_EXCEEDED",
  );
  // A cycle at the depth limit reports the depth problem, not a silent pass.
  assert.throws(
    () => assertDelegationAllowed(["alice", "bob", "carol"], ["alice"]),
    (error: { code?: string }) => error.code === "DELEGATION_DEPTH_EXCEEDED",
  );
});
