import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import { createEmployeeLock } from "../src/lock.js";
import { delegateEmployee, delegateMany } from "../src/runtime.js";
import { makeWorkspace, recruitTestEmployee } from "./helpers.js";
const FAKE_PI = resolve("test/fixtures/fake-pi.mjs");

import {
  DelegateProgressReducer,
  DelegateProgressRegistry,
  delegationSlot,
  MAX_PROGRESS_TARGETS,
  PROGRESS_LINE_LIMIT,
  PROGRESS_TEXT_LIMIT,
  PROGRESS_WIDGET_MAX_LINES,
  describeTargetSummary,
  describeToolActivity,
  describeTextLine,
  formatClock,
  progressElapsedMs,
  PROGRESS_STATUS_KEY_PREFIX,
  PROGRESS_WIDGET_KEY_PREFIX,
  createProgressReporter,
  describeTargetProgress,
  formatProgressStatus,
  formatProgressWidget,
  sanitizeProgressText,
  summarizeToolCall,
  tailProgressText,
  type DelegateProgressUi,
  type TargetProgress,
} from "../src/progress.js";

function textEvent(kind: string, extra: Record<string, unknown> = {}) {
  return { type: "message_update", assistantMessageEvent: { type: kind, contentIndex: 0, ...extra } };
}

function reducerFor(target = "alice", generation = 1) {
  return new DelegateProgressReducer(target, { generation, now: () => 1000 });
}

const CLOCK = 1000;

function snapshot(target: string, phase: TargetProgress["phase"], extra: Partial<TargetProgress> = {}): TargetProgress {
  return {
    target,
    phase,
    generation: 1,
    text: "",
    startedAt: CLOCK,
    steps: 0,
    tools: 0,
    updatedAt: CLOCK,
    revision: 1,
    ...extra,
  };
}

/** Deterministic timer doubles: no wall clock, no unhandled timers. */
function fakeTimers() {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    schedule(run: () => void): number {
      const id = nextId++;
      pending.set(id, run);
      return id;
    },
    cancel(handle: unknown): void {
      pending.delete(handle as number);
    },
    tick(): number {
      const runs = [...pending.values()];
      pending.clear();
      for (const run of runs) run();
      return runs.length;
    },
    get size(): number {
      return pending.size;
    },
  };
}

function recordingUi() {
  const widgets: Array<{ key: string; lines: string[] | undefined }> = [];
  const statuses: Array<{ key: string; text: string | undefined }> = [];
  const ui: DelegateProgressUi & { widgets: typeof widgets; statuses: typeof statuses } = {
    widgets,
    statuses,
    setWidget(key, lines) {
      widgets.push({ key, lines: lines === undefined ? undefined : [...lines] });
    },
    setStatus(key, text) {
      statuses.push({ key, text });
    },
  };
  return ui;
}

// ---------------------------------------------------------------- reducer

test("message_update deltas accumulate per contentIndex and message_end replaces them", () => {
  const reducer = reducerFor();
  reducer.reduce({ type: "message_start", message: { role: "assistant", content: [] } });
  reducer.reduce(textEvent("text_start"));
  reducer.reduce(textEvent("text_delta", { delta: "Reading " }));
  reducer.reduce(textEvent("text_delta", { delta: "the parser" }));
  assert.equal(reducer.snapshot().text, "Reading the parser");
  assert.equal(reducer.snapshot().phase, "assistant");

  // A second block accumulates independently and is rendered after the first.
  reducer.reduce(textEvent("text_delta", { contentIndex: 1, delta: "then tests" }));
  assert.equal(reducer.snapshot().text, "Reading the parser then tests");

  // message_end is authoritative: it replaces whatever the deltas produced.
  reducer.reduce({
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text: "Authoritative answer" }] },
  });
  assert.equal(reducer.snapshot().text, "Authoritative answer");
});

test("text_end replaces the accumulated block and thinking deltas never surface reasoning", () => {
  const reducer = reducerFor();
  reducer.reduce(textEvent("text_delta", { delta: "par" }));
  reducer.reduce(textEvent("text_end", { content: "partial answer" }));
  assert.equal(reducer.snapshot().text, "partial answer");

  reducer.reduce(textEvent("thinking_start"));
  assert.equal(reducer.snapshot().phase, "thinking");
  reducer.reduce(textEvent("thinking_delta", { delta: "SECRET-REASONING" }));
  reducer.reduce(textEvent("thinking_end", { content: "SECRET-REASONING" }));
  const snap = reducer.snapshot();
  assert.equal(snap.phase, "thinking");
  assert.equal(snap.text, "partial answer", "reasoning must never be buffered as progress text");
  assert.equal(describeTargetProgress(snap).includes("SECRET"), false);
});

test("tool start/end drive the phase, and the display priority is tool > result > text > phase", () => {
  const reducer = reducerFor();
  reducer.reduce(textEvent("text_delta", { delta: "Let me look" }));
  reducer.reduce({
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "bash",
    args: { command: "echo TOPSECRET" },
  });
  // A running tool wins over the assistant text and never shows the command.
  assert.equal(describeTargetProgress(reducer.snapshot()), "tool: bash");

  reducer.reduce({
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "bash",
    result: { stdout: "TOPSECRET" },
    isError: false,
    durationMs: 12,
  });
  assert.equal(describeTargetProgress(reducer.snapshot()), "tool: bash ok (12ms)");

  reducer.reduce({
    type: "tool_execution_start",
    toolCallId: "call-2",
    toolName: "read",
    args: { path: "/home/user/secret-project/src/parser.ts" },
  });
  // Only the last two path segments: the home directory and project are dropped.
  assert.equal(describeTargetProgress(reducer.snapshot()), "tool: read src/parser.ts");

  // Without any tool activity the latest assistant text is shown, then the phase.
  const plain = reducerFor();
  plain.reduce(textEvent("text_delta", { delta: "Checking tests" }));
  assert.equal(describeTargetProgress(plain.snapshot()), '"Checking tests"');
  const queued = reducerFor();
  assert.equal(describeTargetProgress(queued.snapshot()), "queued");
});

test("terminal phases outrank stale tool results and are labelled with a code", () => {
  const done = reducerFor();
  done.reduce({ type: "tool_execution_end", toolName: "bash", isError: false });
  done.setPhase("done");
  assert.equal(describeTargetProgress(done.snapshot()), "done");

  const failed = reducerFor();
  failed.reduce({ type: "tool_execution_end", toolName: "bash", isError: true });
  failed.setPhase("failed", { code: "RPC_TIMEOUT" });
  assert.equal(describeTargetProgress(failed.snapshot()), "failed [RPC_TIMEOUT]");

  assert.equal(describeTargetProgress(snapshot("alice", "aborted")), "aborted");
});

test("compaction marks the phase and a restart clears buffered text", () => {
  const reducer = reducerFor();
  reducer.reduce(textEvent("text_delta", { delta: "old generation text" }));
  reducer.reduce({ type: "compaction_start", reason: "threshold" });
  assert.equal(reducer.snapshot().phase, "compacting");
  reducer.reduce({ type: "compaction_end", reason: "threshold", result: {}, willRetry: false });
  assert.equal(reducer.snapshot().phase, "compacting");

  reducer.reset({ generation: 2 });
  reducer.setPhase("restarting", { generation: 2 });
  const snap = reducer.snapshot();
  assert.equal(snap.text, "", "the previous generation's text must not survive");
  assert.equal(snap.generation, 2);
  assert.equal(describeTargetProgress(snap), "restarting (generation 2)");
});

test("agent_settled and agent_start map to settling/thinking", () => {
  const reducer = reducerFor();
  reducer.reduce({ type: "agent_start" });
  assert.equal(reducer.snapshot().phase, "thinking");
  reducer.reduce({ type: "agent_settled" });
  assert.equal(reducer.snapshot().phase, "settling");
  // Unrelated events never change anything.
  const before = reducer.snapshot();
  reducer.reduce({ type: "turn_start" });
  assert.deepEqual(reducer.snapshot(), before);
});

test("progress text is single-line, control-character free, redacted and truncated", () => {
  const messy = "line one\nline two\t\u001b[31mred\u001b[0m \u0007 bell  spaced";
  const clean = sanitizeProgressText(messy);
  assert.equal(clean.includes("\n"), false);
  assert.equal(clean.includes("\t"), false);
  assert.equal(clean.includes("\u001b"), false);
  assert.equal(clean, "line one line two red bell spaced");

  assert.equal(sanitizeProgressText("token sk-abcdefghijklmnop done").includes("abcdefghijklmnop"), false);
  assert.equal(sanitizeProgressText("password=hunter2").includes("hunter2"), false);
  assert.equal(sanitizeProgressText("Bearer abcdefghijkl").includes("abcdefghijkl"), false);

  const long = sanitizeProgressText("x".repeat(400));
  assert.equal(Array.from(long).length, PROGRESS_LINE_LIMIT);
  assert.equal(long.endsWith("…"), true);

  // The assistant tail keeps the newest characters, not the oldest.
  const tail = tailProgressText(`${"a".repeat(300)}NEWEST`, 20);
  assert.equal(tail.endsWith("NEWEST"), true);
  assert.equal(Array.from(tail).length, 20);
  assert.equal(tail.startsWith("…"), true);
});

test("tool argument summaries are whitelisted and never include a command line", () => {
  assert.equal(summarizeToolCall("bash", { command: "export TOKEN=sk-live-1234567890" }), undefined);
  assert.equal(summarizeToolCall("read", { path: "/home/u/proj/src/a.ts" }), "src/a.ts");
  assert.equal(summarizeToolCall("edit", { file_path: "/home/u/proj/b.ts" }), "proj/b.ts");
  assert.equal(summarizeToolCall("grep", { pattern: "TODO" }), "TODO");
  assert.equal(summarizeToolCall("rteam", { action: "delegate", target: "bob" }), "delegate bob");
  assert.equal(summarizeToolCall("unknown-tool", { secret: "x" }), undefined);
  assert.equal(summarizeToolCall("read", {}), undefined);
});

// ---------------------------------------------------------------- formatting

test("the widget caps at ten lines, five targets and adds +N more", () => {
  const targets = Array.from({ length: 7 }, (_, index) =>
    snapshot(`t${index}`, "tool", { activeTool: { name: "bash", startedAt: CLOCK } }),
  );
  const lines = formatProgressWidget(targets, { now: CLOCK });
  assert.equal(lines.length, 1 + MAX_PROGRESS_TARGETS + 1);
  assert.equal(lines.length <= PROGRESS_WIDGET_MAX_LINES, true);
  assert.match(lines[0] ?? "", /^rteam delegate · 7 targets · 00:00$/);
  // Zero counters are omitted; the running tool keeps its own duration.
  assert.match(lines[1] ?? "", /t0 +running · gen 1 · 00:00 · > bash \(00:00\)/);
  assert.equal(lines[MAX_PROGRESS_TARGETS + 1], "  +2 more");
  // Every row is a single, width-limited line (no text rows in compact mode).
  for (const line of lines) {
    assert.equal(line.includes("\n"), false);
    assert.ok(Array.from(line).length <= PROGRESS_LINE_LIMIT, line);
  }
  // The cap is enforced even if a caller asks for more.
  assert.equal(formatProgressWidget(targets, { maxLines: 99 }).length, lines.length);
  assert.equal(formatProgressWidget(targets, { maxLines: 3 }).length, 3);
});

test("duplicate targets keep separate rows instead of collapsing", () => {
  const timers = fakeTimers();
  const ui = recordingUi();
  const registry = new DelegateProgressRegistry({
    mode: "tui",
    ui,
    toolCallId: "call-dup",
    tickMs: 0,
    now: () => CLOCK,
    schedule: (run) => timers.schedule(run),
    cancel: (handle) => timers.cancel(handle),
  });
  registry.begin(["bob", "bob"]);
  const seeded = ui.widgets.at(-1)?.lines ?? [];
  assert.equal(seeded.length, 3, "two rows for the same employee");
  assert.match(seeded[1] ?? "", /bob · queued · gen 1 · 00:00/);
  assert.match(seeded[2] ?? "", /bob #2 · queued · gen 1 · 00:00/);

  // The first delegation runs while the second is still queued.
  registry.update(
    snapshot("bob", "tool", {
      slot: delegationSlot(0, "bob"),
      activeTool: { name: "bash", startedAt: CLOCK },
    }),
  );
  const rows = ui.widgets.at(-1)?.lines ?? [];
  assert.match(rows[1] ?? "", /bob · running · gen 1 · 00:00/);
  assert.match(rows[2] ?? "", /^  > bash \(00:00\)$/);
  assert.match(rows[3] ?? "", /bob #2 · queued/);
});

test("the footer names each target and totals the wall clock", () => {
  const status = formatProgressStatus(
    [
      snapshot("a", "tool", { activeTool: { name: "bash" } }),
      snapshot("b", "queued"),
      snapshot("c", "done"),
    ],
    CLOCK,
  );
  assert.equal(status, "rteam: 3 delegates · 00:00 · a running, b queued, c done");
  assert.equal(formatProgressStatus([]), "rteam: delegate starting…");
  assert.equal(status.includes("\n"), false);

  const many = Array.from({ length: 5 }, (_, index) => snapshot(`t${index}`, "queued"));
  assert.equal(formatProgressStatus(many, CLOCK), "rteam: 5 delegates · 00:00 · t0 queued, t1 queued, t2 queued, +2 more");
});

// ---------------------------------------------------------------- registry

test("the registry renders nothing outside the TUI", () => {
  for (const mode of ["rpc", "json", "print"]) {
    const ui = recordingUi();
    const registry = new DelegateProgressRegistry({ mode, ui, toolCallId: "call-1" });
    assert.equal(registry.enabled, false);
    registry.begin(["alice"]);
    registry.update(snapshot("alice", "tool", { activeTool: { name: "bash" } }));
    registry.end();
    assert.equal(ui.widgets.length, 0, `${mode} must not call setWidget`);
    assert.equal(ui.statuses.length, 0, `${mode} must not call setStatus`);
  }
});

test("the registry paints immediately, coalesces text updates and flushes phase changes", () => {
  const timers = fakeTimers();
  const ui = recordingUi();
  const registry = new DelegateProgressRegistry({
    mode: "tui",
    ui,
    toolCallId: "call-42",
    tickMs: 0,
    now: () => CLOCK,
    schedule: (run) => timers.schedule(run),
    cancel: (handle) => timers.cancel(handle),
  });
  assert.equal(registry.enabled, true);
  registry.begin(["alice", "bob"]);
  assert.equal(ui.widgets.length, 1);
  const first = ui.widgets[0]?.lines ?? [];
  assert.equal(first.length, 3, "header + one row per target");
  assert.match(first[1] ?? "", /alice · queued · gen 1 · 00:00/);
  assert.match(first[2] ?? "", /bob · queued · gen 1 · 00:00/);
  assert.equal(ui.statuses[0]?.key, `${PROGRESS_STATUS_KEY_PREFIX}:call-42`);
  assert.equal(ui.widgets[0]?.key, `${PROGRESS_WIDGET_KEY_PREFIX}:call-42`);

  // queued → assistant is a phase change, so the first update paints at once.
  registry.update(snapshot("alice", "assistant", { text: "Reading" }));
  assert.equal(ui.widgets.length, 2);
  assert.match(ui.widgets[1]?.lines?.[1] ?? "", /alice · running · gen 1 · 00:00/);
  assert.match(ui.widgets[1]?.lines?.[2] ?? "", /^  "Reading"$/);

  // Within one phase, token-level updates are throttled into a single timer.
  registry.update(snapshot("alice", "assistant", { text: "Reading more" }));
  registry.update(snapshot("alice", "assistant", { text: "Reading more files" }));
  assert.equal(ui.widgets.length, 2, "no repaint before the throttle window");
  assert.equal(timers.size, 1, "bursts collapse into a single timer");
  timers.tick();
  assert.equal(ui.widgets.length, 3);
  assert.match(ui.widgets[2]?.lines?.[2] ?? "", /^  "Reading more files"$/);

  // A phase change (tool start) repaints immediately, and the tool row is added
  // while the assistant text stays visible.
  registry.update(snapshot("alice", "tool", { text: "Reading more files", activeTool: { name: "bash" } }));
  assert.equal(ui.widgets.length, 4);
  assert.match(ui.widgets[3]?.lines?.[1] ?? "", /alice · running/);
  assert.match(ui.widgets[3]?.lines?.[2] ?? "", /^  > bash/);
  assert.match(ui.widgets[3]?.lines?.[3] ?? "", /^  "Reading more files"$/);
  assert.equal(timers.size, 0);
});

test("the registry skips repaints when nothing changed and clears on end", () => {
  const timers = fakeTimers();
  const ui = recordingUi();
  const registry = new DelegateProgressRegistry({
    mode: "tui",
    ui,
    toolCallId: "call-7",
    tickMs: 0,
    now: () => CLOCK,
    schedule: (run) => timers.schedule(run),
    cancel: (handle) => timers.cancel(handle),
  });
  registry.begin(["alice"]);
  assert.equal(ui.widgets.length, 1);
  // Same phase → throttled; after the window the content is identical, so the
  // repaint is skipped entirely.
  registry.update(snapshot("alice", "queued"));
  assert.equal(timers.size, 1);
  timers.tick();
  assert.equal(ui.widgets.length, 1, "identical content is not repainted");

  registry.update(snapshot("alice", "assistant", { text: "x" }));
  assert.equal(ui.widgets.length, 2);
  registry.end();
  assert.equal(timers.size, 0, "end() cancels the pending repaint");
  assert.equal(ui.widgets.at(-1)?.lines, undefined, "end() clears the widget");
  assert.equal(ui.statuses.at(-1)?.text, undefined, "end() clears the footer");
  registry.end();
  assert.equal(ui.widgets.at(-1)?.lines, undefined, "end() is idempotent");
});

test("two concurrent tool calls use distinct widget keys", () => {
  const ui = recordingUi();
  const one = new DelegateProgressRegistry({ mode: "tui", ui, toolCallId: "call-a" });
  const two = new DelegateProgressRegistry({ mode: "tui", ui, toolCallId: "call-b" });
  one.begin(["alice"]);
  two.begin(["bob"]);
  one.end();
  assert.notEqual(one.widgetKey, two.widgetKey);
  const keys = new Set(ui.widgets.map((entry) => entry.key));
  assert.deepEqual([...keys].sort(), [one.widgetKey, two.widgetKey].sort());
  assert.equal(
    ui.widgets.some((entry) => entry.key === two.widgetKey && entry.lines !== undefined),
    true,
    "ending one call must not clear another call's panel",
  );
});

test("a throwing TUI disables progress instead of breaking the call", () => {
  const calls: Array<string[] | undefined> = [];
  const registry = new DelegateProgressRegistry({
    mode: "tui",
    ui: {
      setWidget(_key, lines) {
        calls.push(lines === undefined ? undefined : [...lines]);
        throw new Error("tui exploded");
      },
    },
    toolCallId: "call-boom",
  });
  assert.equal(registry.enabled, true);
  assert.doesNotThrow(() => registry.begin(["alice"]));
  assert.equal(registry.enabled, false, "a failed paint disables the panel");
  assert.doesNotThrow(() => registry.update(snapshot("alice", "tool", { activeTool: { name: "bash" } })));
  assert.doesNotThrow(() => registry.end());
  // The only calls after the failure are clears, never a new paint.
  const afterFailure = calls.slice(1);
  assert.ok(afterFailure.length > 0, "a clear is still attempted");
  for (const entry of afterFailure) assert.equal(entry, undefined, "no repaint after a UI failure");
});

test("a panel that painted successfully is still cleared when the UI starts throwing", () => {
  const calls: Array<string[] | undefined> = [];
  const painted: string[][] = [];
  let throwOn = 2;
  const registry = new DelegateProgressRegistry({
    mode: "tui",
    ui: {
      setWidget(_key, lines) {
        const record = lines === undefined ? undefined : [...lines];
        calls.push(record);
        if (calls.length === throwOn) throw new Error("tui exploded on repaint");
        if (record !== undefined) painted.push(record);
      },
      setStatus() {
        // Never breaks; the widget is the fragile one.
      },
    },
    toolCallId: "call-late-boom",
  });
  registry.begin(["alice"]);
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0], undefined, "the first paint succeeded");

  // Phase change -> immediate repaint -> throws.
  registry.update(snapshot("alice", "tool", { activeTool: { name: "bash" } }));
  assert.equal(registry.enabled, false);
  assert.equal(calls.at(-1), undefined, "the failure triggers a best-effort clear");

  registry.end();
  assert.equal(calls.at(-1), undefined, "end() clears again instead of leaving a stale panel");
  assert.equal(painted.length, 1, "no successful paint ever follows the failure");
});

test("a throwing progress callback never reaches the delegate", () => {
  const seen: TargetProgress[] = [];
  const reporter = createProgressReporter("alice", {
    generation: 2,
    onProgress(progress) {
      seen.push(progress);
      throw new Error("reporter exploded");
    },
  });
  assert.doesNotThrow(() => reporter.setPhase("starting"));
  assert.doesNotThrow(() => reporter.reduce(textEvent("text_delta", { delta: "hi" })));
  assert.doesNotThrow(() => reporter.reset({ generation: 3 }));
  assert.equal(seen.length, 3);
  assert.equal(seen[1]?.text, "hi");
  assert.equal(seen[2]?.generation, 3);
});

// ---------------------------------------------------------------- runtime wiring

test("delegateEmployee forwards target-tagged progress and keeps the result unchanged", async () => {
  const workspace = makeWorkspace("rteam-progress-runtime-");
  try {
    recruitTestEmployee(workspace, "alice");
    const seen: TargetProgress[] = [];
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "inspect the parser", from: "human" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: {
          FAKE_PI_PROGRESS: "stream",
          FAKE_PI_PROGRESS_STEP: "5",
          FAKE_PI_PROGRESS_TURNS: "2",
          FAKE_PI_REPLY: "FINAL-TEXT",
        },
        timeoutMs: 60_000,
        onProgress: (progress) => seen.push(progress),
      },
    );

    // The final result is exactly what it always was: no progress in it.
    assert.equal(result.text, "FINAL-TEXT");
    assert.deepEqual(result.uiWarnings, []);
    assert.equal(JSON.stringify(result).includes("rteam delegate ·"), false);
    assert.equal(JSON.stringify(result).includes("tool: bash"), false);

    const phases = seen.map((entry) => entry.phase);
    assert.ok(phases.includes("assistant"), phases.join(","));
    assert.ok(phases.includes("tool"), phases.join(","));
    assert.ok(phases.includes("tool_result"), phases.join(","));
    assert.equal(phases.at(-1), "done");
    assert.equal(phases.includes("starting"), true);
    for (const entry of seen) assert.equal(entry.target, "alice");

    const texts = seen.map((entry) => entry.text).join(" | ");
    assert.ok(texts.includes("Working"), texts);
    assert.ok(texts.includes("FINAL-TEXT"), texts);

    // Real RPC events drive the rich counters too: one assistant message per
    // step, one tool_execution_start per tool, and the last snapshot is the
    // finished target (elapsed frozen, no active tool left).
    const final = seen.at(-1);
    assert.ok(final !== undefined);
    assert.equal(final.steps, 2, `steps=${final.steps}`);
    assert.equal(final.tools, 2, `tools=${final.tools}`);
    assert.equal(final.activeTool, undefined);
    assert.equal(final.text, "FINAL-TEXT");
    assert.equal(typeof final.startedAt, "number");
    assert.equal(typeof final.endedAt, "number");
    assert.equal(final.endedAt !== undefined && final.endedAt >= final.startedAt, true);
    // The counters only ever grow and every snapshot carries them.
    for (const entry of seen) {
      assert.equal(Number.isInteger(entry.steps), true);
      assert.equal(Number.isInteger(entry.tools), true);
    }
    const widget = formatProgressWidget([final], { now: (final.endedAt ?? 0) + 1000 });
    assert.match(widget[1] ?? "", /alice · done · gen 1 · \d\d:\d\d · step 2 · tools 2$/);
    assert.equal(widget[2], '  "FINAL-TEXT"', "the final answer stays visible for a single target");
    // Raw tool args / results must never reach the progress channel.
    assert.equal(texts.includes("TOPSECRET"), false, texts);
    assert.equal(
      seen.some((entry) => entry.activeTool !== undefined && entry.activeTool.summary !== undefined),
      false,
      "bash arguments are never summarised",
    );
  } finally {
    workspace.cleanup();
  }
});

test("a throwing progress callback cannot change the delegate result", async () => {
  const workspace = makeWorkspace("rteam-progress-throws-");
  try {
    recruitTestEmployee(workspace, "alice");
    let calls = 0;
    const result = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "go", from: "human" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: { FAKE_PI_PROGRESS: "text", FAKE_PI_PROGRESS_STEP: "5", FAKE_PI_REPLY: "STILL-FINE" },
        timeoutMs: 60_000,
        onProgress: () => {
          calls += 1;
          throw new Error("progress exploded");
        },
      },
    );
    assert.ok(calls > 0, "the callback did run");
    assert.equal(result.text, "STILL-FINE");
    assert.equal(result.aborted, false);
    assert.deepEqual(result.uiWarnings, []);
  } finally {
    workspace.cleanup();
  }
});

test("an aborted delegation reports the aborted phase and still throws", async () => {
  const workspace = makeWorkspace("rteam-progress-abort-");
  // Hold the employee lock so the delegation parks in the queue; aborting while
  // queued exercises the same failure classification as an abort mid-run.
  const holder = createEmployeeLock(join(workspace.root, ".rteam"), "alice", { pollMs: 5 });
  const held = await holder.acquire();
  try {
    recruitTestEmployee(workspace, "alice");
    const controller = new AbortController();
    const seen: TargetProgress[] = [];
    // onWait fires after 500ms of queueing; abort a little later so the
    // `queued` phase is observed before the failure.
    setTimeout(() => controller.abort(), 700);
    const failure = await delegateEmployee(
      workspace.root,
      "alice",
      { task: "long job", from: "human" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: {},
        timeoutMs: 30_000,
        signal: controller.signal,
        onProgress: (progress) => seen.push(progress),
      },
    ).then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    assert.equal((failure as { error?: { code?: string } }).error?.code, "TASK_ABORTED");
    assert.equal(seen.at(-1)?.phase, "aborted");
    assert.equal(seen.at(-1)?.target, "alice");
    assert.equal(seen.some((entry) => entry.phase === "queued"), true, "the queue phase is reported");
  } finally {
    await held.release();
    workspace.cleanup();
  }
});

test("a registry that never painted emits nothing on end (non-delegate actions)", () => {
  const ui = recordingUi();
  const registry = new DelegateProgressRegistry({ mode: "tui", ui, toolCallId: "call-list" });
  registry.end();
  assert.equal(ui.widgets.length, 0, "list/show/consult never touch the widget");
  assert.equal(ui.statuses.length, 0);
});

test("delegateMany gives duplicate targets distinct progress slots", async () => {
  const workspace = makeWorkspace("rteam-progress-dup-");
  try {
    recruitTestEmployee(workspace, "alice");
    const seen: TargetProgress[] = [];
    const results = await delegateMany(
      workspace.root,
      ["alice", "alice"],
      { task: "twice", from: "human" },
      {
        piCommand: [process.execPath, FAKE_PI],
        env: { FAKE_PI_PROGRESS: "text", FAKE_PI_PROGRESS_STEP: "3", FAKE_PI_REPLY: "OK" },
        timeoutMs: 60_000,
        onProgress: (progress) => seen.push(progress),
      },
    );
    assert.equal(results.length, 2);
    for (const entry of results) assert.equal(entry.error, undefined, entry.error);
    const slots = [...new Set(seen.map((entry) => entry.slot))].sort();
    assert.deepEqual(slots, [delegationSlot(0, "alice"), delegationSlot(1, "alice")]);
    for (const slot of slots) {
      assert.equal(
        seen.filter((entry) => entry.slot === slot && entry.phase === "done").length,
        1,
        `${slot} finished exactly once`,
      );
    }
  } finally {
    workspace.cleanup();
  }
});

// ---------------------------------------------------------------- review fixes

test("malicious target names and tool names cannot break the TUI", () => {
  const evilTarget = "bob\n\u001b[31mRED\u0007";
  const evilTool = "ba\u001b[2Jsh\nrm";
  const reducer = new DelegateProgressReducer(evilTarget, { now: () => 1000 });
  reducer.reduce({ type: "tool_execution_start", toolCallId: "c1", toolName: evilTool, args: { command: "x" } });
  const snap = reducer.snapshot();
  // The snapshot itself is already clean, so no consumer can leak it.
  assert.equal(snap.activeTool?.name?.includes("\u001b"), false, "tool name is sanitized at the source");
  assert.equal(snap.activeTool?.name?.includes("\n"), false);
  const line = describeTargetProgress(snap);
  assert.equal(line, "tool: ba sh rm");

  const widget = formatProgressWidget([snap]);
  for (const row of widget) {
    assert.equal(row.includes("\n"), false, "one physical line per row");
    assert.equal(row.includes("\u001b"), false, "no ANSI escapes");
    assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(row), false, "no control characters");
  }
  assert.equal(widget[1]?.includes("bob RED"), true);
  assert.equal(widget[1], truncateRow(widget[1] as string));

  // A failed code and a last tool name are sanitized too.
  const failed = new DelegateProgressReducer("bob", { now: () => 1000 });
  failed.reduce({ type: "tool_execution_end", toolName: "x\ny", isError: true });
  assert.equal(describeTargetProgress(failed.snapshot()), "tool: x y error");
  failed.setPhase("failed", { code: "BAD\n\u001b[31mCODE" });
  assert.equal(describeTargetProgress(failed.snapshot()), "failed [BAD CODE]");
});

function truncateRow(row: string): string {
  const chars = Array.from(row);
  return chars.length <= 120 ? row : `${chars.slice(0, 119).join("")}…`;
}

test("a terminal phase outranks a tool that is still marked as running", () => {
  const reducer = reducerFor();
  reducer.reduce({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "sleep 900" } });
  assert.equal(describeTargetProgress(reducer.snapshot()), "tool: bash");

  // Timeout / abort while the tool is running: the outcome wins, and the
  // snapshot no longer claims a tool is active.
  reducer.setPhase("failed", { code: "RPC_TIMEOUT" });
  assert.equal(reducer.snapshot().activeTool, undefined);
  assert.equal(describeTargetProgress(reducer.snapshot()), "failed [RPC_TIMEOUT]");

  const aborted = reducerFor();
  aborted.reduce({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: {} });
  aborted.setPhase("aborted");
  assert.equal(aborted.snapshot().activeTool, undefined);
  assert.equal(describeTargetProgress(aborted.snapshot()), "aborted");

  // A snapshot produced elsewhere (e.g. a stub) is still displayed correctly.
  const stale = { ...snapshot("alice", "failed", { code: "TASK_FAILED" }), activeTool: { name: "bash" } };
  assert.equal(describeTargetProgress(stale), "failed [TASK_FAILED]");
});

test("message_start for non-assistant messages does not wipe the assistant text", () => {
  const reducer = reducerFor();
  reducer.reduce(textEvent("text_delta", { delta: "assistant answer" }));
  assert.equal(reducer.snapshot().text, "assistant answer");

  for (const role of ["user", "toolResult", "custom", "system"]) {
    reducer.reduce({ type: "message_start", message: { role, content: [] } });
    assert.equal(reducer.snapshot().text, "assistant answer", `${role} must not clear the text`);
  }

  // A new assistant message does start from an empty buffer.
  reducer.reduce({ type: "message_start", message: { role: "assistant", content: [] } });
  assert.equal(reducer.snapshot().text, "");
});

// ---------------------------------------------------------------- rich layout

/** A clock tests can advance by hand (drives ticker assertions). */
function manualClock(start = CLOCK) {
  let current = start;
  return {
    now: () => current,
    advance(ms: number): void {
      current += ms;
    },
  };
}

const LONG_TEXT =
  "I read src/parser.ts, then src/tokenizer.ts, and the bug is in the re-entrancy guard: " +
  "`parseExpression()` calls itself after the operator loop resets `this.pos`, so a nested " +
  "group can consume the closing paren twice. Fix: snapshot `pos` before descending and " +
  "restore it on failure. I also added a regression test and ran the suite 3 times; " +
  "everything is green, and here is the summary of the three files I changed: " +
  "src/parser.ts (+12/-4), src/tokenizer.ts (+2/-1), test/parser.test.ts (+31). " +
  "Nothing else changed, no dependency was added, and the public API of the parser module is " +
  "byte-for-byte identical, so no downstream package needs to be rebuilt for this fix.";

test("single target: summary, tool row and the complete assistant text", () => {
  const clock = manualClock();
  const reducer = new DelegateProgressReducer("bob", { now: clock.now });
  reducer.reduce({ type: "message_start", message: { role: "assistant", content: [] } });
  reducer.reduce(textEvent("text_delta", { delta: LONG_TEXT }));
  reducer.reduce({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "/home/u/proj/src/parser.ts" } });
  clock.advance(42_000);
  reducer.reduce({ type: "tool_execution_end", toolCallId: "c1", toolName: "read", isError: false, durationMs: 42_000 });
  reducer.reduce({ type: "tool_execution_start", toolCallId: "c2", toolName: "bash", args: { command: "npm test" } });
  clock.advance(7_000);

  const snap = reducer.snapshot();
  assert.ok(LONG_TEXT.length > 500, "the fixture must be long enough to catch the old 100-char cut");
  assert.equal(snap.steps, 1);
  assert.equal(snap.tools, 2);
  assert.equal(snap.text, LONG_TEXT, "the snapshot keeps the whole text, unflattened-only");

  const lines = formatProgressWidget([snap], { now: clock.now() });
  assert.equal(lines.length, 4);
  assert.ok(lines.length <= PROGRESS_WIDGET_MAX_LINES);
  assert.match(lines[0] ?? "", /^rteam delegate · 1 target · 00:49$/);
  assert.match(lines[1] ?? "", /bob · running · gen 1 · 00:49 · step 1 · tools 2 · idle 00:07/);
  assert.match(lines[2] ?? "", /^  > bash \(00:07\)$/, "bash never shows its command line");
  // The complete text is present in the widget data — no 100/120-char cut.
  assert.equal(lines[3], `  "${LONG_TEXT}"`);
  assert.equal((lines[3] ?? "").includes("three files I changed"), true);
  assert.equal(Array.from(lines[3] ?? "").length > PROGRESS_LINE_LIMIT, true, "text rows exceed the line limit on purpose");
  // …and no other row does.
  for (const row of lines.slice(0, 3)) {
    assert.ok(Array.from(row).length <= PROGRESS_LINE_LIMIT, row);
    assert.equal(row.includes("\n"), false);
  }
});

test("the tool row and the latest assistant text are visible at the same time", () => {
  const snap = snapshot("bob", "tool", {
    text: "Checking the parser now",
    activeTool: { name: "read", summary: "src/parser.ts", startedAt: CLOCK },
    steps: 2,
    tools: 3,
  });
  const single = formatProgressWidget([snap], { now: CLOCK + 5_000 });
  assert.match(single[2] ?? "", /^  > read src\/parser\.ts \(00:05\)$/);
  assert.equal(single[3], '  "Checking the parser now"');

  const pair = formatProgressWidget([snap, snapshot("carol", "queued")], { now: CLOCK + 5_000 });
  assert.equal(pair.length, 1 + 3 + 1, "header + bob block + carol summary");
  assert.match(pair[1] ?? "", /bob · running · gen 1 · 00:05 · step 2 · tools 3/);
  assert.match(pair[2] ?? "", /^  > read src\/parser\.ts \(00:05\)$/);
  assert.match(pair[3] ?? "", /^  "Checking the parser now"$/);
  assert.match(pair[4] ?? "", /carol · queued/);
});

test("2 and 3 targets get detail blocks, 4 and 5 get one compact row each", () => {
  const running = (name: string) =>
    snapshot(name, "tool", {
      text: "working on it",
      activeTool: { name: "read", summary: "src/a.ts", startedAt: CLOCK },
      steps: 4,
      tools: 6,
    });

  const two = formatProgressWidget([running("bob"), running("carol")], { now: CLOCK });
  assert.equal(two.length, 1 + 3 + 3);
  assert.match(two[4] ?? "", /carol · running · gen 1 · 00:00 · step 4 · tools 6/);
  assert.ok(two.length <= PROGRESS_WIDGET_MAX_LINES);

  const three = formatProgressWidget([running("bob"), running("carol"), running("dave")], { now: CLOCK });
  assert.equal(three.length, 1 + 3 * 3);
  assert.equal(three.length, PROGRESS_WIDGET_MAX_LINES, "3 detailed targets exactly fill the widget");

  const four = formatProgressWidget([running("bob"), running("carol"), running("dave"), running("erin")], {
    now: CLOCK,
  });
  assert.equal(four.length, 5, "one compact row per target");
  for (const row of four) assert.ok(Array.from(row).length <= PROGRESS_LINE_LIMIT, row);
  assert.match(four[1] ?? "", /bob +running · gen 1 · 00:00 · step 4 · tools 6 · > read src\/a\.ts \(00:00\)/);

  const five = formatProgressWidget(
    ["a", "b", "c", "d", "e"].map((name) => running(name)),
    { now: CLOCK },
  );
  assert.equal(five.length, 6);
  assert.ok(five.length <= PROGRESS_WIDGET_MAX_LINES);

  // A text budget per target keeps the compact rows inside the line limit.
  const verbose = snapshot("a", "assistant", { text: "z".repeat(400) });
  const compactVerbose = formatProgressWidget(
    [verbose, verbose, verbose, verbose],
    { now: CLOCK },
  );
  for (const row of compactVerbose.slice(1)) {
    assert.ok(Array.from(row).length <= PROGRESS_LINE_LIMIT, row);
  }
  assert.equal(
    describeTextLine(verbose, false)?.includes("…"),
    true,
    "the compact layout uses the tail, the single-target layout does not",
  );
  assert.equal(describeTextLine(verbose, true), `  "${"z".repeat(400)}"`.trimStart());
  assert.equal(Array.from(describeTextLine(verbose, false) ?? "").length <= PROGRESS_TEXT_LIMIT + 2, true);
});

test("elapsed, tool duration and idle advance with the ticker and no child events", () => {
  const timers = fakeTimers();
  const clock = manualClock();
  const ui = recordingUi();
  const registry = new DelegateProgressRegistry({
    mode: "tui",
    ui,
    toolCallId: "call-tick",
    now: clock.now,
    schedule: (run) => timers.schedule(run),
    cancel: (handle) => timers.cancel(handle),
  });
  registry.begin(["bob"]);
  assert.match(ui.widgets.at(-1)?.lines?.[1] ?? "", /bob · queued · gen 1 · 00:00/);

  registry.update(
    snapshot("bob", "tool", {
      startedAt: clock.now(),
      activeTool: { name: "bash", startedAt: clock.now() },
      steps: 3,
      tools: 1,
    }),
  );
  const before = ui.widgets.length;

  // 5 ticks of 1s: no child event at all in between.
  for (let second = 1; second <= 5; second += 1) {
    clock.advance(1000);
    timers.tick();
  }
  const after = ui.widgets.at(-1)?.lines ?? [];
  assert.ok(ui.widgets.length > before, "the ticker repaints without any event");
  assert.match(after[1] ?? "", /bob · running · gen 1 · 00:05 · step 3 · tools 1 · idle 00:05/);
  assert.match(after[2] ?? "", /^  > bash \(00:05\)$/);

  // The ticker stops once every target is terminal (elapsed is frozen)…
  registry.update(snapshot("bob", "done", { startedAt: 1000, endedAt: 6000, steps: 3, tools: 1 }));
  timers.tick();
  const settled = ui.widgets.at(-1)?.lines ?? [];
  assert.match(settled[1] ?? "", /bob · done · gen 1 · 00:05 · step 3 · tools 1$/);
  assert.equal(settled[1]?.includes("idle"), false, "a terminal row has nothing to be idle about");
  const settledCalls = ui.widgets.length;
  clock.advance(10_000);
  timers.tick();
  assert.equal(ui.widgets.length, settledCalls, "no repaint after the last target settled");

  // …and end() removes whatever timer is left.
  registry.end();
  assert.equal(timers.size, 0);
  assert.equal(ui.widgets.at(-1)?.lines, undefined);
});

test("queued, compaction and restart are all visible in the rich rows", () => {
  const clock = manualClock();
  const reducer = new DelegateProgressReducer("bob", { now: clock.now });
  reducer.setPhase("queued", { waitMs: 3000 });
  clock.advance(3000);
  let lines = formatProgressWidget([reducer.snapshot()], { now: clock.now() });
  assert.match(lines[1] ?? "", /^  bob · queued · gen 1 · 00:03$/);
  assert.equal(lines.length, 2, "a queued target has no tool/text rows");

  reducer.setPhase("compacting");
  lines = formatProgressWidget([reducer.snapshot()], { now: clock.now() });
  assert.match(lines[1] ?? "", /bob · compacting · gen 1 · 00:03/);

  reducer.reduce({ type: "message_start", message: { role: "assistant", content: [] } });
  reducer.reduce(textEvent("text_delta", { delta: "old generation answer" }));
  reducer.reset({ generation: 2 });
  reducer.setPhase("restarting", { generation: 2 });
  lines = formatProgressWidget([reducer.snapshot()], { now: clock.now() });
  assert.match(lines[1] ?? "", /bob · restarting · gen 2 · 00:03/);
  assert.equal(lines.length, 2, "the previous generation's text is gone");

  // Counters survive a restart: they describe the whole delegation.
  reducer.reduce({ type: "tool_execution_start", toolCallId: "c1", toolName: "read", args: { path: "a/b.ts" } });
  const snap = reducer.snapshot();
  assert.equal(snap.steps, 1);
  assert.equal(snap.tools, 1);
  assert.equal(snap.generation, 2);
});

test("a failed target keeps its code, counters and frozen elapsed time", () => {
  const clock = manualClock();
  const reducer = new DelegateProgressReducer("bob", { now: clock.now });
  reducer.reduce({ type: "message_start", message: { role: "assistant", content: [] } });
  reducer.reduce({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: {} });
  clock.advance(91_000);
  reducer.setPhase("failed", { code: "RPC_TIMEOUT" });
  const snap = reducer.snapshot();
  assert.equal(snap.endedAt, clock.now());
  clock.advance(60_000);
  const lines = formatProgressWidget([snap], { now: clock.now() });
  assert.match(lines[1] ?? "", /^  bob · failed \[RPC_TIMEOUT\] · gen 1 · 01:31 · step 1 · tools 1$/);
  assert.equal(formatClock(progressElapsedMs(snap, clock.now())), "01:31", "elapsed stops at the failure");
});

test("summary, tool and text helpers keep the row contract", () => {
  assert.equal(formatClock(0), "00:00");
  assert.equal(formatClock(-5), "00:00");
  assert.equal(formatClock(1_500), "00:01");
  assert.equal(formatClock(134_000), "02:14");
  assert.equal(formatClock(3_723_000), "1:02:03");

  const queued = snapshot("bob", "queued", { generation: 5 });
  assert.equal(describeTargetSummary(queued, CLOCK), "queued · gen 5 · 00:00");
  assert.equal(describeToolActivity(queued, CLOCK), undefined);
  assert.equal(describeTextLine(queued, true), undefined);

  const tool = snapshot("bob", "tool", { activeTool: { name: "bash", startedAt: CLOCK + 1000 } });
  assert.equal(describeToolActivity(tool, CLOCK + 3000), "> bash (00:02)");
  assert.equal(describeToolActivity(snapshot("bob", "done"), CLOCK), undefined, "terminal hides the tool row");

  const finished = snapshot("bob", "tool_result", { lastTool: { name: "read", ok: false, durationMs: 1500 } });
  assert.equal(describeToolActivity(finished, CLOCK), "· read error (00:01)");

  // A malicious successful-looking field is still flattened.
  const evil = snapshot("bob", "tool", {
    text: "line1\n\u001b[31mred",
    activeTool: { name: "ba\nsh", startedAt: CLOCK },
  });
  assert.equal(describeToolActivity(evil, CLOCK), "> ba sh (00:00)");
  assert.equal(describeTextLine(evil, true), '"line1 red"');
});
