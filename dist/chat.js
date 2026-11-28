import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { join, resolve } from "node:path";
import { RteamError, asErrorMessage } from "./errors.js";
import { loadEmployee } from "./employee.js";
import { agentExtensionIdentity, ensureRteamAgentExtension } from "./scaffold.js";
import { removeCompactRequest } from "./compact-request.js";
import { createEmployeeLock } from "./lock.js";
import { buildGenerationFromCompaction, commitGeneration, } from "./generation-builder.js";
import { handoffPath, readHandoff, removeHandoff } from "./handoff.js";
import { readConfiguredBehavior } from "./thinking.js";
import { computeToolAllowlist, computeTrustedToolPolicy } from "./tools.js";
import { resolveChatTrust, resolveGlobalAgentDir, resolveRpcTrust } from "./project-trust.js";
import { PRESENTATION_RESOURCE_MODE, buildPresentationOverlay, loadGlobalPresentation, resolvePresentationSource, } from "./chat-presentation.js";
function allowlistFor(employee) {
    const result = computeToolAllowlist({
        settings: employee.settings,
        employeeTools: employee.metadata.tools,
    });
    if (result.errors.length > 0) {
        throw new RteamError("INVALID_SETTINGS", `Employee "${employee.metadata.name}" has an invalid tool configuration: ${result.errors.map((entry) => entry.message).join("; ")}`);
    }
    return result.tools;
}
function signalNumber(signal) {
    if (!signal)
        return 0;
    return osConstants.signals[signal] ?? 0;
}
function printPresentationWarnings(warnings) {
    for (const warning of warnings) {
        if (warning.severity === "info")
            continue;
        process.stderr.write(`rteam: warning: ${warning.message}\n`);
    }
}
/**
 * Flags that keep some display behavior when the overlay cannot be built.
 * Only values that pi accepts are forwarded; paths are absolute.
 */
function fallbackFlags(global) {
    const flags = [];
    const tuiMode = global.settings.tuiMode;
    if (tuiMode === "regular" || tuiMode === "fullscreen") {
        flags.push("--tui-mode", tuiMode);
    }
    const theme = global.settings.theme;
    // `name/name` means an automatic light/dark pair; it is not a plain theme name.
    if (typeof theme === "string" && theme.length > 0 && !theme.includes("/")) {
        flags.push("--use-theme", theme);
    }
    const themesDir = join(global.sourceAgentDir, "themes");
    if (existsSync(themesDir))
        flags.push("--theme", themesDir);
    return flags;
}
function offPresentation(employee) {
    return {
        summary: {
            mode: "off",
            agentDir: employee.employeeDir,
            resourceMode: PRESENTATION_RESOURCE_MODE,
        },
        extraFlags: [],
    };
}
/**
 * Decide how this chat presents the TUI. Built once per `chatEmployee` call and
 * reused across compaction restarts (the overlay path is generation-independent).
 */
function resolveChatPresentation(employee, options) {
    if (options.inheritUserSettings === false)
        return offPresentation(employee);
    const source = resolvePresentationSource(employee, {
        ...(options.globalAgentDir === undefined ? {} : { globalAgentDir: options.globalAgentDir }),
        env: { ...process.env, ...options.env },
    });
    if (source.mode === "off") {
        printPresentationWarnings(source.warnings);
        return offPresentation(employee);
    }
    // Loaded separately from buildPresentationOverlay so the fallback knows the
    // operator's display values even when linking fails.
    const global = loadGlobalPresentation(source.agentDir);
    const overlay = buildPresentationOverlay(employee, source);
    printPresentationWarnings(overlay.warnings);
    if (overlay.mode === "overlay") {
        return {
            summary: {
                mode: "overlay",
                agentDir: overlay.agentDir,
                resourceMode: overlay.resourceMode,
            },
            extraFlags: [],
        };
    }
    if (overlay.failed === true) {
        return {
            summary: {
                mode: "fallback",
                agentDir: employee.employeeDir,
                resourceMode: overlay.resourceMode,
            },
            extraFlags: fallbackFlags(global),
        };
    }
    return offPresentation(employee);
}
/**
 * Trust flags and tool strategy for the TUI launch.
 *
 * Project trust is inherited from the operator's global `trust.json`. In overlay
 * mode, pi's native `/trust` persists through the overlay's symlink to the global
 * store. `off`/`fallback` modes have no overlay trust bridge, so they use the RPC
 * policy: trusted -> `-a`, untrusted/unknown -> `-na` (never write employee-local
 * trust state).
 */
function resolveChatLaunchPolicy(employee, options, presentation) {
    const env = { ...process.env, ...options.env };
    const globalAgentDir = resolveGlobalAgentDir({
        ...(options.globalAgentDir === undefined ? {} : { globalAgentDir: options.globalAgentDir }),
        env,
    });
    const trustOptions = {
        workspaceRoot: employee.workspaceRoot,
        globalAgentDir,
        ...(options.noTrustProject === undefined ? {} : { noTrustProject: options.noTrustProject }),
        env,
    };
    const overlay = presentation.summary.mode === "overlay";
    const trust = overlay ? resolveChatTrust(trustOptions) : resolveRpcTrust(trustOptions);
    if (!trust.trusted)
        return { flags: trust.flags, trusted: false };
    const policy = computeTrustedToolPolicy({ employeeTools: employee.metadata.tools });
    if (policy.errors.length > 0) {
        throw new RteamError("INVALID_SETTINGS", `Employee "${employee.metadata.name}" has an invalid tool configuration: ${policy.errors.map((entry) => entry.message).join("; ")}`);
    }
    for (const warning of policy.warnings) {
        process.stderr.write(`rteam: warning: ${warning.message} [${warning.code}]\n`);
    }
    return {
        flags: trust.flags,
        trusted: true,
        trustedTools: { excludeTools: policy.excludeTools },
    };
}
function runTui(employee, tools, options, presentation, initialPrompt) {
    const piCommand = options.piCommand ??
        (process.env.RTEAM_PI_BIN ? [process.env.RTEAM_PI_BIN] : ["pi"]);
    const [command, ...prefixArgs] = piCommand;
    if (!command) {
        return Promise.reject(new RteamError("RPC_SPAWN_FAILED", "pi command is empty"));
    }
    const session = employee.currentGenerationPath;
    const agentDir = presentation.summary.agentDir;
    const policy = resolveChatLaunchPolicy(employee, options, presentation);
    const args = [
        ...prefixArgs,
        ...policy.flags,
        "--agent-dir",
        agentDir,
        "--session",
        session,
    ];
    if (policy.trustedTools === undefined) {
        args.push("--tools", tools.join(","));
    }
    else if (policy.trustedTools.excludeTools.length > 0) {
        args.push("--exclude-tools", policy.trustedTools.excludeTools.join(","));
    }
    args.push(...presentation.extraFlags);
    if (initialPrompt !== undefined)
        args.push("--", initialPrompt);
    const env = {
        ...process.env,
        ...options.env,
        PI_CODING_AGENT_DIR: agentDir,
        RTEAM_EMPLOYEE: employee.metadata.name,
        RTEAM_COMPANY_DIR: employee.companyDir,
        RTEAM_WORKSPACE: employee.workspaceRoot,
        RTEAM_HANDOFF_PATH: handoffPath(employee.employeeDir),
        // The chat TUI is an authoritative run: let the rteam-agent extension apply
        // the employee model/thinking. Never rely on an inherited value.
        RTEAM_APPLY_BEHAVIOR: "1",
        // A chat is a top-level run: it must never inherit a delegation chain.
        RTEAM_DELEGATION_CHAIN: "",
    };
    return new Promise((resolvePromise, rejectPromise) => {
        let interruptedBy = null;
        let sigintCount = 0;
        let settled = false;
        const child = spawn(command, args, {
            cwd: resolve(employee.workspaceRoot),
            env,
            stdio: "inherit",
        });
        const onSigint = () => {
            interruptedBy = "SIGINT";
            sigintCount += 1;
            // The terminal delivers the first SIGINT to the foreground process
            // group, so the TUI already receives it. A second Ctrl-C is an explicit
            // request to shut the wrapper down even if the TUI ignored the first.
            if (sigintCount === 2) {
                try {
                    child.kill("SIGTERM");
                }
                catch {
                    // already gone
                }
            }
            else if (sigintCount >= 3) {
                try {
                    child.kill("SIGKILL");
                }
                catch {
                    // already gone
                }
            }
        };
        const onSigterm = () => {
            interruptedBy = "SIGTERM";
            try {
                child.kill("SIGTERM");
            }
            catch {
                // already gone
            }
        };
        process.on("SIGINT", onSigint);
        process.on("SIGTERM", onSigterm);
        const cleanup = () => {
            process.off("SIGINT", onSigint);
            process.off("SIGTERM", onSigterm);
        };
        child.on("error", (error) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            rejectPromise(new RteamError("RPC_SPAWN_FAILED", `Cannot start pi TUI: ${asErrorMessage(error)}`, {
                cause: error,
            }));
        });
        child.on("exit", (code, signal) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            resolvePromise({ code, signal, interruptedBy });
        });
    });
}
export async function chatEmployee(workspaceRoot, targetName, options = {}) {
    const initial = loadEmployee(workspaceRoot, targetName);
    if (!initial.metadata.active) {
        throw new RteamError("EMPLOYEE_INACTIVE", `Employee "${targetName}" is inactive`);
    }
    const lock = createEmployeeLock(initial.companyDir, targetName, {
        ...(options.onWait === undefined ? {} : { onWait: options.onWait }),
    });
    const handle = await lock.acquire();
    const maxRestarts = options.maxRestarts ?? 8;
    let restarts = 0;
    let initialPrompt;
    try {
        // Re-load under the lock, make sure `extensions/` exists, then build the
        // presentation once for this chat (restarts reuse the same overlay).
        const first = loadEmployee(workspaceRoot, targetName);
        if (!first.metadata.active) {
            throw new RteamError("EMPLOYEE_INACTIVE", `Employee "${targetName}" is inactive`);
        }
        const extension = ensureRteamAgentExtension(agentExtensionIdentity(workspaceRoot, targetName));
        if (extension.skippedCustom) {
            const behavior = readConfiguredBehavior(first.settings);
            const detail = behavior.model === undefined && behavior.thinking === undefined
                ? ""
                : `; configured model/thinking (${behavior.model ?? "-"} / ${behavior.thinking ?? "-"}) will not be applied automatically. Restore the generated extension or clear the override`;
            process.stderr.write(`rteam: warning: custom extension left untouched at ${extension.path}${detail}\n`);
        }
        const presentation = resolveChatPresentation(first, options);
        for (;;) {
            const employee = loadEmployee(workspaceRoot, targetName);
            if (!employee.metadata.active) {
                throw new RteamError("EMPLOYEE_INACTIVE", `Employee "${targetName}" is inactive`);
            }
            // Keep the generated extension current across restarts; the warning above is printed once.
            ensureRteamAgentExtension(agentExtensionIdentity(workspaceRoot, targetName));
            const tools = allowlistFor(employee);
            removeHandoff(employee.employeeDir);
            removeCompactRequest(employee.employeeDir);
            const exit = await runTui(employee, tools, options, presentation, initialPrompt);
            initialPrompt = undefined;
            const handoff = readHandoff(employee.employeeDir);
            if (!handoff) {
                const exitCode = exit.signal
                    ? 128 + signalNumber(exit.signal)
                    : (exit.code ?? 0);
                const interruptedBy = exit.interruptedBy;
                return {
                    target: targetName,
                    exitCode: interruptedBy ? 128 + signalNumber(interruptedBy) : exitCode,
                    signal: exit.signal,
                    interruptedBy,
                    restarts,
                    generation: employee.metadata.generation.current,
                    sessionFile: employee.currentGenerationPath,
                    presentation: presentation.summary,
                };
            }
            if (!handoff.ok) {
                throw new RteamError("TASK_FAILED", `Compaction handoff for "${targetName}" failed: ${handoff.error ?? "unknown error"}`);
            }
            if (restarts >= maxRestarts) {
                throw new RteamError("TASK_FAILED", `Employee "${targetName}" exceeded the maximum of ${maxRestarts} chat restarts`);
            }
            const oldGeneration = employee.metadata.generation.current;
            const oldRecord = employee.metadata.generation.generations.find((record) => record.index === oldGeneration);
            if (!oldRecord) {
                throw new RteamError("GENERATION_INVALID", `Current generation ${oldGeneration} is missing from metadata`);
            }
            const built = buildGenerationFromCompaction({
                employeeDir: employee.employeeDir,
                workspaceRoot,
                oldSessionPath: employee.currentGenerationPath,
                oldRecord,
                newIndex: oldGeneration + 1,
            });
            if (handoff.compactionId !== undefined && handoff.compactionId !== built.compactionId) {
                process.stderr.write(`rteam: warning: handoff compaction ${handoff.compactionId} is not the latest compaction ` +
                    `${built.compactionId}; using the latest compaction for generation ${built.record.index}\n`);
            }
            commitGeneration(workspaceRoot, targetName, built);
            removeHandoff(employee.employeeDir);
            initialPrompt = handoff.continueWith;
            restarts += 1;
        }
    }
    finally {
        await handle.release();
    }
}
//# sourceMappingURL=chat.js.map