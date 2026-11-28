/** Typed errors let the CLI print actionable messages without stack traces. */
export class RteamError extends Error {
    code;
    hint;
    constructor(code, message, options) {
        super(message, options?.cause === undefined ? undefined : { cause: options.cause });
        this.name = "RteamError";
        this.code = code;
        if (options?.hint !== undefined)
            this.hint = options.hint;
    }
}
export function isRteamError(error) {
    return error instanceof RteamError;
}
export function asErrorMessage(error) {
    if (error instanceof Error)
        return error.message;
    return String(error);
}
export function asErrorCode(error) {
    if (typeof error === "object" && error !== null && "code" in error) {
        const code = error.code;
        if (typeof code === "string")
            return code;
    }
    return undefined;
}
//# sourceMappingURL=errors.js.map