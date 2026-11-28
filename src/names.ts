import { DEFAULT_EMPLOYEE_NAME_RE } from "./types.js";
import { RteamError } from "./errors.js";

const GENERATION_FILE_RE = /^sessions\/gen-(\d{4,})\.jsonl$/;
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function validateEmployeeName(name: string): string {
  if (typeof name !== "string" || name.length === 0) {
    throw new RteamError("INVALID_NAME", "Employee name is required");
  }
  if (name !== name.trim()) {
    throw new RteamError("INVALID_NAME", `Employee name must not have surrounding whitespace: "${name}"`);
  }
  if (!DEFAULT_EMPLOYEE_NAME_RE.test(name)) {
    throw new RteamError(
      "INVALID_NAME",
      `Invalid employee name "${name}". Use 1-32 lowercase letters, digits, "_" or "-", starting with a letter.`,
    );
  }
  return name;
}

export function validateSkillName(name: string): string {
  if (typeof name !== "string" || !SKILL_NAME_RE.test(name)) {
    throw new RteamError(
      "SKILL_INVALID",
      `Invalid skill name "${name}". Use 1-64 lowercase letters, digits, "_" or "-".`,
    );
  }
  return name;
}

export function validateGenerationIndex(index: number): number {
  if (!Number.isSafeInteger(index) || index < 1) {
    throw new RteamError("GENERATION_INVALID", `Generation index must be a positive integer: ${index}`);
  }
  return index;
}

export function generationFileName(index: number): string {
  return `sessions/gen-${String(validateGenerationIndex(index)).padStart(4, "0")}.jsonl`;
}

export function generationIndexFromFile(file: string): number | undefined {
  const match = GENERATION_FILE_RE.exec(file);
  if (!match?.[1]) return undefined;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) && index >= 1 ? index : undefined;
}

export function assertGenerationFile(file: string): string {
  if (typeof file !== "string" || !GENERATION_FILE_RE.test(file)) {
    throw new RteamError(
      "GENERATION_INVALID",
      `Generation file must match sessions/gen-XXXX.jsonl (relative to employee dir): ${String(file)}`,
    );
  }
  return file;
}

export function nextGenerationIndex(current: number): number {
  return validateGenerationIndex(current) + 1;
}
