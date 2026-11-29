#!/usr/bin/env node
import type { ContextUsage } from "./runtime.js";
/**
 * CONTEXT column. Only a finite number is a percentage; `null` (pi could not
 * estimate the context after a compaction) and a missing value (the model has no
 * `contextWindow`) both render as `-`. A real `0%` must stay `0%`.
 */
export declare function formatContext(usage: Pick<ContextUsage, "percent"> | undefined): string;
export declare function main(argv?: string[]): Promise<number>;
//# sourceMappingURL=cli.d.ts.map