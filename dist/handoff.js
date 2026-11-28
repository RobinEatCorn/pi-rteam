import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RteamError, asErrorMessage } from "./errors.js";
import { readJsonIfExists, writeJsonAtomicSync } from "./fs-utils.js";
export const HANDOFF_FILE = "handoff.json";
/** The extension and the chat wrapper share this path (also via RTEAM_HANDOFF_PATH). */
export function handoffPath(employeeDir) {
    return join(employeeDir, "sessions", HANDOFF_FILE);
}
export function readHandoff(employeeDir) {
    const path = handoffPath(employeeDir);
    const value = readJsonIfExists(path);
    if (value === undefined)
        return undefined;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new RteamError("HANDOFF_INVALID", `${path} must contain a JSON object`);
    }
    const record = value;
    if (typeof record.ok !== "boolean") {
        throw new RteamError("HANDOFF_INVALID", `${path}.ok must be true or false`);
    }
    if (record.reason !== undefined && typeof record.reason !== "string") {
        throw new RteamError("HANDOFF_INVALID", `${path}.reason must be a string`);
    }
    if (record.compactionId !== undefined && typeof record.compactionId !== "string") {
        throw new RteamError("HANDOFF_INVALID", `${path}.compactionId must be a string`);
    }
    if (record.continueWith !== undefined && typeof record.continueWith !== "string") {
        throw new RteamError("HANDOFF_INVALID", `${path}.continueWith must be a string`);
    }
    if (record.error !== undefined && typeof record.error !== "string") {
        throw new RteamError("HANDOFF_INVALID", `${path}.error must be a string`);
    }
    if (record.at !== undefined && typeof record.at !== "string" && typeof record.at !== "number") {
        throw new RteamError("HANDOFF_INVALID", `${path}.at must be a string or number`);
    }
    return {
        ok: record.ok,
        ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
        ...(typeof record.compactionId === "string" ? { compactionId: record.compactionId } : {}),
        ...(typeof record.continueWith === "string" ? { continueWith: record.continueWith } : {}),
        ...(typeof record.at === "string" || typeof record.at === "number" ? { at: record.at } : {}),
        ...(typeof record.error === "string" ? { error: record.error } : {}),
    };
}
export function writeHandoff(employeeDir, record) {
    const path = handoffPath(employeeDir);
    try {
        writeJsonAtomicSync(path, record, { overwrite: true, mode: 0o600 });
        return path;
    }
    catch (error) {
        throw new RteamError("HANDOFF_INVALID", `Could not write handoff ${path}: ${asErrorMessage(error)}`, {
            cause: error,
        });
    }
}
export function removeHandoff(employeeDir) {
    const path = handoffPath(employeeDir);
    if (!existsSync(path))
        return;
    try {
        rmSync(path, { force: true });
    }
    catch (error) {
        throw new RteamError("HANDOFF_INVALID", `Could not remove stale handoff ${path}: ${asErrorMessage(error)}`, {
            cause: error,
        });
    }
}
//# sourceMappingURL=handoff.js.map