#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_PI_VERSION ?? "1.7.0"}\n`);
  process.exit(0);
}
function arg(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const session = arg("--session");
const agentDir = arg("--agent-dir");
const mode = arg("--mode");
const logPath = process.env.FAKE_PI_LOG;
function log(record) {
  if (!logPath) return;
  fs.appendFileSync(logPath, `${JSON.stringify({ at: Date.now(), ...record })}\n`);
}
function handoffPath() {
  return process.env.RTEAM_HANDOFF_PATH;
}
function readSessionEntries() {
  if (!session || !fs.existsSync(session)) return [];
  return fs.readFileSync(session, "utf8").split("\n").filter((line) => line.trim()).map((line) => {
    try { return JSON.parse(line); } catch { return undefined; }
  }).filter(Boolean);
}
function writeCompactRequest() {
  if (process.env.FAKE_PI_WRITE_COMPACT_REQUEST !== "1" || !agentDir) return;
  const target = path.join(agentDir, "sessions", "compact-request.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({
    schemaVersion: 1,
    employee: path.basename(agentDir),
    requestedAt: new Date().toISOString(),
    reason: "self",
    mode: "rpc",
  })}\n`, { mode: 0o600 });
  fs.renameSync(tmp, target);
  log({ event: "compact-request", target });
}
function hasCompaction() {
  return readSessionEntries().some((entry) => entry.type === "compaction");
}
function appendAutoCompaction() {
  const entries = readSessionEntries();
  const last = entries.filter((entry) => entry.type !== "session").at(-1);
  const first = entries.find((entry) => entry.type !== "session");
  const id = `fakeauto-${process.pid}-${Date.now().toString(36)}`;
  const compaction = {
    type: "compaction",
    id,
    parentId: last?.id ?? null,
    timestamp: new Date().toISOString(),
    summary: "FAKE-AUTO-COMPACTION-SUMMARY",
    firstKeptEntryId: first?.id ?? id,
    tokensBefore: 100,
    details: {},
  };
  if (session) fs.appendFileSync(session, `${JSON.stringify(compaction)}\n`);
  log({ event: "auto-compaction", id, session });
  return compaction;
}
function emitAutoCompaction(send, reason = "threshold", willRetry = false) {
  const compaction = appendAutoCompaction();
  send({
    type: "compaction_start",
    reason,
  });
  send({
    type: "compaction_end",
    reason,
    result: {
      summary: compaction.summary,
      firstKeptEntryId: compaction.firstKeptEntryId,
      tokensBefore: compaction.tokensBefore,
      estimatedTokensAfter: 20,
      details: {},
    },
    aborted: false,
    willRetry,
  });
}

function writeHandoff() {
  const target = handoffPath();
  if (!target) return;
  const entries = readSessionEntries();
  const compaction = [...entries].reverse().find((entry) => entry.type === "compaction");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify({
    ok: true,
    reason: "fake-tui-compact",
    ...(compaction?.id ? { compactionId: compaction.id } : {}),
    ...(process.env.FAKE_PI_TUI_CONTINUE ? { continueWith: process.env.FAKE_PI_TUI_CONTINUE } : {}),
    at: Date.now(),
  })}\n`, { mode: 0o600 });
  fs.renameSync(tmp, target);
}

log({
  event: "start",
  mode,
  session,
  args,
  agentDir,
  envAgentDir: process.env.PI_CODING_AGENT_DIR,
  rteamHandoff: process.env.RTEAM_HANDOFF_PATH,
  applyBehavior: process.env.RTEAM_APPLY_BEHAVIOR,
  // Delegation-chain plumbing: always recorded so tests can assert what the
  // child process actually saw (empty string included).
  delegationChain: process.env.RTEAM_DELEGATION_CHAIN,
  handoff: handoffPath(),
  // Opt-in: echo the session file that pi was told to load, so tests can prove
  // which generation was handed to the model.
  ...(process.env.FAKE_PI_ECHO_SESSION === "1" && session && fs.existsSync(session)
    ? { sessionText: fs.readFileSync(session, "utf8") }
    : {}),
});
process.on("exit", () => log({ event: "process-exit", mode, session }));

if (mode !== "rpc") {
  const marker = process.env.FAKE_PI_TUI_MARKER;
  const shouldHandoff = process.env.FAKE_PI_TUI_HANDOFF === "1" &&
    (!marker || !fs.existsSync(marker));
  if (shouldHandoff) {
    if (marker) fs.writeFileSync(marker, "done\n");
    writeHandoff();
    log({ event: "tui-handoff", session });
    process.exit(0);
  }
  const sleep = Number(process.env.FAKE_PI_TUI_SLEEP ?? 0);
  setTimeout(() => {
    log({ event: "tui-exit", session });
    process.exit(Number(process.env.FAKE_PI_TUI_EXIT ?? 0));
  }, sleep);
} else {
  let buffer = "";
  let running = false;
  let pendingUiId;
  let seq = 0;
  const send = (record) => {
    try { process.stdout.write(`${JSON.stringify(record)}\n`); } catch { /* closed */ }
  };
  // Context metadata knobs. A plugin provider that never declares
  // `contextWindow` makes pi omit `contextUsage` entirely; after a compaction
  // without post-compaction usage pi returns `percent: null`.
  //   FAKE_PI_CONTEXT_USAGE = normal (default) | missing | null | zero
  //   FAKE_PI_CONTEXT_WINDOW = <number> | missing
  const contextWindow = () => {
    const mode = process.env.FAKE_PI_CONTEXT_WINDOW ?? "1000";
    if (mode === "missing") return undefined;
    const value = Number(mode);
    return Number.isFinite(value) ? value : 1000;
  };
  // FAKE_PI_CONTEXT_TOKENS_STEPS: comma-separated token counts returned by
  // successive get_session_stats calls, so a test can watch the context grow
  // while the child runs (the last value repeats).
  let contextProbeCount = 0;
  const contextUsage = () => {
    const mode = process.env.FAKE_PI_CONTEXT_USAGE ?? "normal";
    if (mode === "missing") return undefined;
    const window = contextWindow() ?? 1000;
    if (mode === "null") return { tokens: null, contextWindow: window, percent: null };
    if (mode === "zero") return { tokens: 0, contextWindow: window, percent: 0 };
    const steps = (process.env.FAKE_PI_CONTEXT_TOKENS_STEPS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .map((entry) => Number(entry))
      .filter((value) => Number.isFinite(value));
    let tokens = 18;
    if (steps.length > 0) {
      tokens = steps[Math.min(contextProbeCount, steps.length - 1)];
      contextProbeCount += 1;
    }
    // Two decimals, so a fake 18/1000 reports a clean 1.8 like real providers do.
    return { tokens, contextWindow: window, percent: Number(((tokens / window) * 100).toFixed(2)) };
  };
  const respond = (command, success, data, error) => {
    send({ type: "response", id: command.id, command: command.type, success, ...(data === undefined ? {} : { data }), ...(error === undefined ? {} : { error }) });
  };
  const assistant = (text, stopReason = "stop", extra = {}) => ({
    type: "message_end",
    message: {
      role: "assistant",
      content: stopReason === "error" ? [] : [{ type: "text", text }],
      stopReason,
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, totalTokens: 18, cost: { total: 0.002 } },
      ...(stopReason === "error" ? { errorMessage: "fake provider error" } : {}),
      ...extra,
    },
  });
  const settle = (text, stopReason = "stop", aborted = false) => {
    running = false;
    if (stopReason !== "error") send(assistant(text, stopReason));
    else send(assistant("", "error"));
    send({ type: "agent_end", messages: [] });
    send({ type: "agent_settled", aborted });
  };
  const beginPrompt = (command) => {
    log({ event: "prompt", message: command.message });
    writeCompactRequest();
    respond(command, true, { disposition: "started" });
    const promptMode = process.env.FAKE_PI_PROMPT_MODE ?? "normal";
    if (promptMode === "error") {
      running = false;
      send(assistant("", "error"));
      send({ type: "agent_end", messages: [] });
      send({ type: "agent_settled", aborted: false });
      return;
    }
    if (promptMode === "length") {
      settle("truncated", "length");
      return;
    }
    if (promptMode === "abort") {
      running = true;
      return;
    }
    if (promptMode === "notify") {
      send({
        type: "extension_ui_request",
        id: `notify-${++seq}`,
        method: "notify",
        message: "fake extension warning",
        notifyType: "warning",
      });
    }
    if (promptMode === "ui") {
      const id = `ui-${++seq}`;
      pendingUiId = id;
      send({
        type: "extension_ui_request",
        id,
        method: "confirm",
        title: "Fake confirmation",
        message: "Allow this?",
      });
      return;
    }
    const delay = promptMode === "slow" ? Number(process.env.FAKE_PI_PROMPT_DELAY ?? 1000) : 10;
    const autoMode = process.env.FAKE_PI_AUTO_COMPACT;
    running = true;
    // FAKE_PI_PROGRESS<script>: emit a scripted RPC event stream so progress
    // reduction can be tested end to end.
    //   text | tool | thinking | blocks | stream
    // FAKE_PI_PROGRESS_STEP sets the gap between events (default 8ms).
    const progressMode = process.env.FAKE_PI_PROGRESS;
    if (progressMode) {
      const step = Math.max(1, Number(process.env.FAKE_PI_PROGRESS_STEP ?? 8));
      const reply = process.env.FAKE_PI_REPLY ?? "FAKE-PROGRESS-DONE";
      let at = 0;
      const emit = (record) => {
        at += step;
        setTimeout(() => {
          if (!running) return;
          log({ event: "progress", kind: record.type, sub: record.assistantMessageEvent?.type });
          send(record);
        }, at);
      };
      const messageStart = () => emit({ type: "message_start", message: { role: "assistant", content: [] } });
      const textEvents = (index = 0) => {
        messageStart();
        emit({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: index } });
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: index, delta: "Working " } });
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: index, delta: "on the parser" } });
        emit({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: index, content: "Working on the parser" } });
      };
      const toolEvents = (turn = 1) => {
        emit({
          type: "tool_execution_start",
          toolCallId: `call_fake_${turn}`,
          toolName: "bash",
          args: { command: "echo TOPSECRET-COMMAND" },
        });
        emit({
          type: "tool_execution_end",
          toolCallId: `call_fake_${turn}`,
          toolName: "bash",
          result: { stdout: "TOPSECRET-RESULT" },
          isError: false,
          durationMs: 12,
        });
      };
      if (progressMode === "text") textEvents();
      else if (progressMode === "tool") {
        messageStart();
        toolEvents();
      } else if (progressMode === "thinking") {
        messageStart();
        emit({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
        emit({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "SECRET-REASONING" } });
        emit({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "SECRET-REASONING" } });
      } else if (progressMode === "blocks") {
        messageStart();
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "FIRST" } });
        emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "SECOND" } });
      } else if (progressMode === "stream") {
        // FAKE_PI_PROGRESS_TURNS: how many assistant messages (steps) to fake.
        const turns = Math.max(1, Math.min(5, Number(process.env.FAKE_PI_PROGRESS_TURNS ?? 1)));
        for (let turn = 1; turn <= turns; turn += 1) {
          textEvents();
          toolEvents(turn);
        }
      }
      setTimeout(() => {
        if (running) settle(reply);
      }, at + step);
      return;
    }
    if (autoMode && !hasCompaction()) {
      if (autoMode === "mid") {
        setTimeout(() => {
          if (!running) return;
          emitAutoCompaction(send, "threshold", false);
          // If no supervisor aborts, settle after a short delay so a broken
          // test still fails with a clear result rather than hanging.
          setTimeout(() => {
            if (running) settle(process.env.FAKE_PI_REPLY ?? "FAKE-MID-NO-ABORT");
          }, 500);
        }, delay);
        return;
      }
      if (autoMode === "post") {
        setTimeout(() => {
          if (!running) return;
          send(assistant(process.env.FAKE_PI_REPLY ?? "FAKE-POST-DONE"));
          send({ type: "agent_end", messages: [] });
          emitAutoCompaction(send, "threshold", false);
          running = false;
          send({ type: "agent_settled", aborted: false });
        }, delay);
        return;
      }
      if (autoMode === "overflow") {
        setTimeout(() => {
          if (!running) return;
          send({ type: "agent_end", messages: [] });
          emitAutoCompaction(send, "overflow", true);
        }, delay);
        return;
      }
    }
    setTimeout(() => {
      if (!running) return;
      settle(process.env.FAKE_PI_REPLY ?? `FAKE-OK:${String(command.message ?? "").slice(0, 40)}`);
    }, delay);
  };
  const handle = (command) => {
    log({ event: "command", command: command.type, id: command.id });
    // FAKE_PI_RPC_FAIL=get_state|get_session_stats|both answers with an RPC-level
    // error so callers can exercise their failure paths (rteam status -> `error`).
    const failMode = process.env.FAKE_PI_RPC_FAIL ?? "";
    if (failMode === command.type || failMode === "both") {
      respond(command, false, undefined, `fake pi forced ${command.type} failure`);
      return;
    }
    switch (command.type) {
      case "get_state":
        respond(command, true, {
          model: {
            provider: process.env.FAKE_PI_PROVIDER ?? "fake",
            id: process.env.FAKE_PI_MODEL ?? "fake-model",
            name: "Fake Model",
            ...(contextWindow() === undefined ? {} : { contextWindow: contextWindow() }),
          },
          thinkingLevel: "off",
          isStreaming: running,
          isCompacting: false,
          sessionFile: session,
          sessionId: "fake-session",
          autoCompactionEnabled: false,
          messageCount: readSessionEntries().length,
        });
        return;
      case "get_session_stats": {
        const usage = contextUsage();
        respond(command, true, {
          sessionFile: session,
          sessionId: "fake-session",
          userMessages: 1,
          assistantMessages: 1,
          toolCalls: 0,
          toolResults: 0,
          totalMessages: 2,
          tokens: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, total: 18 },
          cost: 0.002,
          ...(usage === undefined ? {} : { contextUsage: usage }),
        });
        return;
      }
      case "set_auto_compaction":
        respond(command, true);
        return;
      case "get_messages":
        respond(command, true, { messages: [] });
        return;
      case "compact": {
        const entries = readSessionEntries();
        const last = entries.filter((entry) => entry.type !== "session").at(-1);
        const first = entries.find((entry) => entry.type !== "session");
        const id = `fakecomp-${process.pid}-${Date.now().toString(36)}`;
        const compaction = {
          type: "compaction",
          id,
          parentId: last?.id ?? null,
          timestamp: new Date().toISOString(),
          summary: "FAKE-COMPACTION-SUMMARY",
          firstKeptEntryId: first?.id ?? id,
          tokensBefore: 100,
          details: {},
        };
        if (session) fs.appendFileSync(session, `${JSON.stringify(compaction)}\n`);
        log({ event: "compaction", id, session });
        respond(command, true, {
          summary: compaction.summary,
          firstKeptEntryId: compaction.firstKeptEntryId,
          tokensBefore: compaction.tokensBefore,
          estimatedTokensAfter: 20,
          details: {},
        });
        send({ type: "compaction_start", reason: "manual" });
        send({ type: "compaction_end", reason: "manual", result: {
          summary: compaction.summary,
          firstKeptEntryId: compaction.firstKeptEntryId,
          tokensBefore: compaction.tokensBefore,
          estimatedTokensAfter: 20,
          details: {},
        }, aborted: false, willRetry: false });
        return;
      }
      case "prompt":
        beginPrompt(command);
        return;
      case "abort":
        respond(command, true);
        if (running || pendingUiId) {
          running = false;
          pendingUiId = undefined;
          send({ type: "agent_settled", aborted: true });
        }
        return;
      default:
        respond(command, false, undefined, `fake pi does not implement ${command.type}`);
    }
  };

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (record.type === "extension_ui_response") {
        log({ event: "ui-response", id: record.id, cancelled: record.cancelled === true, confirmed: record.confirmed });
        if (pendingUiId !== undefined && record.id === pendingUiId) {
          pendingUiId = undefined;
          running = false;
          settle(process.env.FAKE_PI_UI_REPLY ?? "FAKE-UI-CANCELLED");
        }
        continue;
      }
      handle(record);
    }
  });
  process.stdin.on("end", () => {
    log({ event: "stdin-end" });
    process.exit(0);
  });
}
