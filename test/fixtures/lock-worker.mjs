import { appendFileSync } from "node:fs";
import { createEmployeeLock } from "../../dist/lock.js";

const [companyDir, employee, logPath, holdMsRaw, id] = process.argv.slice(2);
const holdMs = Number(holdMsRaw ?? 100);
const lock = createEmployeeLock(companyDir, employee, { pollMs: 10, staleMs: 2_000 });
await lock.acquire();
const start = Date.now();
appendFileSync(logPath, `${JSON.stringify({ id, event: "start", at: start })}\n`);
await new Promise((resolve) => setTimeout(resolve, holdMs));
appendFileSync(logPath, `${JSON.stringify({ id, event: "end", at: Date.now() })}\n`);
await lock.release();
