import type { Diagnostic, LoadedEmployee } from "./types.js";
/**
 * Cross-generation cost accounting.
 *
 * rteam keeps one session file per generation and each new generation **copies**
 * the retained entries verbatim (`buildGenerationFromCompaction` -> `copyEntry`),
 * including their `id`. Scanning every generation therefore double-counts unless
 * entries are deduplicated by id — measured at 20-27% on real employees.
 *
 * The cost sources mirror pi's own `getSessionStats()` so `totalCost` answers the
 * same question as `status.cost`, only across all generations:
 *
 *   - assistant messages            `message.usage` (role === "assistant")
 *   - tool results with usage       `message.usage` (role === "toolResult")
 *   - compaction / branch summary   `entry.usage`
 *   - usage entries (cache warm)    `entry.usage`
 *
 * Only cost fields are read; the scanner never mutates a session.
 */
export interface EmployeeCostScan {
    /** Deduplicated total cost across every recorded generation (USD). */
    totalCost: number;
    /** Generation files that were read. */
    generationsScanned: number;
    /** Generations recorded in employee.json whose file is missing. */
    generationsMissing: number;
    /** Deduplicated entries that carried a usage object. */
    entriesCounted: number;
    /** Entries skipped because their id was already counted (generation copies). */
    duplicatesSkipped: number;
    /** Entries with usage but no usable cost value. */
    missingCostEntries: number;
    /** Entries without an `id`; counted once each and never deduplicated. */
    missingIdEntries: number;
    /** Lines that were not valid JSON (a torn trailing line is ignored silently). */
    malformedLines: number;
    warnings: Diagnostic[];
}
/**
 * Extract the billable total from a pi `Usage.cost`.
 *
 * pi 1.7 writes an object (`{input, output, cacheRead, cacheWrite, total}`); older
 * or third-party sessions may carry a plain number. Anything else counts as
 * "unknown" rather than as zero, so callers can report it.
 */
export declare function costTotalOf(usage: unknown): number | undefined;
/** `$0.1234` — the same precision the rest of the CLI uses. */
export declare function formatCost(total: number): string;
/**
 * Scan every recorded generation of an employee and return the deduplicated
 * cost. Never throws: a broken file becomes a warning and the rest still counts.
 */
export declare function scanEmployeeCost(employee: LoadedEmployee): EmployeeCostScan;
//# sourceMappingURL=cost.d.ts.map