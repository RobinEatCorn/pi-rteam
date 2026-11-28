/** Valid pi thinking levels, ordered lowest to highest. */
export declare const THINKING_LEVELS: readonly ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** `off, minimal, low, medium, high, xhigh, max` */
export declare const THINKING_LEVELS_TEXT: string;
export declare function isThinkingLevel(value: unknown): value is ThinkingLevel;
/**
 * Validate a thinking level coming from a CLI flag, the agent tool, or a
 * settings patch. Throws `INVALID_INPUT` rather than silently ignoring a bad
 * value (pi itself only warns and then keeps the old level).
 */
export declare function parseThinkingLevel(value: unknown, field?: string): ThinkingLevel;
/**
 * Validate the `defaultThinkingLevel` key of a settings patch.
 * `null` is accepted (explicit "unset" for pi) and left untouched.
 */
export declare function validateDefaultThinkingLevelSetting(value: unknown): void;
export interface ConfiguredBehavior {
    /** `provider/model` when a provider is configured, otherwise the bare model id. */
    model?: string;
    provider?: string;
    modelId?: string;
    thinking?: ThinkingLevel;
}
/**
 * Read the employee-level behaviour overrides from `settings.json`.
 * Mirrors pi's `defaultProvider` / `defaultModel` / `defaultThinkingLevel`.
 */
export declare function readConfiguredBehavior(settings: Record<string, unknown>): ConfiguredBehavior;
/** Human-readable configured model, or `(not set)`. */
export declare function formatConfiguredModel(behavior: ConfiguredBehavior): string;
/** Human-readable configured thinking level, or `(not set)`. */
export declare function formatConfiguredThinking(behavior: ConfiguredBehavior): string;
//# sourceMappingURL=thinking.d.ts.map