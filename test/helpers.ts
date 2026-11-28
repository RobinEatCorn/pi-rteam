import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initCompany } from "../src/company.js";
import { recruitEmployee } from "../src/scaffold.js";
import type { RecruitEmployeeInput } from "../src/types.js";

export interface TestWorkspace {
  root: string;
  globalAgentDir: string;
  cleanup(): void;
}

export function makeWorkspace(prefix = "rteam-test-"): TestWorkspace {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const globalAgentDir = join(root, "global-agent");
  mkdirSync(globalAgentDir, { recursive: true });
  writeFileSync(join(globalAgentDir, "auth.json"), '{"provider":"test"}\n', "utf8");
  writeFileSync(join(globalAgentDir, "models.json"), '{"models":[]}\n', "utf8");
  initCompany({ workspaceRoot: root, now: new Date("2026-01-02T03:04:05.000Z") });
  return {
    root,
    globalAgentDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export function recruitTestEmployee(
  workspace: TestWorkspace,
  name = "alice",
  input: Partial<RecruitEmployeeInput> = {},
) {
  return recruitEmployee(
    {
      name,
      description: "test employee",
      ...input,
    },
    {
      workspaceRoot: workspace.root,
      globalAgentDir: workspace.globalAgentDir,
      now: new Date("2026-01-02T03:04:05.000Z"),
    },
  );
}

export function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

export function readText(path: string): string {
  return readFileSync(path, "utf8");
}
