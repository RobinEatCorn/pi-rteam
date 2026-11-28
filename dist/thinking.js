/**
 * pi thinking levels (pi 1.7.0) and rteam-side validation.
 *
 * Kept dependency-light: only `errors.ts` is imported, so this module can be
 * used by `types.ts`, `scaffold.ts`, `operations.ts`, the CLI, and the agent
 * extension without introducing a cycle.
 */
import { RteamError } from "./errors.js";
/** Valid pi thinking levels, ordered lowest to highest. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** `off, minimal, low, medium, high, xhigh, max` */
export const THINKING_LEVELS_TEXT = THINKING_LEVELS.join(", ");
export function isThinkingLevel(value) {
    return typeof value === "string" && THINKING_LEVELS.includes(value);
}
/**
 * Validate a thinking level coming from a CLI flag, the agent tool, or a
 * settings patch. Throws `INVALID_INPUT` rather than silently ignoring a bad
 * value (pi itself only warns and then keeps the old level).
 */
export function parseThinkingLevel(value, field = "thinking") {
    if (typeof value !== "string") {
        throw new RteamError("INVALID_INPUT", `${field} must be a string (${THINKING_LEVELS_TEXT})`);
    }
    const normalized = value.trim();
    if (!isThinkingLevel(normalized)) {
        throw new RteamError("INVALID_INPUT", `Invalid thinking level "${value}". Valid values: ${THINKING_LEVELS_TEXT}`);
    }
    return normalized;
}
/**
 * Validate the `defaultThinkingLevel` key of a settings patch.
 * `null` is accepted (explicit "unset" for pi) and left untouched.
 */
export function validateDefaultThinkingLevelSetting(value) {
    if (value === null)
        return;
    if (!isThinkingLevel(value)) {
        throw new RteamError("INVALID_INPUT", `Invalid settings.defaultThinkingLevel value. Valid values: ${THINKING_LEVELS_TEXT} (or null)`);
    }
}
/**
 * Read the employee-level behaviour overrides from `settings.json`.
 * Mirrors pi's `defaultProvider` / `defaultModel` / `defaultThinkingLevel`.
 */
export function readConfiguredBehavior(settings) {
    const result = {};
    const provider = settings.defaultProvider;
    const modelId = settings.defaultModel;
    if (typeof provider === "string" && provider.length > 0)
        result.provider = provider;
    if (typeof modelId === "string" && modelId.length > 0)
        result.modelId = modelId;
    if (result.provider !== undefined && result.modelId !== undefined) {
        result.model = `${result.provider}/${result.modelId}`;
    }
    else if (result.modelId !== undefined) {
        // pi resolves a bare model id; a provider alone is not a usable model spec.
        result.model = result.modelId;
    }
    if (isThinkingLevel(settings.defaultThinkingLevel))
        result.thinking = settings.defaultThinkingLevel;
    return result;
}
/** Human-readable configured model, or `(not set)`. */
export function formatConfiguredModel(behavior) {
    return behavior.model ?? "(not set)";
}
/** Human-readable configured thinking level, or `(not set)`. */
export function formatConfiguredThinking(behavior) {
    return behavior.thinking ?? "(not set)";
}
//# sourceMappingURL=thinking.js.map