import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SESSION_VERSION, } from "./types.js";
import { RteamError, asErrorMessage } from "./errors.js";
import { ensureDir, writeFileAtomicSync } from "./fs-utils.js";
import { assertGenerationFile, generationFileName, validateGenerationIndex } from "./names.js";
export function createSessionHeader(workspaceRoot, options = {}) {
    const header = {
        type: "session",
        version: SESSION_VERSION,
        id: options.id ?? randomUUID(),
        timestamp: options.timestamp ?? new Date().toISOString(),
        cwd: workspaceRoot,
    };
    if (options.parentSession !== undefined)
        header.parentSession = options.parentSession;
    return header;
}
export function serializeSessionHeader(header) {
    return `${JSON.stringify(header)}\n`;
}
export function validateSessionHeader(value, source = "session") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new RteamError("GENERATION_INVALID", `${source} header must be a JSON object`);
    }
    const record = value;
    if (record.type !== "session") {
        throw new RteamError("GENERATION_INVALID", `${source} header.type must be "session"`);
    }
    if (record.version !== SESSION_VERSION) {
        throw new RteamError("GENERATION_INVALID", `${source} header.version must be ${SESSION_VERSION}, got ${String(record.version)}`);
    }
    for (const field of ["id", "timestamp", "cwd"]) {
        if (typeof record[field] !== "string" || record[field].length === 0) {
            throw new RteamError("GENERATION_INVALID", `${source} header.${field} must be a non-empty string`);
        }
    }
    if (record.parentSession !== undefined && typeof record.parentSession !== "string") {
        throw new RteamError("GENERATION_INVALID", `${source} header.parentSession must be a string`);
    }
    return {
        type: "session",
        version: SESSION_VERSION,
        id: record.id,
        timestamp: record.timestamp,
        cwd: record.cwd,
        ...(typeof record.parentSession === "string" ? { parentSession: record.parentSession } : {}),
    };
}
export function readSessionHeader(path) {
    const text = readFileSync(path, "utf8");
    const firstLine = text.split("\n", 1)[0] ?? "";
    let value;
    try {
        value = JSON.parse(firstLine);
    }
    catch (error) {
        throw new RteamError("GENERATION_INVALID", `${path} has an invalid session header: ${asErrorMessage(error)}`, {
            cause: error,
        });
    }
    return validateSessionHeader(value, path);
}
/** Parse a v3 session file line-by-line; malformed lines are counted, not silently ignored. */
export function inspectSessionFile(path) {
    const text = readFileSync(path, "utf8");
    const lines = text.split("\n");
    let header;
    const entries = [];
    let invalidLines = 0;
    let compactionCount = 0;
    let lastEntryTimestamp;
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (line === undefined || line.trim() === "")
            continue;
        let value;
        try {
            value = JSON.parse(line);
        }
        catch {
            invalidLines += 1;
            continue;
        }
        if (index === 0) {
            header = validateSessionHeader(value, path);
            continue;
        }
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            invalidLines += 1;
            continue;
        }
        const entry = value;
        if (typeof entry.type !== "string") {
            invalidLines += 1;
            continue;
        }
        entries.push(entry);
        if (entry.type === "compaction")
            compactionCount += 1;
        if (typeof entry.timestamp === "string")
            lastEntryTimestamp = entry.timestamp;
    }
    if (!header) {
        throw new RteamError("GENERATION_INVALID", `${path} is empty or has no session header`);
    }
    return {
        header,
        entries,
        invalidLines,
        compactionCount,
        ...(lastEntryTimestamp === undefined ? {} : { lastEntryTimestamp }),
    };
}
export function createInitialGeneration(input) {
    const index = validateGenerationIndex(input.index ?? 1);
    const file = generationFileName(index);
    const path = join(input.employeeDir, file);
    ensureDir(join(input.employeeDir, "sessions"));
    const timestamp = (input.now ?? new Date()).toISOString();
    const header = createSessionHeader(input.workspaceRoot, {
        timestamp,
        ...(input.id === undefined ? {} : { id: input.id }),
    });
    writeFileAtomicSync(path, serializeSessionHeader(header), { overwrite: false, mode: 0o600 });
    return {
        record: {
            index,
            file,
            status: "current",
            createdAt: timestamp,
            parentFile: null,
            compactionId: null,
            reason: "initial",
        },
        file,
        header,
    };
}
export function inspectGeneration(employeeDir, record) {
    const file = assertGenerationFile(record.file);
    const absolutePath = join(employeeDir, file);
    if (!existsSync(absolutePath)) {
        return {
            record,
            absolutePath,
            exists: false,
            size: 0,
            valid: false,
            entryCount: 0,
            compactionCount: 0,
            error: "generation file is missing",
        };
    }
    try {
        const size = statSync(absolutePath).size;
        const inspection = inspectSessionFile(absolutePath);
        return {
            record,
            absolutePath,
            exists: true,
            size,
            valid: inspection.invalidLines === 0,
            header: inspection.header,
            entryCount: inspection.entries.length,
            compactionCount: inspection.compactionCount,
            ...(inspection.lastEntryTimestamp === undefined
                ? {}
                : { lastEntryTimestamp: inspection.lastEntryTimestamp }),
            ...(inspection.invalidLines === 0
                ? {}
                : { error: `${inspection.invalidLines} malformed line(s)` }),
        };
    }
    catch (error) {
        return {
            record,
            absolutePath,
            exists: true,
            size: 0,
            valid: false,
            entryCount: 0,
            compactionCount: 0,
            error: asErrorMessage(error),
        };
    }
}
//# sourceMappingURL=generation.js.map