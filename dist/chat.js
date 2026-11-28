import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { resolve } from "node:path";
import { RteamError, asErrorMessage } from "./errors.js";
import { loadEmployee } from "./employee.js";
import { agentExtensionIdentity, ensureRteamAgentExtension } from "./scaffold.js";
import { removeCompactRequest } from "./compact-request.js";
import { createEmployeeLock } from "./lock.js";
import { buildGenerationFromCompaction, commitGeneration, } from "./generation-builder.js";
import { handoffPath, readHandoff, removeHandoff } from "./handoff.js";
import { computeToolAllowlist } from "./tools.js";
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
function runTui(employee, tools, options, initialPrompt) {
    const piCommand = options.piCommand ??
        (process.env.RTEAM_PI_BIN ? [process.env.RTEAM_PI_BIN] : ["pi"]);
    const [command, ...prefixArgs] = piCommand;
    if (!command) {
        return Promise.reject(new RteamError("RPC_SPAWN_FAILED", "pi command is empty"));
    }
    const session = employee.currentGenerationPath;
    const args = [
        ...prefixArgs,
        "-na",
        "--agent-dir",
        employee.employeeDir,
        "--session",
        session,
        "--tools",
        tools.join(","),
        ...(initialPrompt === undefined ? [] : ["--", initialPrompt]),
    ];
    const env = {
        ...process.env,
        ...options.env,
        PI_CODING_AGENT_DIR: employee.employeeDir,
        RTEAM_EMPLOYEE: employee.metadata.name,
        RTEAM_COMPANY_DIR: employee.companyDir,
        RTEAM_WORKSPACE: employee.workspaceRoot,
        RTEAM_HANDOFF_PATH: handoffPath(employee.employeeDir),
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
        for (;;) {
            const employee = loadEmployee(workspaceRoot, targetName);
            if (!employee.metadata.active) {
                throw new RteamError("EMPLOYEE_INACTIVE", `Employee "${targetName}" is inactive`);
            }
            const extension = ensureRteamAgentExtension(agentExtensionIdentity(workspaceRoot, targetName));
            if (extension.skippedCustom) {
                process.stderr.write(`rteam: warning: custom extension left untouched at ${extension.path}\n`);
            }
            const tools = allowlistFor(employee);
            removeHandoff(employee.employeeDir);
            removeCompactRequest(employee.employeeDir);
            const exit = await runTui(employee, tools, options, initialPrompt);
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