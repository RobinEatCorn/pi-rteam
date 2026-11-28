import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
/** Name of pi's trust store inside an agent directory. */
export const TRUST_FILE_NAME = "trust.json";
/**
 * Resolve the operator's global agent directory.
 *
 * Precedence: `--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`.
 * `PI_CODING_AGENT_DIR` is deliberately ignored: inside rteam it points at the
 * employee profile, not at the operator's profile.
 */
export function resolveGlobalAgentDir(options = {}) {
    const env = options.env ?? process.env;
    const flag = options.globalAgentDir?.trim();
    if (flag && flag.length > 0)
        return resolve(flag);
    const envDir = env.RTEAM_GLOBAL_AGENT_DIR?.trim();
    if (envDir && envDir.length > 0)
        return resolve(envDir);
    return join(homedir(), ".pi", "agent");
}
/** Path of the operator's trust store. */
export function globalTrustPath(globalAgentDir) {
    return join(resolve(globalAgentDir), TRUST_FILE_NAME);
}
/** `realpath` when the path exists, otherwise an absolute normalized path. */
function canonicalize(path) {
    const absolute = resolve(path);
    try {
        return realpathSync(absolute);
    }
    catch {
        return absolute;
    }
}
function stripBom(text) {
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
/**
 * Walk `cwd` and its ancestors, returning the nearest trust decision.
 *
 * A missing, unreadable, or malformed trust store yields `undefined` rather than an
 * error: rteam must never fail a chat launch because the operator's store is broken.
 * pi would report a hard error in that case, so rteam treats it as "unknown" and
 * leaves the decision to pi (chat) or isolates the run (RPC).
 */
export function readTrustEntry(globalAgentDir, cwd) {
    const trustPath = globalTrustPath(globalAgentDir);
    if (!existsSync(trustPath))
        return undefined;
    let parsed;
    try {
        parsed = JSON.parse(stripBom(readFileSync(trustPath, "utf8")));
    }
    catch {
        return undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        return undefined;
    const data = parsed;
    let currentDir = canonicalize(cwd);
    for (;;) {
        for (const [key, value] of Object.entries(data)) {
            // Compare canonical paths: pi stores realpath'd keys, and the workspace may be
            // reached through a symlink (or with a trailing slash).
            if (canonicalize(key) !== currentDir)
                continue;
            if (value === true || value === false)
                return { path: key, decision: value };
        }
        const parentDir = dirname(currentDir);
        if (parentDir === currentDir)
            return undefined;
        currentDir = parentDir;
    }
}
export function readProjectTrustState(globalAgentDir, cwd) {
    const entry = readTrustEntry(globalAgentDir, cwd);
    if (entry === undefined)
        return "unknown";
    return entry.decision ? "trusted" : "untrusted";
}
function decide(options) {
    const globalAgentDir = options.globalAgentDir ??
        resolveGlobalAgentDir({ ...(options.env === undefined ? {} : { env: options.env }) });
    return {
        state: readProjectTrustState(globalAgentDir, options.workspaceRoot),
        forced: options.noTrustProject === true,
    };
}
/**
 * Interactive chat: trusted -> `-a`; untrusted/unknown -> no trust flag, so pi's
 * native `/trust` selector runs and persists the answer.
 */
export function resolveChatTrust(options) {
    const { state, forced } = decide(options);
    if (forced)
        return { trusted: false, flags: ["-na"], state };
    if (state === "trusted")
        return { trusted: true, flags: ["-a"], state };
    return { trusted: false, flags: [], state };
}
/**
 * Headless RPC: trusted -> `-a`; untrusted/unknown -> `-na`.
 * There is no UI in RPC mode, so pi's `ask` default would resolve to false anyway;
 * passing `-na` makes the isolation explicit instead of implicit.
 */
export function resolveRpcTrust(options) {
    const { state, forced } = decide(options);
    if (forced || state !== "trusted")
        return { trusted: false, flags: ["-na"], state };
    return { trusted: true, flags: ["-a"], state };
}
/**
 * Read-only paths (`status`) never load project resources, even when the operator
 * trusted the project: a status check must not execute project extension code.
 */
export function resolveReadOnlyTrust(options) {
    const { state } = decide(options);
    return { trusted: false, flags: ["-na"], state };
}
//# sourceMappingURL=project-trust.js.map