import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { RteamError, asErrorMessage } from "./errors.js";
function waitForDrain(stream) {
    return new Promise((resolvePromise, rejectPromise) => {
        const onDrain = () => {
            cleanup();
            resolvePromise();
        };
        const onError = (error) => {
            cleanup();
            rejectPromise(error);
        };
        const cleanup = () => {
            stream.off("drain", onDrain);
            stream.off("error", onError);
        };
        stream.once("drain", onDrain);
        stream.once("error", onError);
    });
}
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);
const UI_METHODS = new Set([...DIALOG_METHODS, "notify", "setStatus", "setWidget", "setTitle", "set_editor_text"]);
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function extractAssistantText(message) {
    if (!Array.isArray(message.content))
        return "";
    return message.content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
        .trim();
}
function addUsage(target, message) {
    const usage = message.usage;
    if (!isRecord(usage))
        return;
    for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) {
        const value = usage[key];
        if (typeof value === "number" && Number.isFinite(value))
            target[key] += value;
    }
    const cost = usage.cost;
    if (typeof cost === "number")
        target.cost += cost;
    else if (isRecord(cost) && typeof cost.total === "number")
        target.cost += cost.total;
}
function emptyUsage() {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 };
}
function responseData(data) {
    return data;
}
export class RpcProcess {
    child;
    employeeName;
    employeeDir;
    sessionFile;
    workspaceRoot;
    companyDir;
    commandTimeoutMs;
    onStderr;
    onEvent;
    onUiRequest;
    pending = new Map();
    eventHistory = [];
    eventListeners = new Set();
    exitListeners = new Set();
    uiRequestsSeen = [];
    uiWarningsSeen = [];
    /**
     * Failures of the `onEvent` callback. Kept separate from `uiWarnings` on
     * purpose: progress reporting is display-only, so a broken progress callback
     * must not change (or annotate) any delegate result. Exposed for tests only.
     */
    eventCallbackErrorsSeen = [];
    writeTail = Promise.resolve();
    exitPromise;
    resolveExit;
    eventSeq = 0;
    requestSeq = 0;
    buffer = "";
    closing = false;
    exited = false;
    exitInfo;
    spawnError;
    stderrText = "";
    constructor(options) {
        this.workspaceRoot = resolve(options.workspaceRoot);
        this.companyDir = resolve(options.companyDir);
        this.employeeName = options.employeeName;
        this.employeeDir = resolve(options.employeeDir);
        this.sessionFile = resolve(options.sessionFile);
        this.commandTimeoutMs = options.commandTimeoutMs ?? 30_000;
        this.onStderr = options.onStderr;
        this.onEvent = options.onEvent;
        this.onUiRequest = options.onUiRequest;
        const piCommand = options.piCommand ??
            (process.env.RTEAM_PI_BIN ? [process.env.RTEAM_PI_BIN] : ["pi"]);
        if (piCommand.length === 0) {
            throw new RteamError("RPC_SPAWN_FAILED", "pi command is empty");
        }
        const [command, ...prefixArgs] = piCommand;
        if (!command)
            throw new RteamError("RPC_SPAWN_FAILED", "pi command is empty");
        const trustFlags = [...(options.trustFlags ?? ["-na"])];
        const args = [
            ...prefixArgs,
            "--mode",
            "rpc",
            ...trustFlags,
            "--agent-dir",
            this.employeeDir,
            "--session",
            this.sessionFile,
        ];
        if (options.trustedTools === undefined) {
            args.push("--tools", options.tools.join(","));
        }
        else if (options.trustedTools.excludeTools.length > 0) {
            // Trusted project mode: no static allowlist (it would hide project tools),
            // deny-only via pi's glob-capable --exclude-tools.
            args.push("--exclude-tools", options.trustedTools.excludeTools.join(","));
        }
        const env = {
            ...process.env,
            ...options.env,
            PI_CODING_AGENT_DIR: this.employeeDir,
            RTEAM_EMPLOYEE: this.employeeName,
            RTEAM_COMPANY_DIR: this.companyDir,
            RTEAM_WORKSPACE: this.workspaceRoot,
            RTEAM_HANDOFF_PATH: join(this.employeeDir, "sessions", "handoff.json"),
            // Always explicit: never inherit a stale value from the parent process.
            RTEAM_APPLY_BEHAVIOR: options.applyBehavior === false ? "0" : "1",
            RTEAM_DELEGATION_CHAIN: (options.delegationChain ?? []).join(","),
        };
        try {
            this.child = spawn(command, args, {
                cwd: resolve(options.cwd ?? options.workspaceRoot),
                env,
                stdio: ["pipe", "pipe", "pipe"],
            });
        }
        catch (error) {
            throw new RteamError("RPC_SPAWN_FAILED", `Cannot start pi RPC process: ${asErrorMessage(error)}`, {
                cause: error,
            });
        }
        this.exitPromise = new Promise((resolvePromise) => {
            this.resolveExit = resolvePromise;
        });
        this.child.stdout.setEncoding("utf8");
        this.child.stderr.setEncoding("utf8");
        this.child.stdout.on("data", (chunk) => this.handleStdout(chunk));
        this.child.stderr.on("data", (chunk) => this.handleStderr(chunk));
        this.child.stdin.on("error", (error) => {
            this.uiWarningsSeen.push(`RPC stdin error: ${asErrorMessage(error)}`);
        });
        this.child.stdout.on("error", (error) => {
            this.uiWarningsSeen.push(`RPC stdout error: ${asErrorMessage(error)}`);
        });
        this.child.stderr.on("error", (error) => {
            this.uiWarningsSeen.push(`RPC stderr error: ${asErrorMessage(error)}`);
        });
        this.child.on("error", (error) => this.handleChildError(error));
        this.child.on("exit", (code, signal) => this.handleExit(code, signal));
        this.child.on("close", (code, signal) => this.handleExit(code, signal));
    }
    get pid() {
        return this.child.pid;
    }
    get closed() {
        return this.exited || this.closing;
    }
    get stderr() {
        return this.stderrText;
    }
    get uiRequests() {
        return this.uiRequestsSeen;
    }
    get uiWarnings() {
        return this.uiWarningsSeen;
    }
    /** `onEvent` callback failures, isolated from the run result (diagnostics only). */
    get eventCallbackErrors() {
        return this.eventCallbackErrorsSeen;
    }
    get events() {
        return this.eventHistory;
    }
    get exit() {
        return this.exitPromise;
    }
    async send(command, options = {}) {
        if (this.exited || this.closing) {
            throw new RteamError("RPC_EXITED", `Cannot send ${command.type}: pi RPC process is closed`, {
                hint: this.stderrTail(),
            });
        }
        const id = typeof command.id === "string" ? command.id : `rteam-${++this.requestSeq}`;
        const timeoutMs = options.timeoutMs ?? this.commandTimeoutMs;
        const promise = new Promise((resolvePromise, rejectPromise) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                rejectPromise(new RteamError("RPC_TIMEOUT", `Timeout waiting for RPC command "${command.type}"`, {
                    hint: this.stderrTail(),
                }));
            }, timeoutMs);
            timer.unref();
            this.pending.set(id, {
                resolve: resolvePromise,
                reject: rejectPromise,
                timer,
            });
        });
        // The pending promise can reject while enqueueWrite is still awaiting
        // backpressure (for example on spawn failure). Keep that rejection handled;
        // the caller still receives it through the returned promise.
        void promise.catch(() => undefined);
        try {
            await this.enqueueWrite({ ...command, id });
        }
        catch (error) {
            const entry = this.pending.get(id);
            if (entry) {
                clearTimeout(entry.timer);
                this.pending.delete(id);
            }
            throw error;
        }
        return promise;
    }
    async getState(options = {}) {
        const data = await this.send({ type: "get_state" }, options);
        return responseData(data);
    }
    async getMessages() {
        const data = await this.send({ type: "get_messages" });
        if (!isRecord(data) || !Array.isArray(data.messages))
            return [];
        return data.messages;
    }
    async getSessionStats(options = {}) {
        const data = await this.send({ type: "get_session_stats" }, options);
        return responseData(data);
    }
    async setAutoCompaction(enabled) {
        await this.send({ type: "set_auto_compaction", enabled });
    }
    async compact(options = {}) {
        const data = await this.send({
            type: "compact",
            ...(options.customInstructions === undefined
                ? {}
                : { customInstructions: options.customInstructions }),
        }, { timeoutMs: options.timeoutMs ?? 600_000 });
        return responseData(data);
    }
    async abort() {
        await this.send({ type: "abort" }, { timeoutMs: 10_000 });
    }
    async prompt(message, timeoutMs = 30_000) {
        const data = await this.send({ type: "prompt", message }, { timeoutMs });
        const disposition = isRecord(data) && typeof data.disposition === "string" ? data.disposition : "unknown";
        return { disposition };
    }
    /**
     * Wait for the run that follows a prompt to settle. Subscribe before sending
     * the prompt so a fast completion cannot be missed.
     */
    async promptAndSettle(message, options = {}) {
        if (options.signal?.aborted) {
            throw new RteamError("TASK_ABORTED", "RPC prompt was aborted before it started");
        }
        const started = Date.now();
        const startSeq = this.eventSeq;
        const waiter = this.waitForEvent((event) => event.type === "agent_settled", {
            afterSeq: startSeq,
            timeoutMs: options.timeoutMs ?? 600_000,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
        });
        let accepted;
        try {
            accepted = await this.prompt(message, options.acceptanceTimeoutMs ?? 30_000);
        }
        catch (error) {
            waiter.cancel();
            void waiter.promise.catch(() => undefined);
            throw error;
        }
        if (accepted.disposition === "handled") {
            waiter.cancel();
            void waiter.promise.catch(() => undefined);
            return this.resultSince("handled", startSeq, Date.now() - started, undefined);
        }
        try {
            const settled = await waiter.promise;
            return this.resultSince(accepted.disposition === "started" || accepted.disposition === "queued"
                ? accepted.disposition
                : "unknown", startSeq, Date.now() - started, settled);
        }
        catch (error) {
            // A timeout/abort must not leave a model run alive behind the caller.
            await this.abort().catch(() => undefined);
            throw error;
        }
    }
    waitForEvent(predicate, options = {}) {
        const afterSeq = options.afterSeq ?? this.eventSeq;
        const existing = this.eventHistory.slice(afterSeq).find(predicate);
        if (existing) {
            return {
                promise: Promise.resolve(existing),
                cancel: () => undefined,
            };
        }
        let settled = false;
        let timer;
        let onAbort;
        let resolvePromise;
        let rejectPromise;
        const cleanup = () => {
            settled = true;
            if (timer)
                clearTimeout(timer);
            this.eventListeners.delete(onEvent);
            this.exitListeners.delete(onExit);
            if (onAbort && options.signal)
                options.signal.removeEventListener("abort", onAbort);
        };
        const finish = (event) => {
            if (settled)
                return;
            cleanup();
            resolvePromise(event);
        };
        const fail = (error) => {
            if (settled)
                return;
            cleanup();
            rejectPromise(error);
        };
        const onEvent = (event) => {
            if (predicate(event))
                finish(event);
        };
        const onExit = (info) => {
            fail(new RteamError("RPC_EXITED", `pi RPC process exited before ${options.timeoutMs === undefined ? "the expected event" : "settling"} (${formatExit(info)})`, { hint: this.stderrTail() }));
        };
        const promise = new Promise((resolvePromiseFn, rejectPromiseFn) => {
            resolvePromise = resolvePromiseFn;
            rejectPromise = rejectPromiseFn;
        });
        this.eventListeners.add(onEvent);
        this.exitListeners.add(onExit);
        if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
            timer = setTimeout(() => {
                fail(new RteamError("RPC_TIMEOUT", `Timeout waiting for pi RPC event (${options.timeoutMs}ms)`, {
                    hint: this.stderrTail(),
                }));
            }, options.timeoutMs);
            timer.unref();
        }
        if (options.signal) {
            if (options.signal.aborted) {
                fail(new RteamError("TASK_ABORTED", "RPC event wait was aborted"));
            }
            else {
                onAbort = () => fail(new RteamError("TASK_ABORTED", "RPC event wait was aborted"));
                options.signal.addEventListener("abort", onAbort, { once: true });
            }
        }
        return { promise, cancel: () => fail(new RteamError("TASK_ABORTED", "RPC event wait cancelled")) };
    }
    async close(graceMs = 2_000) {
        if (this.exitInfo)
            return;
        this.closing = true;
        try {
            if (!this.child.stdin.destroyed)
                this.child.stdin.end();
        }
        catch {
            // ignore
        }
        const exited = await Promise.race([
            this.exitPromise.then(() => true),
            delay(graceMs).then(() => false),
        ]);
        if (!exited && !this.exited) {
            this.child.kill("SIGTERM");
            const terminated = await Promise.race([
                this.exitPromise.then(() => true),
                delay(1_000).then(() => false),
            ]);
            if (!terminated && !this.exited)
                this.child.kill("SIGKILL");
        }
        await this.exitPromise.catch(() => undefined);
    }
    enqueueWrite(record) {
        const line = `${JSON.stringify(record)}\n`;
        this.writeTail = this.writeTail.then(async () => {
            if (this.spawnError) {
                throw new RteamError("RPC_SPAWN_FAILED", `pi RPC process error: ${this.spawnError.message}`, {
                    cause: this.spawnError,
                });
            }
            if (this.child.stdin.destroyed || !this.child.stdin.writable) {
                throw new RteamError("RPC_EXITED", "pi RPC stdin is closed");
            }
            const ok = this.child.stdin.write(line, "utf8");
            if (!ok) {
                await Promise.race([
                    waitForDrain(this.child.stdin),
                    this.exitPromise.then(() => {
                        throw new RteamError("RPC_EXITED", "pi RPC process exited while writing a command");
                    }),
                ]);
            }
        });
        return this.writeTail;
    }
    handleStdout(chunk) {
        this.buffer += chunk;
        let index;
        while ((index = this.buffer.indexOf("\n")) >= 0) {
            const line = this.buffer.slice(0, index).replace(/\r$/, "");
            this.buffer = this.buffer.slice(index + 1);
            if (!line.trim())
                continue;
            let record;
            try {
                record = JSON.parse(line);
            }
            catch (error) {
                this.uiWarningsSeen.push(`Malformed RPC stdout record: ${asErrorMessage(error)}`);
                continue;
            }
            if (!isRecord(record) || typeof record.type !== "string") {
                this.uiWarningsSeen.push("Malformed RPC stdout record: missing type");
                continue;
            }
            this.handleRecord(record);
        }
    }
    handleRecord(record) {
        if (record.type === "response") {
            const id = typeof record.id === "string" ? record.id : undefined;
            if (!id) {
                this.uiWarningsSeen.push(`RPC response without id for ${record.command}`);
                return;
            }
            const entry = this.pending.get(id);
            if (!entry) {
                this.uiWarningsSeen.push(`Unmatched RPC response: ${record.command}`);
                return;
            }
            this.pending.delete(id);
            clearTimeout(entry.timer);
            if (record.success)
                entry.resolve(record.data);
            else {
                entry.reject(new RteamError("RPC_COMMAND_FAILED", `pi RPC command "${record.command}" failed: ${record.error ?? "unknown error"}`));
            }
            return;
        }
        if (record.type === "extension_ui_request") {
            this.handleUiRequest(record);
            return;
        }
        const event = record;
        this.eventSeq += 1;
        this.eventHistory.push(event);
        try {
            this.onEvent?.(event);
        }
        catch (error) {
            // Isolate the callback: a throwing `onEvent` (progress, telemetry) must
            // never interrupt stdout processing or the prompt/abort state machine.
            this.eventCallbackErrorsSeen.push(asErrorMessage(error));
        }
        for (const listener of this.eventListeners)
            listener(event);
    }
    handleUiRequest(request) {
        if (typeof request.id !== "string" || typeof request.method !== "string")
            return;
        this.uiRequestsSeen.push(request);
        // `notify` is fire-and-forget; surface it as a warning so headless callers
        // (delegate/consult/compact/status) are not blind to extension warnings.
        if (request.method === "notify" && typeof request.message === "string" && request.message.trim().length > 0) {
            this.uiWarningsSeen.push(request.message);
        }
        try {
            this.onUiRequest?.(request);
        }
        catch (error) {
            this.uiWarningsSeen.push(`Extension UI callback failed: ${asErrorMessage(error)}`);
        }
        if (DIALOG_METHODS.has(request.method)) {
            this.uiWarningsSeen.push(`Auto-cancelled extension dialog "${request.method}"${typeof request.title === "string" ? ` (${request.title})` : ""}`);
            void this.enqueueWrite({
                type: "extension_ui_response",
                id: request.id,
                cancelled: true,
            }).catch((error) => {
                this.uiWarningsSeen.push(`Could not cancel extension dialog: ${asErrorMessage(error)}`);
            });
            return;
        }
        if (!UI_METHODS.has(request.method)) {
            this.uiWarningsSeen.push(`Ignored unknown extension UI method "${request.method}"`);
        }
    }
    handleStderr(chunk) {
        this.stderrText += chunk;
        if (this.stderrText.length > 64_000)
            this.stderrText = this.stderrText.slice(-64_000);
        this.onStderr?.(chunk);
    }
    handleChildError(error) {
        this.spawnError = error;
        this.stderrText += `\npi RPC spawn error: ${error.message}\n`;
        this.failPending(new RteamError("RPC_SPAWN_FAILED", `pi RPC process error: ${error.message}`, { cause: error }));
        // A failed spawn may emit "close" but not "exit" on every platform.
        this.handleExit(null, null);
    }
    handleExit(code, signal) {
        if (this.exited)
            return;
        this.exited = true;
        const info = { code, signal, stderr: this.stderrText };
        this.exitInfo = info;
        const error = new RteamError("RPC_EXITED", `pi RPC process exited (${formatExit(info)})`, { hint: this.stderrTail() });
        this.failPending(error);
        for (const listener of this.exitListeners)
            listener(info);
        this.exitListeners.clear();
        this.resolveExit(info);
    }
    failPending(error) {
        for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(error);
            this.pending.delete(id);
        }
    }
    stderrTail() {
        const tail = this.stderrText.trim();
        return tail.length === 0 ? "" : tail.slice(-2_000);
    }
    /**
     * Build a run result from already-seen events. The supervisor uses this to
     * keep partial usage after intentionally aborting a run at a compaction
     * safe point.
     */
    resultSince(disposition, startSeq, elapsedMs, settled) {
        const events = this.eventHistory.slice(startSeq);
        const assistantMessages = events
            .filter((event) => event.type === "message_end")
            .map((event) => (isRecord(event.message) ? event.message : undefined))
            .filter((message) => message?.role === "assistant");
        const usage = emptyUsage();
        for (const message of assistantMessages)
            addUsage(usage, message);
        const last = assistantMessages[assistantMessages.length - 1];
        const text = last ? extractAssistantText(last) : "";
        const compactions = events
            .filter((event) => event.type === "compaction_end")
            .filter((event) => event.result !== undefined || event.errorMessage !== undefined);
        return {
            disposition,
            text,
            stopReason: last?.stopReason,
            aborted: settled?.aborted === true || last?.stopReason === "aborted",
            assistantMessages,
            usage,
            events,
            compactions,
            elapsedMs,
        };
    }
}
export function formatExit(info) {
    if (info.signal)
        return `signal ${info.signal}`;
    return `code ${info.code ?? "unknown"}`;
}
//# sourceMappingURL=rpc.js.map