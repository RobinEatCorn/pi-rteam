# rteam 跨员工并行：TG1 机制探查报告（只读）

> 状态：**探查完成，未改任何产品代码**（`src/`、`dist/`、`.rteam/`、`README.md`、`docs/` 均未动）。
> 计划：`plan/rteam-parallel-employees.md`；背景调查：`plan/rteam-codemode-parallel-delegate-investigation.md`。
> 基线：HEAD `7122b6f`；`pi --version` = `1.7.0`（`/home/robineatcorn/.local/bin/pi`）；Node v24.16.0。
> 产物：本报告 + `/tmp/pt-probe/`（探针脚本，可删）。
> 证据强度：pi 调度与环境变量两项为**已安装 1.7.0 的真实类 + 真实 `pi` 进程**实测（离线自建 scripted provider，无模型费用）；锁与 purge 两项用 rteam 真实类（`src/lock.ts`、`src/operations.ts`、`src/runtime.ts`）在 `/tmp` 工作区实测。

---

## 1. 结论速览

| # | 探查项 | 结论 | 置信度 |
| --- | --- | --- | --- |
| 1 | 不声明 `executionMode` 能否真并行 | **能**。同一条消息的多工具调用、codemode `Promise.all`、跨两个 codemode 脚本，峰值并发 = N；声明 `sequential` 后峰值 = 1，且**同批内只要有一个 sequential 工具就整批降级** | 高（真实 pi 进程 + 真实 dist 类） |
| 2 | `RTEAM_DELEGATION_CHAIN` 环境变量传递 | **可传、可读，且不会被固定字段覆盖**；但 `rpc.ts` 不会主动设置或清除它，**默认整段继承父进程**，这是必须修的坑（§3.2） | 高（子进程扩展实测） |
| 3 | 同 target 排队 / 跨 target 不共享锁 | **成立**。同员工第二个进程等待 1323 ms 后按 FIFO 取得；不同员工在 2 ms 内同时持有 | 高（真实 `FifoEmployeeLock`，跨进程） |
| 4 | `fire --purge` 与锁 | 锁目录 `.rteam/locks/<name>` **独立保留**；等待者**不会永久悬挂**（拿到锁后 `EMPLOYEE_NOT_FOUND` 快速失败）；但 **purge 目前完全不看锁**：可在 delegate 运行中删除员工目录，任务仍报「成功」而其 session 被静默丢弃 | 高（实测两种时序） |
| 5 | 管理操作异步化改造点 | **极小**。CLI `main` 已经 `await` 每个 `runX`；agent `executeAction` 已是 `async`；建议**不改 operations 签名**，在 CLI/agent 入口用锁包装，测试零改动 | 高（静态 + 调用点计数） |

额外发现（计划未覆盖，需在 TG2 决策）：

- **`fire --purge` 会静默吞掉正在运行任务的 session**（§3.4-B）。这是「先加锁再放开并行」的额外理由，不仅是「防止配置竞争」。
- **管理操作拿到员工锁后可能长时间阻塞**：`delegate` 持锁贯穿整个任务（默认超时 600 s，`lockTimeoutSeconds` 默认 0 = 无限等）。`rteam update alice` 现在会**无限期**排在 delegate 后面。TG2 需要给管理操作一个默认 lock timeout 或 `--lock-timeout`。
- **CLI 直接 `rteam delegate` 没有祖先链**：模型在 `bash` 里 `rteam delegate` 天然是深度 1，可绕过深度 3 限制。计划 §6 已提「非 rteam 死锁」风险，这里补充「链深度可被 bash 绕过」。

---

## 2. 逐项证据

### 2.1 项 1：pi 1.7.0 的工具调度

**源码（已安装 1.7.0 dist，非推断）**

| 机制 | 位置 | 内容 |
| --- | --- | --- |
| 直调批处理 | `pi-agent-core/dist/agent-loop.js:374-378` | `hasSequentialToolCall = toolCalls.some(tc => tools.find(...)?.executionMode === "sequential")`；`if (config.toolExecution === "sequential" \|\| hasSequentialToolCall) → sequential` |
| 默认并发策略 | `pi-agent-core/dist/agent.js:147` | `this.toolExecution = runtimeOptions.toolExecution ?? "parallel"` |
| 嵌套调用队列 | `pi-coding-agent/dist/core/nested-tool-calls.js:118-132` | `exclusive = !scope.holdsQueue && (host.isSequential() \|\| tool.executionMode === "sequential")`；`await previous` 排队 |
| `isSequential()` 来源 | `pi-coding-agent/dist/core/agent-session.js:449` | `() => this.agent.toolExecution === "sequential"` |
| 工具字段可选性 | `pi-coding-agent/dist/core/extensions/types.d.ts:537` | `executionMode?: ToolExecutionMode` → **删除 rteam 的声明是类型安全的** |

**探针 A（`/tmp/pt-probe/probe-a-nested.mjs`，真实 `NestedToolCallRunner`，每次调用 sleep 200 ms）**

```json
{ "peak": { "plain": 3, "seq": 1 },
  "plain_sameScriptMs": 202, "seq_sameScriptMs": 600,
  "plain_twoScriptsMs": 201, "seq_twoScriptsMs": 401 }
```

- 无 `executionMode`：3 个调用峰值 3、总耗时 ≈ 1×sleep；两个不同脚本（不同 caller id）也并行。
- `executionMode: "sequential"`：峰值 1、耗时 = 3×sleep / 2×sleep。

**探针 B（真实 `pi` 进程 + 离线 scripted provider，`/tmp/pt-probe/agent`）**

自建 OpenAI-completions SSE 服务（`server.mjs`）按脚本返回 assistant 消息，因此**不需要真实模型、不花钱、结果确定**。探针工具 `probe_par`（无 `executionMode`）与 `probe_seq`（`executionMode: "sequential"`）各 sleep 400 ms 并记录时间线。

| 场景 | 时间线（ms，相对启动） | 判定 |
| --- | --- | --- |
| 同一条消息：2×`probe_par` | start 102 / 103 → end 504 / 504 | **并行（峰值 2）** |
| 同一条消息：`probe_par` + `probe_seq` | par 76→476，seq 477→877 | **整批串行**（`hasSequentialToolCall` 生效） |
| 同一条消息：2×`probe_seq` | 74→476，477→878 | 串行 |
| codemode `Promise.all([probe_par, probe_par])` | start 379 / 379 → end 779 / 780 | **真实嵌套并行（峰值 2）** |
| codemode `Promise.all([probe_seq, probe_seq])` | 140→541，542→942 | 串行（共享 `queueTail`） |
| 同一条消息：2 个 codemode 调用，各 1 次 `probe_par` | 146 / 147 → 547 / 548 | **并行** |
| 同一条消息：2 个 codemode 调用，各 1 次 `probe_seq` | 146→547→949 | **跨脚本也串行**（`queueTail` 按 session 共享，与调查结论一致） |

结论：`rteam/plan` 假设成立。**删除 `executionMode` 后 codemode `Promise.all` 与同消息多调用都会真并行**；保留 `sequential` 时，不仅同工具串行，同批的其它工具也会被降级（上表第 2 行），这是当前 rteam 存在的隐性代价。

### 2.2 项 2：`RTEAM_DELEGATION_CHAIN` 的传递与覆盖

**源码：`src/rpc.ts:298-308`（唯一的子进程 env 构造点）**

```ts
const env: NodeJS.ProcessEnv = {
  ...process.env,        // 1. 父进程 env
  ...options.env,        // 2. 调用方 env（覆盖父进程）
  PI_CODING_AGENT_DIR: this.employeeDir,
  RTEAM_EMPLOYEE: this.employeeName,          // 3. 固定字段，覆盖以上两者
  RTEAM_COMPANY_DIR: this.companyDir,
  RTEAM_WORKSPACE: this.workspaceRoot,
  RTEAM_HANDOFF_PATH: join(this.employeeDir, "sessions", "handoff.json"),
  RTEAM_APPLY_BEHAVIOR: options.applyBehavior === false ? "0" : "1",
};
```

`RTEAM_DELEGATION_CHAIN` **不在**固定字段里。相关事实：

- `src/runtime.ts:228/243` 只在 `options.env !== undefined` 时透传 `env`；
- `src/agent-extension.ts:285-298` 的 `runnerOptions()` **从不设置 `env`** → agent 侧 delegate 子进程完全继承父进程 env；
- `src/chat.ts:259-269` 同样是「父进程 env + options.env + 固定字段」，也不设置链。

**探针（`/tmp/pt-probe/probe-b-env.mts`、`probe-b2-inherit.mts`，真实 `RpcProcess` + 真实 `pi`，子进程扩展在加载时 dump `process.env`）**

父进程设置：`RTEAM_DELEGATION_CHAIN=PARENT-process-env`、`RTEAM_EMPLOYEE=PARENT-employee`、`RTEAM_APPLY_BEHAVIOR=PARENT-behavior`。

| 变量 | `options.env` 提供 | 子进程看到 | 结论 |
| --- | --- | --- | --- |
| `RTEAM_DELEGATION_CHAIN` | `"alice,bob"` | `"alice,bob"` | **可传可读，options.env 赢父进程** |
| `RTEAM_EMPLOYEE` | `"spoofed-employee"` | `"alice"`（真实值） | 固定字段覆盖，**身份不可经 options.env 伪造** |
| `RTEAM_APPLY_BEHAVIOR` | `"0"` | `"1"` | 固定字段覆盖（与 Phase 4 设计一致） |
| `UNRELATED_INHERITED` | — | `"parent-value"` | 父进程 env 正常继承 |

**探针 B2：不传 `options.env` 时** 子进程看到 `RTEAM_DELEGATION_CHAIN="PARENT-process-env"` —— 即父进程的链**原样泄漏**给孙子进程。

对 TG4 的直接影响：若只在 `delegate` 分支里通过 `options.env` 传链，那么
（a）`status`/`consult`/`compact`/`chat` 等不传 env 的路径会继承**无关祖先链**；
（b）A→B→C 时 B 若忘了重算，C 看到的是 A 那层的值，环检测会失效。
因此链必须像 `RTEAM_APPLY_BEHAVIOR` 一样成为 `rpc.ts` 的**显式固定字段**（默认写空串）。

### 2.3 项 3：员工 FIFO 锁的排队与隔离

**源码**：`src/lock.ts:41-43`（`.rteam/locks/<employee>`）、`:147-209`（写 ticket → 等自己排到队首 → `mkdir held` 抢锁）、`:223-231`（ticket 名按 `hrtime` 排序 = FIFO）、`:356-367`（`withEmployeeLock`）。锁粒度**按员工目录分离**，无公司级锁（`grep` 全仓库仅 `employeeLockDir`）。

**探针 C（`/tmp/pt-probe/probe-c-lock.mts`，两个独立进程，真实 `createEmployeeLock`）**

```
=== 3a: 同一员工 alice ===
A alice ACQUIRED after wait=126ms owner=207159
B waited-notice 519ms
A alice HOLDING for 1200ms, releasing at 1328ms
A alice RELEASED
B alice ACQUIRED after wait=1323ms        ← 正好等于 A 的持锁时间
B alice RELEASED

=== 3b: 不同员工 alice vs bob ===
A2 alice ACQUIRED after wait=140ms
B2 bob   ACQUIRED after wait=138ms        ← 同时持有，互不阻塞
```

结论：同 target 排队（FIFO、不失败、不打断），跨 target 完全独立。TG3「并行 delegate + 由锁自然串行」的设计在核心层是成立的。

### 2.4 项 4：`fire --purge` 与锁目录

**源码事实**

- `.rteam/locks/<employee>` 由 `employeeLockDir(companyDir, name)` 生成（`src/lock.ts:41`），与 `employeePaths().employeeDir`（`src/employee.ts:42-56`，`.rteam/employees/<name>`）**互不包含**。
- `fireEmployee`（`src/operations.ts:267`）**当前完全不接触锁**：purge 分支 `:275-289` 直接 `rmSync(employeeDir)` + 尽力删 chat overlay；非 purge 分支 `:306-318` 只写 `active:false` 的 metadata。CLI（`src/cli.ts:485`）与 agent（`src/agent-extension.ts:948`）都是直接同步调用。
- `delegateEmployee` 在拿到锁**之后**才 `loadEmployee` + `assertActive`（`src/runtime.ts:516-520`），所以「先置 inactive 再放锁」能让等待者看到 `EMPLOYEE_INACTIVE`（`src/runtime.ts:147-151`）。

**探针 D（`/tmp/pt-probe/probe-d-fire.mts`）：其他进程持锁 + 真 delegate 等待期间 purge**

```
lock dir exists while held: true
delegate still waiting: PENDING
fire --purge while lock held: ok purged=true          ← 不检查锁，直接成功
employee dir after purge: false
lock dir after purge: true  contents=["held","queue"] ← 锁目录独立保留
[HOLDER alice RELEASED]
delegate outcome after purge + release: REJECTED: EMPLOYEE_NOT_FOUND: Employee "alice" does not exist
lock dir at end: true contents=["queue"]              ← 只残留空 queue 目录，无 held
```

结论：
- **不会永久悬挂**：等待者拿到锁后重新加载失败，快速抛 `EMPLOYEE_NOT_FOUND`，`finally` 释放锁，`queue` 清空。
- `.rteam/locks/<name>` **是独立目录，purge 不会误删**（计划关心的点成立）。
- 但 purge 在「员工正被占用」时仍然成功 → 一个**语义空洞**：管理操作与任务没有任何互斥。

**探针 E（`/tmp/pt-probe/probe-e-purge-running.mts`）：delegate 正在运行（持锁）时 purge**

```
lock held while running: true
fire --purge during run: ok purged=true
employee dir after purge: false
session file after purge: false
running delegate outcome: RESOLVED text="SLOW-OK" generation=1     ← 任务报成功
held at end: false queue=[]
employee dir recreated by the run: false                            ← 目录/会话没有重建
```

结论（**新风险**）：purge 删掉员工目录与其 session 后，正在跑的 pi 子进程继续写已 unlink 的 inode，任务照常返回「成功」，但**这次任务的 transcript 永久丢失**，且调用方毫无感知。加锁顺序（company → employee → 置 inactive → 释放 → purge）能闭合这个窗口；同时说明「purge 后残留空 `.rteam/locks/<name>/queue`」是良性的（无 held 即未持锁），但可选在 purge 末尾清理该目录。

### 2.5 项 5：管理操作异步化改造点

| 位置 | 现状 | 改造量 |
| --- | --- | --- |
| `src/cli.ts:962` `main` | `async`，`switch` 里 **已经 `return await runX(args)`**（`:973-995`） | **0 行**：把 `runRecruit/runUpdate/runFire` 改成返回 `Promise<number>` 即可 |
| `src/cli.ts:327 / :452 / :485` | `recruitEmployee(...)` / `updateEmployee(...)` / `fireEmployee(...)` 同步调用 | 3 处加锁包装 + `await` |
| `src/agent-extension.ts:732` `executeAction` | 已是 `async`，`delegate`/`consult`/`compact` 已 `await` | `:866 / :913 / :948` 三处加锁包装 + `await` |
| `src/operations.ts:124` `updateEmployee`、`:267` `fireEmployee`；`src/scaffold.ts:384` `recruitEmployee` | 同步、内部互不调用（无循环加锁风险） | **建议不改签名** |
| `test/*.ts` | 直接调用这三个同步函数共 **28 处 / 7 个文件** | 若不改签名 → **0 处改动** |

结论：**在 CLI/agent 入口用 `withEmployeeLock` / 新的 `withCompanyLock` 包住同步 operations** 是最小改造（3 + 3 处调用点），API 与测试零churn；反之若把 operations 改成异步，需改 28 处测试与全部调用点，收益为零。

`compact_self` 的进程内串行已经有 `compactInFlight` 标志（`src/agent-extension.ts:712-714`），TG2 只需确认并行后仍然生效（同一进程内标志未变）。

---

## 3. 对 TG2–TG5 的修正建议

### 3.1 TG2（互斥层）

1. **按计划的 company → employee 顺序实现**，并**必须**给 purge 加锁：当前 purge 不看锁（§2.4），实测会造成「任务报成功但 session 丢失」。
2. **`fire --purge` 的目标顺序确认可行**：`fireEmployee` 的 purge 分支只删 `employeeDir` + overlay，`locks/` 独立，所以「置 inactive → 释放 employee 锁 → purge」不会删到正在被等待者使用的锁目录。
3. **给管理操作一个默认 lock timeout**。目前 `lockTimeoutSeconds` 缺省 = 0 = 无限；`update`/`fire` 会排在 600 s 的 delegate 后面，CLI 看起来像卡死。建议管理路径默认 30 s 并支持 `--lock-timeout`（CLI）与 `lockTimeoutSeconds`（agent，schema 已有字段）。
4. 可选：purge 完成后清理空的 `locks/<name>`（实测会残留 `queue/` 空目录）。
5. `list`/`show`/`history`/`consult`/`status` 确认均不取锁（`grep` 已证仅 `chat.ts:345`、`runtime.ts:516`、`:850` 取锁），无需改动。

### 3.2 TG3（移除 sequential + 并行 delegate）

1. `RteamToolDefinition.executionMode` 可以从接口删除，pi 侧字段本身可选（`types.d.ts:537`），**无需**给 pi 传任何替代参数。
2. **副作用提醒**：删除 sequential 后，同一条消息里 `rteam` 与其它工具（`bash`/`edit`…）也会并行执行（agent-loop 整批判定）。README 需要写清「同一个 assistant 消息里的写操作可能真正同时发生」，而不只是「rteam 调用可并行」。
3. 实测依据可直接写进 docs：codemode `Promise.all` 与「同消息两个 codemode 调用」都并行（§2.1 表）。
4. 嵌套调用记录上限（调查 §6：256 calls / 32 KB）仍然存在，并行不改变它。
5. 测试可行性：`test/agent-extension.test.ts:24-26` 的 harness 已能捕获 `registerTool` 定义，`delegateEmployee` 是 stub 并带 `options`，TG5 可以直接在 stub 里 `sleep` + 记录峰值，不需要真实 pi。

### 3.3 TG4（委派链与深度）

**修正点（重要）**：不要只用 `options.env` 传链。

1. 给 `RpcProcess` 增加显式字段（如 `delegationChain?: readonly string[]`），在 `src/rpc.ts:298-308` 里**和 `RTEAM_APPLY_BEHAVIOR` 一样固定写入**（无链时写空串，明确清掉继承值）。否则 `status`/`consult`/`compact`/`chat` 会继承无关父链（§2.2 探针 B2 已复现）。
2. `src/chat.ts:259-269` 同样需要一个「显式空链」，因为 `rteam chat` 是顶层运行。
3. 子进程扩展读链建议放在 `src/agent-extension.ts` 的 identity 初始化处，并与 `identity.employee` 拼接：`currentPath = [...parseChain(process.env.RTEAM_DELEGATION_CHAIN), identity.employee]`。
4. **链只用于收紧，不用于放行**：解析失败/含非法名 → 当作空链（更严格），绝不因 env 异常跳过环/深度检查；`RTEAM_EMPLOYEE` 已被 `rpc.ts` 固定覆盖（§2.2），身份不可伪造。
5. 明确记录**已知绕过**：模型在 `bash` 里执行 `rteam delegate …` 走 CLI 路径（无祖先链、深度恒为 1），深度 3 限制无法覆盖该路径。文档里要写，而不是假装闭合。
6. 测试：链传递可以用 `test/fixtures/fake-pi.mjs` 的 `FAKE_PI_LOG`（已记录 `args`/`session`）扩展一个 `env` 快照字段，断言子进程 env 的链值——无需真实模型。

### 3.4 TG5（文档与验收）

1. 验收新增「purge 与运行中任务」用例：加锁后 purge 必须**等待**任务结束，且不得删掉 session（对应当前 §2.4-B 的静默丢失）。
2. 手工 TUI 项（同消息多 rteam 调用、codemode 并行、进度交错）继续保持 ⏳ pending——本次只覆盖 headless/print 与类级探针。
3. 文档需说明 token/进程放大，以及「管理操作现在会排在长任务后面」这一新行为。

---

## 4. 与计划冲突 / 需要 Planner 重新确认的点

| # | 事项 | 现状 | 建议 |
| --- | --- | --- | --- |
| 1 | `fire --purge` 可在任务运行中成功，且**静默丢弃 session** | 计划只把 purge 顺序当作「避免 waiting delegate 悬挂」 | TG2 加锁即闭合；但请在验收标准里显式加「purge 期间任务不被删档」 |
| 2 | 管理操作取锁后可能无限等待 | 计划 §2 说「`update`/`fire` 补员工锁」，未定 timeout | 建议管理路径默认非 0 timeout（如 30 s），否则 CLI 体验回退 |
| 3 | 链环境变量默认整段继承 | 计划 §4 TG4 说「把 currentPath 作为子进程的 RTEAM_DELEGATION_CHAIN」 | 必须显式固定在 `rpc.ts`/`chat.ts`，否则 status/consult/chat 会带无关链 |
| 4 | 深度 3 可被 bash CLI 绕过 | 计划 §6 只提「非 rteam 造成的锁等待」 | 作为文档化限制，不扩大范围 |

以上均**不构成「必须停止」**：没有发现「移除 sequential 后 pi 调度与调查结论不一致」，也没有发现「管理操作无法在保持同步 API 的情况下安全加锁」（入口包装即可）。

---

## 5. 未验证边界

1. 未跑真实 `delegate`/`consult` 端到端并行（需真实模型与 `.rteam/` 写入）；并行度证据来自离线 scripted provider + 真实 rteam 类，不是产品路径的耗时对比。
2. 未验证 TUI 交互层：并行时进度/交错输出、`/model` 等 UI 事件的表现。
3. 未验证跨主机锁（`hostname()` 分支）、Windows 上的 `mkdir held` 语义。
4. 未验证 `consult` 在并行 delegate 期间的行为变化（本次未改 consult，仅确认其不加锁）。
5. 未验证 `compact_self` 与并行 delegate 的边界语义（同员工不会并发，属文档层面）。
6. 未验证「同一消息内 rteam 与 `bash` 写操作并发」的实际风险面（机制上确定会并行，业务影响未评估）。
7. `RTEAM_DELEGATION_CHAIN` 只验证了「能被读取」；解析容错、非法条目、伪造场景属于 TG4 实现与测试范围。

---

## 附录 A：探针清单（均在 `/tmp/pt-probe/`，可删）

| 文件 | 用途 |
| --- | --- |
| `probe-a-nested.mjs` | 真实 `NestedToolCallRunner` 的峰值并发/耗时 |
| `server.mjs` | 离线 OpenAI-completions SSE 服务（按脚本返回 tool calls / 文本） |
| `agent/extensions/provider.ts` | 注册 `scripted/scripted-1` provider（指向本地服务） |
| `agent/extensions/probe-tools.ts` | `probe_par`（无 executionMode）/ `probe_seq`（sequential），记录时间线 |
| `probe-b-env.mts` / `probe-b2-inherit.mts` | `RpcProcess` env 合并顺序（含/不含 `options.env`） |
| `agent2/extensions/env-dump.ts` | 子进程扩展加载时 dump `process.env` |
| `probe-c-lock.mts` | 真实 `FifoEmployeeLock` 跨进程排队/隔离 |
| `probe-d-fire.mts` | 持锁期间 `fire --purge` + 等待中的真 delegate |
| `probe-e-purge-running.mts` | 运行中 delegate 被 purge（session 静默丢失复现） |

复现命令（示例）：

```bash
node /tmp/pt-probe/probe-a-nested.mjs
# 真实 pi：先起 server.mjs，再用 --print --model scripted/scripted-1 跑 /tmp/pt-probe/agent
node <rteam>/node_modules/tsx/dist/cli.mjs /tmp/pt-probe/probe-c-lock.mts /tmp/pt-probe/locks-ws alice 1200 A
```

## 附录 B：证据索引

| 结论 | 证据 |
| --- | --- |
| sequential 使整批串行 | `pi-agent-core/dist/agent-loop.js:374-378`；探针 B「par+seq」 |
| 嵌套调用共享 session 队列 | `pi-coding-agent/dist/core/nested-tool-calls.js:118-132`；探针 A/B「两个脚本」 |
| 默认 `toolExecution = "parallel"` | `pi-agent-core/dist/agent.js:147` |
| rteam 当前声明 sequential | `src/agent-extension.ts:142`（接口）、`:1110`（注册） |
| env 合并顺序 | `src/rpc.ts:298-308`；`src/chat.ts:259-269` |
| agent 侧不传 env | `src/agent-extension.ts:285-298`、`src/runtime.ts:228/243` |
| 员工锁目录独立 | `src/lock.ts:41-43`、`src/employee.ts:42-56` |
| FIFO 排队 | `src/lock.ts:147-209`、`:223-231` |
| 取锁点仅三处 | `src/chat.ts:345`、`src/runtime.ts:516`、`:850` |
| purge 不看锁 | `src/operations.ts:267-289`（CLI `src/cli.ts:485`、agent `src/agent-extension.ts:948`） |
| 锁后重载 + assertActive | `src/runtime.ts:516-520`、`:147-151` |
| CLI 已 await | `src/cli.ts:962-995` |
| 测试直接调用同步 operations | `test/*.ts` 28 处 |
| 调查沿用 | `plan/rteam-codemode-parallel-delegate-investigation.md` §2.1-2.4、§3 |
