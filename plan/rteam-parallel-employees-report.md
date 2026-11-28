# rteam 跨员工并行执行报告（TG2–TG5）

> 计划：`plan/rteam-parallel-employees.md`；TG1 探查：`plan/rteam-parallel-employees-probe-report.md`。
> 状态：**TG2 / TG3 / TG4 / TG5 完成；未 commit。**
> 结论：`rteam` 工具不再声明 `executionMode: "sequential"`，不同员工的 delegate 真并行（无并发上限），同一员工仍由 FIFO 锁串行；`recruit`/`update`/`fire` 由公司 mutation 锁全局串行、默认 30 s 等待；委派链 3 层 + 环检测端到端生效。

---

## 1. 宏观决策落实

| 决策 | 落实 |
| --- | --- |
| 移除 `executionMode: "sequential"`，不新增工具 | ✅ `RteamToolDefinition.executionMode` 变为可选，注册处删除；pi 侧字段本身可选 |
| delegate 跨员工并行、无并发上限、不查重复 | ✅ `runtime.delegateMany()`（`Promise.allSettled`），agent 与 CLI 共用 |
| 同一 target 由 FIFO 锁串行 | ✅ 未改锁语义；真 pi 实测第二个 children 在前一个结束后启动 |
| 管理操作全局串行 | ✅ 新 `createCompanyLock()`（`locks/.company`）+ `src/management.ts` |
| 管理锁默认 30 s，超时 `LOCK_TIMEOUT` | ✅ CLI `--lock-timeout`、agent `lockTimeoutSeconds`；purge 超时在删除前失败 |
| `fire --purge` 顺序 company → employee → inactive → 释放 employee → purge → 释放 company | ✅ `fireEmployeeLocked()`；锁目录独立保留 |
| 委派链 `RTEAM_DELEGATION_CHAIN` 显式固定写入 | ✅ `RpcProcess.delegationChain` + `chat.ts` 空链；不再依赖 `options.env` 继承 |
| 链解析非法即失败（只收紧） | ✅ `DELEGATION_CHAIN_INVALID`，不丢弃条目 |
| 3 层深度 + 环检测 | ✅ `src/delegation.ts`；`DELEGATION_CYCLE` / `DELEGATION_DEPTH_EXCEEDED` |
| `consult` 默认 4 路不变 | ✅ 未改 `mapLimit` 逻辑 |
| `list/show/history/consult/status` 不加锁 | ✅ 未改（取锁点仍只有 chat/delegate/compact/management） |

---

## 2. 改动文件

### 新增

| 文件 | 行数 | 内容 |
| --- | --- | --- |
| `src/management.ts` | 193 | `DEFAULT_MANAGEMENT_LOCK_TIMEOUT_MS = 30_000`；`recruitEmployeeLocked`（company 锁）、`updateEmployeeLocked`（company → employee）、`fireEmployeeLocked`（company → employee → 置 inactive → 释放 employee → purge → 释放 company） |
| `src/delegation.ts` | 103 | `DELEGATION_CHAIN_ENV`、`MAX_DELEGATION_DEPTH = 3`、`parseDelegationChain`、`delegationPath`、`assertDelegationAllowed`、`readDelegationPath`（失败即 `DELEGATION_CHAIN_INVALID`） |
| `test/management-lock.test.ts` | 269 | 9 测试 |
| `test/delegation.test.ts` | 77 | 6 测试 |
| `test/parallel-delegate.test.ts` | 163 | 5 测试 |
| `test/cli-parallel-delegate.test.ts` | 144 | 4 测试 |

### 修改

| 文件 | 变更 |
| --- | --- |
| `src/lock.ts` (+86/−12) | `COMPANY_LOCK_NAME = ".company"`、`companyLockDir()`、`LockScope`、`lockScopeDir()`、`FifoLock` 泛化（`displayName` 用于错误与提示）、`createCompanyLock()`、`withCompanyLock()`、`withLock()`；`LockHandle.employeeName` 对 company 作用域为 `.company`（点开头，不可能是合法员工名，因此不会与 `locks/<employee>` 冲突） |
| `src/runtime.ts` (+52/−3) | `TaskRunnerOptions.delegationChain`；`rpcOptions` 始终写 `delegationChain: options.delegationChain ?? []`；`DelegateManyResult`；`delegateMany()`（无限制 `Promise.allSettled`，结果按输入顺序，失败带 `code`） |
| `src/rpc.ts` (+9) | `RpcProcessOptions.delegationChain`；env 固定字段新增 `RTEAM_DELEGATION_CHAIN: (chain ?? []).join(",")`（永远显式，含空串） |
| `src/chat.ts` (+2) | TUI 顶层运行显式 `RTEAM_DELEGATION_CHAIN: ""` |
| `src/errors.ts` (+3) | 新错误码 `DELEGATION_CYCLE`、`DELEGATION_DEPTH_EXCEEDED`、`DELEGATION_CHAIN_INVALID` |
| `src/agent-extension.ts` (+157/−35) | 删除 `executionMode`；`delegate` 改 `operations.delegateMany`（并行、结果顺序、部分失败 `isError` + `details.errors`）；`delegationPath()` + `assertDelegationAllowed()`；consult/compact 透传链；recruit/update/fire 改 locked 版本 + `managementLockOptions()`（默认 30 s）；`compact_self` RPC 分支加 `pendingSelfCompact` 抢占（并行下第二个请求被拒而不是覆盖）；prompt guidelines 增加并行/深度说明 |
| `src/cli.ts` (+130/−60) | `recruit`/`update`/`fire` 改 async + locked 版本 + `--lock-timeout`（默认 30 s）；`delegate` 改 `delegateMany`（并行、按 target 顺序输出、任一失败退出码 1）；用法文本更新 |
| `test/agent-extension.test.ts` (+233) | harness 增加 `delegateMany` stub（含 sleep/失败注入、峰值统计）；新增 3 个测试（并行峰值/部分失败、链与环/深度、管理锁超时） |
| `test/fixtures/fake-pi.mjs` (+3) | `start` 记录新增 `delegationChain`，用于断言子进程实际收到的链 |
| `README.md` (+115/−10) | delegate 并行语义、锁作用域表、管理锁 30 s、purge 顺序、Delegation chains 小节、Known limitations 4 条、验收指针 |
| `docs/acceptance.md` (+93) | 新增 §13（自动化表、真实 pi 证据表、6 项 ⏳ 手工项、边界） |
| `dist/**` | 重新编译（含新增 `dist/management.*`、`dist/delegation.*`） |

未改：`.rteam/`、员工 profile、`plan/rteam-parallel-employees.md`、探查报告、两份前置调查计划。

---

## 3. 测试与检查

```
$ npm run typecheck
（无诊断）                                             → exit 0

$ npx tsx --test test/*.test.ts
ℹ tests 209   ℹ pass 209   ℹ fail 0   ℹ duration_ms 79069   → exit 0

$ npm run compile
> tsc -p tsconfig.json && chmod +x dist/cli.js          → exit 0

$ npm run check-dist
check-dist: dist/ matches a clean build of src/.        → exit 0

$ npm run acceptance
acceptance: PASS                                        → exit 0
```

测试数 **182 → 209（+27）**：management-lock 9、delegation 6、parallel-delegate 5、cli-parallel-delegate 4、agent-extension +3。未运行 `npm test`（pretest 会重写已跟踪 dist）。

> 复核补充：planner 发现 `fireEmployeeLocked` 在首次 inactive 写入抛错时会漏放 company 锁，已修正并在 `test/management-lock.test.ts` 增加“fire releases the company lock when marking inactive fails”（用 Invalid Date 触发写失败）。复核后测试数 209，typecheck/compile/check-dist/acceptance 均通过。

---

## 4. 真实 pi 1.7 证据（headless，`/tmp/par-smoke`）

真实 `pi --print` + 离线 scripted provider 驱动**真实招募出的 `rteam-agent.ts` 扩展**；被委派的子进程用 stand-in `pi`（`RTEAM_PI_BIN`）记录 start/end 时间戳。

| 场景 | 观察 |
| --- | --- |
| 一条消息里两个 `rteam` delegate（bob、carol） | 两个子进程 **同一毫秒启动**，均在 ~900 ms 结束 → 真并行（旧 sequential 下应串行） |
| 同一 target 两个 delegate（bob、bob） | 第二个子进程在第一个结束 **262 ms 后**启动 → 员工 FIFO 锁串行 |
| 链传递 | 两个子进程都看到 `RTEAM_DELEGATION_CHAIN=alice` |
| 父链 `carol`、delegate 到 `carol` | tool result `DELEGATION_CYCLE: carol -> alice -> carol`，**没有**任何子进程启动 |
| 自派 | 仍是既有 `INVALID_INPUT: An employee cannot delegate to itself`（先于环检测） |

并发机制本身另由 TG1 探针（真实 `NestedToolCallRunner`）确认：无 `executionMode` 峰值 3、`sequential` 峰值 1；本次产品代码路径与之一致。

---

## 5. 风险与未验证项

1. **并行无上限**：N 个 target = N 个 pi 进程 + N 条模型流；内存/CPU/token/供应商限流按 target 数放大，rteam 不做节流或去重（计划明确接受）。README 已写明。
2. **同消息并发面扩大**：删除 sequential 后，同一条 assistant 消息里的 `rteam` 与 `bash`/`edit`/`write` 也可能真并行；锁只保护员工/generation/管理状态，不保护任意文件副作用。README 已写明。
3. **管理锁 30 s 会「失败而不是等待」**：长任务持锁时 `rteam update` 在 30 s 后返回 `LOCK_TIMEOUT`（可 `--lock-timeout` 调整）。这是刻意的取舍，但与旧行为（无限等待）不同。
4. **深度 3 可被 shell 绕过**：`bash` 里执行 `rteam delegate` 是全新进程，链恒为深度 1；只在文档与 §13.3 说明，不扩大范围。
5. **`fire --purge` 的「释放 employee → purge」窗口**：等待者在这几毫秒内重新加载，可能拿到 `EMPLOYEE_INACTIVE`（已置 inactive）或极少数情况下 `EMPLOYEE_NOT_FOUND`/解析错误；两者都是快速失败、不会悬挂，已由 `test/management-lock.test.ts` 覆盖 inactive 路径。
6. **TUI 交互层未验证**：并行进度交错、`/model`、delegation 提示在真实 TUI 下的呈现未测（§13.3 6 项 ⏳ pending）。
7. **链在 consult/compact 也计一层**：计划只要求 delegate；实现把同一 `currentPath` 传给 consult/compact 子进程，使「consult 后在其会话里继续 delegate」也计入深度（更保守）。若 Planner 认为 consult 不应计层，需要改成只传祖先。
8. **跨主机/Windows 锁**：沿用既有实现假设，未验证。
9. **真实模型下的并行耗时对比未测**：真实 pi 证据用 stand-in 子进程，证明的是调度与锁行为，不是 token 成本。

## 6. 未做

- 未 commit（等待用户确认）。
- 未跑裸 TUI；未做真实模型（deepseek）端到端计时对比。
- 未提交 `plan/want.txt`。
- 未新增依赖、未改 pi 源码。
