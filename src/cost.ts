import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { join } from "node:path";
import type { Diagnostic, LoadedEmployee } from "./types.js";
import { asErrorMessage } from "./errors.js";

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

/** Read chunk size for the line scanner. Generations are 1-8 MB in practice. */
const READ_CHUNK_BYTES = 256 * 1024;

function warning(code: string, message: string): Diagnostic {
  return { severity: "warning", code, message };
}

/**
 * Extract the billable total from a pi `Usage.cost`.
 *
 * pi 1.7 writes an object (`{input, output, cacheRead, cacheWrite, total}`); older
 * or third-party sessions may carry a plain number. Anything else counts as
 * "unknown" rather than as zero, so callers can report it.
 */
export function costTotalOf(usage: unknown): number | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const cost = (usage as { cost?: unknown }).cost;
  if (typeof cost === "number") return Number.isFinite(cost) ? cost : undefined;
  if (typeof cost === "object" && cost !== null) {
    const total = (cost as { total?: unknown }).total;
    if (typeof total === "number" && Number.isFinite(total)) return total;
  }
  return undefined;
}

/** `$0.1234` — the same precision the rest of the CLI uses. */
export function formatCost(total: number): string {
  if (!Number.isFinite(total)) return "-";
  return `$${total.toFixed(4)}`;
}

/**
 * Map one session entry to the usage object that pi bills for it, or
 * `undefined` when the entry carries no usage at all.
 */
function usageOfEntry(entry: Record<string, unknown>): unknown {
  const type = entry.type;
  if (type === "message") {
    const message = entry.message;
    if (typeof message !== "object" || message === null) return undefined;
    const role = (message as { role?: unknown }).role;
    if (role !== "assistant" && role !== "toolResult") return undefined;
    return (message as { usage?: unknown }).usage;
  }
  if (type === "compaction" || type === "branch_summary" || type === "usage") {
    return entry.usage;
  }
  return undefined;
}

/**
 * Scan every recorded generation of an employee and return the deduplicated
 * cost. Never throws: a broken file becomes a warning and the rest still counts.
 */
export function scanEmployeeCost(employee: LoadedEmployee): EmployeeCostScan {
  const scan: EmployeeCostScan = {
    totalCost: 0,
    generationsScanned: 0,
    generationsMissing: 0,
    entriesCounted: 0,
    duplicatesSkipped: 0,
    missingCostEntries: 0,
    missingIdEntries: 0,
    malformedLines: 0,
    warnings: [],
  };
  const seen = new Set<string>();
  let fileIndex = 0;

  for (const record of employee.metadata.generation.generations) {
    fileIndex += 1;
    const path = join(employee.employeeDir, record.file);
    if (!existsSync(path)) {
      scan.generationsMissing += 1;
      scan.warnings.push(
        warning(
          "cost-generation-missing",
          `Generation ${record.index} (${record.file}) is missing; its cost is not counted`,
        ),
      );
      continue;
    }

    let bytesRead = 0;
    try {
      bytesRead = forEachLineSync(path, (line, isLastLineWithoutNewline) => {
        // Blank lines are not malformed; only non-empty invalid JSON counts.
        if (line.trim().length === 0) return;
        const entry = parseEntry(line);
        if (entry === undefined) {
          if (isLastLineWithoutNewline) return; // torn write of the live generation
          scan.malformedLines += 1;
          return;
        }
        const usage = usageOfEntry(entry);
        if (usage === undefined || usage === null) return;

        const rawId = entry.id;
        const id = typeof rawId === "string" && rawId.length > 0 ? rawId : undefined;
        if (id === undefined) {
          // Cannot dedupe an id-less entry: count it exactly once and warn.
          scan.missingIdEntries += 1;
        } else {
          if (seen.has(id)) {
            scan.duplicatesSkipped += 1;
            return;
          }
          seen.add(id);
        }

        const total = costTotalOf(usage);
        scan.entriesCounted += 1;
        if (total === undefined) {
          scan.missingCostEntries += 1;
          return;
        }
        scan.totalCost += total;
      });
      if (bytesRead > 0) scan.generationsScanned += 1;
    } catch (error) {
      scan.warnings.push(
        warning("cost-unreadable", `Could not read ${record.file}: ${asErrorMessage(error)}`),
      );
    }
  }

  if (scan.malformedLines > 0) {
    scan.warnings.push(
      warning(
        "cost-malformed-lines",
        `${scan.malformedLines} malformed session line(s) were skipped while summing cost`,
      ),
    );
  }
  if (scan.missingIdEntries > 0) {
    scan.warnings.push(
      warning(
        "cost-missing-id",
        `${scan.missingIdEntries} session entry/entries have no id; each was counted once without deduplication`,
      ),
    );
  }
  if (scan.missingCostEntries > 0) {
    scan.warnings.push(
      warning(
        "cost-missing-cost",
        `${scan.missingCostEntries} session entry/entries carry usage without a numeric cost and were counted as 0`,
      ),
    );
  }
  if (scan.duplicatesSkipped > 0) {
    scan.warnings.push(
      warning(
        "cost-duplicate-entries",
        `${scan.duplicatesSkipped} entry/entries were copied into later generations and counted once`,
      ),
    );
  }
  return scan;
}

function parseEntry(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const value = JSON.parse(trimmed) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Read a file in fixed-size chunks and hand complete lines to `onLine`.
 *
 * The last line is reported with `isLastLineWithoutNewline` when the file does
 * not end with a newline, which is how a generation that is being written right
 * now can look. Returns the number of bytes read.
 */
function forEachLineSync(
  path: string,
  onLine: (line: string, isLastLineWithoutNewline: boolean) => void,
): number {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
    // Decode incrementally: a read chunk may end in the middle of a UTF-8
    // sequence, and `Buffer.toString` would replace those bytes with U+FFFD,
    // corrupting the JSON line (session text is often non-ASCII).
    const decoder = new StringDecoder("utf8");
    let carry = "";
    let bytes = 0;
    const consume = (text: string): void => {
      const parts = text.split("\n");
      carry = parts.pop() ?? "";
      for (const part of parts) onLine(part, false);
    };
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      bytes += read;
      consume(carry + decoder.write(buffer.subarray(0, read)));
    }
    const tail = decoder.end();
    if (tail.length > 0) consume(carry + tail);
    if (carry.length > 0) onLine(carry, true);
    return bytes;
  } finally {
    closeSync(fd);
  }
}
