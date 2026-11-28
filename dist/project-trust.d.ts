/**
 * Project trust is decided by the **operator's** global agent profile, not by each
 * employee profile. This module mirrors pi's `ProjectTrustStore.get(cwd)` semantics
 * (nearest `trust.json` key at or above the workspace directory, canonical paths,
 * `true` / `false` values) against `<globalAgentDir>/trust.json` so that every
 * employee inherits the operator's decision.
 */
export type ProjectTrustState = "trusted" | "untrusted" | "unknown";
/** Name of pi's trust store inside an agent directory. */
export declare const TRUST_FILE_NAME = "trust.json";
export interface ResolveGlobalAgentDirOptions {
    /** `--global-agent-dir` value. */
    globalAgentDir?: string;
    /** Defaults to `process.env`. */
    env?: NodeJS.ProcessEnv;
}
/**
 * Resolve the operator's global agent directory.
 *
 * Precedence: `--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`.
 * `PI_CODING_AGENT_DIR` is deliberately ignored: inside rteam it points at the
 * employee profile, not at the operator's profile.
 */
export declare function resolveGlobalAgentDir(options?: ResolveGlobalAgentDirOptions): string;
/** Path of the operator's trust store. */
export declare function globalTrustPath(globalAgentDir: string): string;
/**
 * Walk `cwd` and its ancestors, returning the nearest trust decision.
 *
 * A missing, unreadable, or malformed trust store yields `undefined` rather than an
 * error: rteam must never fail a chat launch because the operator's store is broken.
 * pi would report a hard error in that case, so rteam treats it as "unknown" and
 * leaves the decision to pi (chat) or isolates the run (RPC).
 */
export declare function readTrustEntry(globalAgentDir: string, cwd: string): {
    path: string;
    decision: boolean;
} | undefined;
export declare function readProjectTrustState(globalAgentDir: string, cwd: string): ProjectTrustState;
/**
 * Flags and effective mode for a launch.
 *
 * - `trusted`: pass `-a`. pi loads the project `.pi` settings/extensions/packages and
 *   project extensions may register tools or run arbitrary code.
 * - untrusted/unknown chat: pass **no** trust flag so pi can show its native `/trust`
 *   selector and persist the answer through the overlay's `trust.json` symlink.
 * - untrusted/unknown RPC and every `status` run: pass `-na` (fully isolated).
 */
export interface TrustLaunch {
    trusted: boolean;
    /** Trust flag to add to the pi argv (`["-a"]`, `["-na"]`, or `[]`). */
    flags: string[];
    state: ProjectTrustState;
}
export interface TrustLaunchOptions {
    /** Operator's global agent dir; defaults via {@link resolveGlobalAgentDir}. */
    globalAgentDir?: string;
    /** Workspace directory used for the trust lookup. */
    workspaceRoot: string;
    /** `--no-trust-project`: force isolation. */
    noTrustProject?: boolean;
    env?: NodeJS.ProcessEnv;
}
/**
 * Interactive chat: trusted -> `-a`; untrusted/unknown -> no trust flag, so pi's
 * native `/trust` selector runs and persists the answer.
 */
export declare function resolveChatTrust(options: TrustLaunchOptions): TrustLaunch;
/**
 * Headless RPC: trusted -> `-a`; untrusted/unknown -> `-na`.
 * There is no UI in RPC mode, so pi's `ask` default would resolve to false anyway;
 * passing `-na` makes the isolation explicit instead of implicit.
 */
export declare function resolveRpcTrust(options: TrustLaunchOptions): TrustLaunch;
/**
 * Read-only paths (`status`) never load project resources, even when the operator
 * trusted the project: a status check must not execute project extension code.
 */
export declare function resolveReadOnlyTrust(options: TrustLaunchOptions): TrustLaunch;
//# sourceMappingURL=project-trust.d.ts.map