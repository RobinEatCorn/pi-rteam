export interface AtomicWriteOptions {
    /** Replace an existing file atomically. Defaults to true. */
    overwrite?: boolean;
    /** File mode for newly created files. */
    mode?: number;
}
export interface AtomicJsonWriteOptions extends AtomicWriteOptions {
    /** Pretty-print with two spaces. Defaults to true. */
    pretty?: boolean;
}
export declare function ensureDir(path: string): void;
export declare function pathExists(path: string): boolean;
export declare function readTextFile(path: string): string;
export declare function readTextFileIfExists(path: string): string | undefined;
export declare function readJsonFile(path: string): unknown;
export declare function readJsonIfExists(path: string): unknown | undefined;
/**
 * Write a file without exposing a partially-written target.
 *
 * The temp file lives in the same directory so the final operation is an atomic
 * rename (overwrite) or hard link (exclusive create). The latter fails with
 * EEXIST instead of silently replacing an existing generation file.
 */
export declare function writeFileAtomicSync(path: string, content: string, options?: AtomicWriteOptions): void;
export declare function writeJsonAtomicSync(path: string, value: unknown, options?: AtomicJsonWriteOptions): void;
export declare function removeFileIfExists(path: string): void;
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
/** Deep merge plain objects; arrays and null replace the previous value. */
export declare function deepMerge<T extends Record<string, unknown>>(base: T, override: Record<string, unknown>): T;
export declare function resolveFrom(baseDir: string, ...parts: string[]): string;
export declare function assertPathInside(parent: string, child: string, label?: string): void;
/** Return a relative path when child is inside parent, otherwise undefined. */
export declare function relativeInside(parent: string, child: string): string | undefined;
//# sourceMappingURL=fs-utils.d.ts.map