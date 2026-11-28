# rteam 员工改名与跨代总费用 — 实现报告（TG2–TG4）

> 状态：**实现完成，全部检查通过，未 commit。**
> 基线：HEAD `dde9d7a`（本次改动全部未提交）。pi 1.7.0，Node 24.16.0。
> 计划：`plan/rteam-rename-total-cost.md`；TG1 探查：`plan/rteam-rename-total-cost-probe-report.md`。

## 1. 结论速览

| 项 | 结果 |
| --- | --- |
| `rteam rename <old> <new>` + agent `rename` action | ✅ 硬改名、idle-only、无 alias、历史不重写 |
| 非阻塞 `FifoLock.tryAcquire()` | ✅ 单次尝试、支持 `staleMs`、不等待、自动清理死进程残留 |
| 旧锁作用域 tombstone | ✅ 原地保留，从不删除/移动/清理 |
| 跨代去重总费用 | ✅ 对齐 pi `getSessionStats` 的 4 类 usage，按 entry id 去重 |
| `status` `COST` 列 / `totalCost` / `show` 总费用 | ✅ 列插在 `CONFIG` 之后，`$0.0000` / `-` |
| 门禁 | typecheck ✅ · **243/243** 测试 ✅ · compile ✅ · check-dist ✅ · acceptance **PASS** ✅ |

没有触发"立即停止"条件（`parentSession` 不影响 resume；锁等待者可安全处理；`tryAcquire` 可靠；去重与 pi 逐位一致）。

## 2. 改动文件

### 新增源码

| 文件 | 行数 | 内容 |
| --- | --- | --- |
| `src/rename.ts` | 264 | `renameEmployee()` 事务核心（**调用方必须已持有锁**）、`rollbackRename()`（导出仅供测试）、`describeAbandonedLockScope()` 释放后检查 |
| `src/cost.ts` | 245 | `scanEmployeeCost()`、`costTotalOf()`、`formatCost()`、分块逐行读取 |

### 修改源码

| 文件 | 变更 |
| --- | --- |
| `src/lock.ts` (+96/−20) | 新增 `FifoLock.tryAcquire(options)`；抽出 `createTicket()`/`currentTicketName()` 供 `acquire` 与 `tryAcquire` 共用；`ticketName` 字段 |
| `src/types.ts` (+5) | `EmployeeLock.tryAcquire` |
| `src/management.ts` (+65) | `renameEmployeeLocked()`：company 锁（默认 30 s）→ `tryAcquire(old, staleMs:0)` → 忙则 `EMPLOYEE_BUSY`；释放后补 `describeAbandonedLockScope` 警告 |
| `src/scaffold.ts` (+21/−1) | 导出 `RTEAM_GENERATED_MARKER`、新增 `isGeneratedAgentExtension(employeeDir)` |
| `src/errors.ts` (+2) | 新错误码 `EMPLOYEE_BUSY`、`EMPLOYEE_EXTENSION_CUSTOM` |
| `src/cli.ts` (+62/−3) | `rteam rename <old> <new> [--lock-timeout] [--json]`、HELP；`status` `COST` 列；`show` 总费用 + 成本 warning |
| `src/runtime.ts` (+24) | `EmployeeStatus.totalCost?`、`costWarnings?`；`getEmployeeStatus` 内 try/catch 扫描（失败只降级） |
| `src/employee.ts` (+5) | `EmployeeDetails.costScan` |
| `src/agent-extension.ts` (+48/−1) | `rename` action（schema/ACTIONS/description/guidelines）、`RteamAgentOperations.renameEmployeeLocked` |
| `dist/**` | 重新编译（含 `dist/rename.*`、`dist/cost.*`） |

### 新增测试

| 文件 | 测试数 | 覆盖 |
| --- | --- | --- |
| `test/lock-try-acquire.test.ts` | 5 | 空闲获取/释放后干净、活持有者（不等待）、活 waiter 排队、`staleMs:0` 恢复死 owner+ticket、abort 不建 ticket |
| `test/rename.test.ts` | 10 | 正常改名 + session sha256 不变 + 扩展身份 + tombstone + overlay 删除；冲突/同名/非法名/不存在；自定义扩展拒绝；busy+queued → `EMPLOYEE_BUSY` 且空闲后可成功；inactive 保留状态；`rollbackRename`；写入失败回滚后仍可用；旧扩展缺失时回滚会删除新生成扩展；核心函数直接调用 |
| `test/cost.test.ts` | 9 | 四类 usage 求和、跨代去重、同文件重复 id、数字/对象/缺失/NaN cost、缺文件+坏行+半行、无 id、超单块大文件（2000 条 > 256 KB）、UTF-8 跨 256 KiB 分块与空行、`formatCost` |
| `test/cli-rename.test.ts` | 4 | 正常/`--json`/busy/参数与 `--lock-timeout` |
| `test/cli-total-cost.test.ts` | 4 | `status` 表头与 `COST`、`--json` `cost` vs `totalCost`、`show` 文本与 JSON、坏 generation 只 warning、改名后总费用不变 |
| `test/agent-extension.test.ts` | +2 | `rename` 真实事务、自改名拒绝、缺 `name`、冲突、busy 快速失败；`show` 输出 `totalCost` |

测试数 **209 → 243（+34）**。

> 复核补充：planner 额外修复了 cost 分块扫描的 UTF-8 边界（改用 `StringDecoder`）和空行误报，并补了“旧扩展缺失时回滚删除新扩展”的测试；agent `show` 也输出 `totalCost`。复核后 243/243、typecheck、compile、check-dist、acceptance 均通过。

## 3. 关键设计决策与证据

### 3.1 `tryAcquire`（TG1 修正 1）

探查发现 `acquire({timeoutMs:1})` 在空闲锁上 10 次里 4 次误报 `LOCK_TIMEOUT`。实现为真正的单次尝试：

```
createTicket() -> cleanStale(staleMs) -> 不是队首? 删 ticket 返回 undefined
               -> tryAcquireHeld() -> 再确认仍是队首（否则交回）-> startHeartbeat
```

- 不等待、不轮询；`staleMs: 0` 让崩溃残留（死 owner + 死 ticket）在同一次尝试中被清理。
- 队列非空时自己的 ticket 被删除，**不影响**已排队的 waiter（测试断言票数不变）。
- 事务顺序 company → employee，且 employee 为非阻塞，因此与 `delegate`/`fire` 不可能死锁。

### 3.2 事务与回滚（TG1 修正 3）

顺序：校验 → `renameSync` → 写预生成的 `employee.json` → 写预生成的扩展文本 → `loadEmployee(new)` 复验 → 释放锁 → 删旧 overlay → 释放后检查旧锁作用域。

- move 前预渲染 metadata 与扩展文本，把"两个名字都不可用"的窗口压到两次原子写。
- 任一写/复验失败 → `rollbackRename`：先 move 回，再写回捕获的 metadata 字节与扩展字节；回滚本身失败则抛 `INVALID_INPUT` 并附手工修复指引（不假装成功）。
- 旧 overlay 在事务成功后才删（按旧名，不依赖旧目录存在），失败只 warning。
- 实测（`test/rename.test.ts`）：`extensions/` 只读时扩展写失败 → 目录移回、metadata 还原、员工在原名下仍可加载。

### 3.3 旧锁 tombstone（TG1 修正 2）

`rename` 从不触碰 `.rteam/locks/<old>`。TG1 已证明：删除或移动锁目录会让已排队的 waiter 永久悬挂（`delegate` 默认无限等待）。释放后若仍有活持有者/排队者，只发 `lock-scope-waiters` warning（自己的 ticket 已删除，不会误报）。

### 3.4 费用口径（TG1 修正 4）

`scanEmployeeCost` 累加四类来源（与 pi `getSessionStats` 一致）：assistant message、带 usage 的 toolResult、`compaction`/`branch_summary`、`usage` 条目；`cost.total` 优先、数字次之、`Number.isFinite` 过滤；**先按 `entry.id` 去重再取值**；无 id 各计一次并 warning；末尾无换行的半行静默跳过。

真实验证（冻结快照逐文件对比 pi RPC）：

| 文件 | pi `cost` | 本扫描 | 差 |
| --- | --- | --- | --- |
| planner gen-0001 | 0.672226 | 0.672226 | 0 |
| planner gen-0002 | 0.763287 | 0.763287 | 0 |
| planner gen-0003 | 0.824485 | 0.824485 | 0 |
| planner gen-0004 | 0.465112 | 0.465112 | 0 |

去重效果（同一快照）：planner 朴素 2.725109 → 去重 **1.988814（−27.0%）**；investigator 2.234429 → 2.077099（−7.0%）；重复 id 的费用值 100% 一致。

### 3.5 真实 pi 1.7 端到端（`/tmp/rename-real`）

| 步骤 | 输出 |
| --- | --- |
| `rteam delegate alice --task "Reply with exactly: SMOKE-OK"` | `SMOKE-OK`，usage `$0.0004` |
| `status alice --json` | `cost=0.000422604`，`totalCost=0.000422604` |
| `rteam rename alice carol` | `Renamed alice -> carol`，`Directory: …/employees/carol` |
| `status carol --json` | 同金额，`sessionFile …/employees/carol/sessions/gen-0001.jsonl` |
| `status --all` 表格 | `carol yes no 1 deepseek/deepseek-v4-flash medium - $0.0004 0.3115% …` |
| `show carol` | `Total cost: $0.0004 (all generations, deduplicated)` |
| `rteam delegate carol --task "…SECOND-OK"` | `SECOND-OK`（**改名后真实 pi 仍通过重写后的扩展正常运行**） |
| `status carol --json` | `cost=0.000787948`，`totalCost=0.000787948` |
| `show alice` | `Employee "alice" does not exist`（无 alias） |
| `ls .rteam/locks` | `.company carol alice`（旧名 tombstone 保留） |
| `extensions/rteam-agent.ts` | `"employee": "carol"`、`"employeeDir": ".../employees/carol"` |

### 3.6 真实多代数据经 CLI（`/tmp/cost-real`）

把 investigator 的 2 个真实 generation 复刻成一个新员工后：

```
$ rteam status bob --json
cost_current_session = 0.15732957      # 只剩 gen-0002
totalCost            = 2.07709902      # 2 代去重（与 TG1 独立探针 2.077099 完全一致）
costWarnings         = [cost-duplicate-entries] "47 entry/entries were copied into later generations and counted once"

$ rteam status bob
NAME  ACTIVE BUSY GEN MODEL                 THINKING CONFIG COST     CONTEXT   ACTIVITY
bob   yes    no   2   deepseek/deepseek-flash max      -      $2.0771  6.85…%    …
```

### 3.7 扫描成本

整仓 14.8 MB / 13 文件 / 6 员工 ≈ **0.36 s**（含 Node 启动）；单员工 3–63 ms。`status` 每员工本来就要起一次 pi RPC（~0.5–1 s），扫描成本可忽略。分块读取（256 KB）避免把大文件 `split` 成数组。

## 4. 门禁结果

```
$ npm run typecheck                 -> 无诊断
$ npx tsx --test test/*.test.ts     -> tests 243 | pass 243 | fail 0   (~109s)
$ npm run compile                   -> exit 0
$ npm run check-dist                -> dist/ matches a clean build of src/
$ npm run acceptance                -> PASS
```

未运行 `npm test`（pretest 会重写已跟踪的 `dist/`）。未进行任何 commit。

## 5. 未验证 / 风险

1. **真实 TUI**：`rteam chat` 改名后的 overlay 重建、`/resume` 列表（重命名员工的各代显示为并列根节点）、`COST` 列在真实终端下的对齐——全部标 ⏳（`docs/acceptance.md` §14.3，5 项）。
2. **`status` 并发窗口**：`list/show/status/history` 不取锁，改名期间（`renameSync` → metadata 写入，~1–2 ms）可能看到一行 ERROR。已在 README 已知限制中说明，未做原子化改造。
3. **回滚失败路径**只能给出人工修复指引；没有自动"从半完成态恢复"的命令（例如"新目录名 + 旧 metadata"）。`test/rename.test.ts` 只覆盖回滚成功与"报告后员工仍可用"两种。
4. **`tryAcquire` 与跨主机**：依赖同机 `pidAlive`；跨主机/网络文件系统未验证（与既有锁一致的既有边界）。
5. **费用口径的 provider 差异**：`cost.total` 是 catalog/供应商估算，不是账单；`usage` 条目 / `toolResult.usage` 在真实 deepseek 会话中为 0（仅合成 fixture 覆盖）。
6. **无 id / 同 id 不同费用**：真实数据 0 例；实现按"先到先得 + warning"，未在真实数据上触发。
7. **`EMPLOYEE_BUSY` 的用户体验**：只是错误文本 + hint（"等任务结束再重试"），没有 `--wait` 选项（计划明确不做）。
8. **文档中的列位置是 breaking change**：`status` 人类可读表新增一列，脚本应用 `--json`（README 已说明）。

## 6. 未做（计划外）

- 未实现 alias / redirect、未重写历史 session。
- 未新增 `rteam cost` 命令、未改 `list` 输出。
- 未把子员工费用汇总给调用者。
- 未清理 `.rteam/locks/` 的历史 tombstone（有意为之）。
