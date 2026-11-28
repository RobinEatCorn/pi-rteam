import { closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { RteamError, asErrorMessage } from "./errors.js";
export function ensureDir(path) {
    mkdirSync(path, { recursive: true });
}
export function pathExists(path) {
    return existsSync(path);
}
export function readTextFile(path) {
    try {
        return readFileSync(path, "utf8");
    }
    catch (error) {
        throw new RteamError("INVALID_INPUT", `Cannot read ${path}: ${asErrorMessage(error)}`, { cause: error });
    }
}
export function readTextFileIfExists(path) {
    if (!existsSync(path))
        return undefined;
    return readTextFile(path);
}
export function readJsonFile(path) {
    const text = readTextFile(path);
    try {
        return JSON.parse(text);
    }
    catch (error) {
        throw new RteamError("INVALID_INPUT", `Invalid JSON in ${path}: ${asErrorMessage(error)}`, { cause: error });
    }
}
export function readJsonIfExists(path) {
    if (!existsSync(path))
        return undefined;
    return readJsonFile(path);
}
function fsyncDirectoryBestEffort(dir) {
    let fd;
    try {
        fd = openSync(dir, "r");
        fsyncSync(fd);
    }
    catch {
        // Directory fsync is not available on every platform/filesystem.
    }
    finally {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            }
            catch {
                // ignore
            }
        }
    }
}
/**
 * Write a file without exposing a partially-written target.
 *
 * The temp file lives in the same directory so the final operation is an atomic
 * rename (overwrite) or hard link (exclusive create). The latter fails with
 * EEXIST instead of silently replacing an existing generation file.
 */
export function writeFileAtomicSync(path, content, options = {}) {
    const overwrite = options.overwrite ?? true;
    const directory = dirname(path);
    ensureDir(directory);
    const tmp = join(directory, `.${basename(path)}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
    let fd;
    try {
        fd = openSync(tmp, "wx", options.mode ?? 0o600);
        writeFileSync(fd, content, "utf8");
        fsyncSync(fd);
        closeSync(fd);
        fd = undefined;
        if (overwrite) {
            renameSync(tmp, path);
        }
        else {
            linkSync(tmp, path);
            unlinkSync(tmp);
        }
        fsyncDirectoryBestEffort(directory);
    }
    catch (error) {
        if (fd !== undefined) {
            try {
                closeSync(fd);
            }
            catch {
                // ignore
            }
        }
        try {
            rmSync(tmp, { force: true });
        }
        catch {
            // ignore
        }
        if (error instanceof RteamError)
            throw error;
        throw new RteamError("ATOMIC_WRITE_FAILED", `Cannot write ${path} atomically: ${asErrorMessage(error)}`, { cause: error });
    }
}
export function writeJsonAtomicSync(path, value, options = {}) {
    const pretty = options.pretty ?? true;
    const content = `${JSON.stringify(value, null, pretty ? 2 : 0)}\n`;
    writeFileAtomicSync(path, content, options);
}
export function removeFileIfExists(path) {
    try {
        rmSync(path, { force: true });
    }
    catch {
        // ignore cleanup failures
    }
}
export function isPlainObject(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}
/** Deep merge plain objects; arrays and null replace the previous value. */
export function deepMerge(base, override) {
    const result = { ...base };
    for (const [key, value] of Object.entries(override)) {
        if (value === undefined)
            continue;
        const previous = result[key];
        result[key] = isPlainObject(previous) && isPlainObject(value) ? deepMerge(previous, value) : value;
    }
    return result;
}
export function resolveFrom(baseDir, ...parts) {
    return resolve(baseDir, ...parts);
}
export function assertPathInside(parent, child, label = "path") {
    const relative = relativeInside(parent, child);
    if (relative === undefined) {
        throw new RteamError("INVALID_INPUT", `${label} must be inside ${parent}: ${child}`);
    }
}
/** Return a relative path when child is inside parent, otherwise undefined. */
export function relativeInside(parent, child) {
    const normalizedParent = resolve(parent);
    const normalizedChild = resolve(child);
    const rel = process.platform === "win32"
        ? relative(normalizedParent.toLowerCase(), normalizedChild.toLowerCase())
        : relative(normalizedParent, normalizedChild);
    if (rel === "")
        return "";
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
        return undefined;
    return rel;
}
//# sourceMappingURL=fs-utils.js.map