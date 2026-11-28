# rteam 跨员工并行操作计划

> 状态：**TG1–TG5 完成（复核后 209/209 测试）；真实 TUI/手工验收 pending；未 commit**。
> 背景调查：`plan/rteam-codemode-parallel-delegate-investigation.md`
> 探查报告：`plan/rteam-parallel-employees-probe-report.md`
> 目标：不同员工之间的 rteam 操作可以并行；同一员工的操作仍然串行。
> 基线：HEAD `7122b6f`，pi 1.7.0。

## 1. 当前阶段目标与宏观共识

### 已确认决策

| 决策 | 结论 |
| --- | --- |
| 并行范围 | `delegate` 跨员工并行；`consult` 已有内部并发；管理类 `update`/`recruit`/`fire` 不并行（仍全局串行） |
| 实现形态 | **移除 `rteam` 工具的 `executionMode: "sequential"`**，让 pi 可以并行调度独立 rteam 调用；不新增第二个工具 |
| 并发上限 | **不设置 delegate 最大并发数**；一次调用有几个不同 target 就同时启动几个 |
| 重复 target | **不做重复检查**；同一 target 的多次调用自然排队，由员工 FIFO 锁串行 |
| 失败语义 | 不实现重试/熔断；独立调用失败由 codemode/调用方处理；单次多 target 调用也保留已完成结果，不用失败中断其他 target |
| 同员工串行 | `delegate`/`compact` 已有员工 FIFO 锁；`update`/`fire` 补员工锁；管理操作另有全局 mutation 锁 |
| 循环防护 | 增加委派链检测，拒绝 A→B→A；最大委派深度 **3**（3 个员工层级） |
| 链传递 | `RpcProcess`/`chat` 显式固定 `RTEAM_DELEGATION_CHAIN`，无链写空串；不能只靠 `options.env` 透传 |
| purge 互斥 | `fire --purge` 必须取公司 mutation + 员工锁；先置 inactive、释放员工锁、再 purge |
| 管理锁等待 | **默认 30 s 超时**；CLI `--lock-timeout`、agent `lockTimeoutSeconds`；超时报 `LOCK_TIMEOUT`，purge 超时不得删除数据 |
| busy 行为 | 继续等待锁（不做 busy-immediate；`want.txt` 第 15 条留作后续） |
| CLI/Agent | CLI `delegate a b` 与 agent `target: ["a","b"]` 行为一致；CLI 不新增 `--concurrency` |

### 为什么需要锁层，而不是只删一行

删除 `executionMode` 后，pi 会把同一条消息/codemode 脚本里的独立 `rteam` 调用并行执行。这同时也让 `update`/`fire`/`recruit` 可能与正在运行的 delegate 竞争，因此必须先补齐互斥层，再开放并行。

锁的职责：

- **员工 FIFO 锁**：同一员工的 `delegate`、`compact`、`update`、`fire` 串行；跨员工互不阻塞。
- **公司 mutation 锁**：`recruit` / `update` / `fire` 这类管理操作全局串行，保持现有“配置类操作不并行”的语义。
- **purge**：必须同时拿公司锁和员工锁；先标记 inactive，再释放员工锁并删除目录，避免运行中的任务把 session 写丢。
- **只读操作**：`list`/`show`/`history`/`consult` 不拿锁；`consult` 继续读取快照。
- **self-compact**：沿用当前 session 内状态，并补一个进程内串行保护，避免两个并发 `compact_self` 同时排程。

### TG1 探查结论

- 移除 `executionMode` 后，同消息多工具、codemode `Promise.all`、跨两个 codemode 脚本都真实并行；保留 sequential 时整批降级。
- `RTEAM_DELEGATION_CHAIN` 可传可读，但 `rpc.ts` 不设置/清除时会整段继承父进程；必须像 `RTEAM_APPLY_BEHAVIOR` 一样固定写入。
- 同员工 FIFO 锁成立；不同员工锁独立。
- `.rteam/locks/<name>` 在 purge 后仍保留，等待者不会悬挂；但当前 purge 不看锁，能在 delegate 运行中删除目录，任务报成功但 session 静默丢失。
- `update`/`fire`/`recruit` 可在 CLI/agent 入口包装锁，无需改同步 operations 签名。

## 2. 微观决策授权范围

执行 AI 可以自行决定：

- 通用 FIFO 锁/公司锁的具体 API、文件布局和错误码命名（不得改变“同员工串行、管理全局串行”的语义）。
- `Promise.allSettled` 的返回格式、文本排版、`details` 字段和 target 顺序保持方式。
- 委派链环境变量的编码（逗号分隔/JSON）、解析容错、测试 fixture 写法。
- CLI 输出是否在全部完成后按 target 顺序打印，或按完成顺序打印；默认应稳定、可脚本解析。
- 测试组织、fake-pi 注入方式、README/acceptance 的具体措辞。
- 是否需要把锁工具重构为通用 `FifoLock`；只要不引入新依赖、不改 pi 源码。

不在授权范围、需要重新确认的：

- 把 `consult` 的默认并发 4 改成无限；
- 让 `update`/`recruit`/`fire` 跨员工并行；
- 增加 delegate 并发上限或 `--concurrency`；
- 重复 target 直接报错；
- 改变“同一员工等待而不是 busy-immediate”；
- 改变最大委派深度 3。

## 3. 异常汇报机制

**请执行 AI 注意**：计划赶不上变化。若出现以下情况，立即停止后续动作并向用户汇报：

- 移除 `executionMode` 后，pi 的实际调度与调查结论不一致；
- 补锁后出现锁顺序死锁、`fire --purge` 与等待者冲突，或 CLI/agent 行为不一致；
- 委派链环境变量无法可靠传到子进程，或会被用户参数伪造；
- 管理类操作无法在保持现有同步 API 的情况下安全加锁；
- 需要修改 pi 源码或引入新依赖才能完成；
- 管理锁默认超时、`fire --purge` 顺序或链固定字段无法在不改变现有 API 的情况下实现。

## 4. 任务分组与难度评级

### 🔍 任务组 1：机制探查与设计确认（✅ 已完成）

**难度评级**：⭐⭐ 中等

**探查产物**：`plan/rteam-parallel-employees-probe-report.md`

**结论**：计划方向成立。关键修正：purge 必须加锁；链必须显式固定字段；管理操作需要等待上限（待确认默认 30 s）；同消息 rteam 与 bash/edit 也会并行。

### 📦 任务组 2：互斥层与员工串行

**难度评级**：⭐⭐⭐ 困难

**目标**：在开放并行前，让所有会修改员工/公司状态的操作具备明确互斥。

**具体行动项**：

- [ ] 在 `src/lock.ts` 或等价模块增加通用 FIFO 锁/公司 mutation 锁；员工锁保持现语义。
- [ ] agent `delegate`/`compact` 继续使用员工锁；`update`/`fire` 增加员工锁；`recruit` 使用公司 mutation 锁；`update`/`fire` 同时持有公司 mutation 锁，锁顺序固定为 company → employee。
- [ ] `fire --purge` 的顺序：company lock → employee lock → 标记 inactive → 释放 employee → purge → 释放 company；确保等待中的 delegate 在重新加载时看到 inactive，且锁目录不被误删。
- [ ] 管理操作（`update`/`fire`/`recruit`）默认使用 **30 s** 锁等待上限，CLI 增加 `--lock-timeout`，agent 复用 `lockTimeoutSeconds`；超时明确报 `LOCK_TIMEOUT`，不静默排队。
- [ ] `compact_self` 增加进程内串行保护；`compactOthers` 继续走员工锁。
- [ ] CLI 的 `update`/`recruit`/`fire` 使用同一套锁，保证 CLI 与 agent 跨进程也遵守同员工串行/管理串行。
- [ ] `list`/`show`/`history`/`consult` 明确不加锁；`consult` 仍只读快照。
- [ ] 为锁竞争、fire/inactive、purge、CLI/agent 交叉场景补单元测试。

### 📦 任务组 3：移除 sequential 与并行 delegate

**难度评级**：⭐⭐⭐ 困难

**目标**：让不同员工的 delegate 真正并行，同时保持结果稳定、失败可解释。

**具体行动项**：

- [ ] `src/agent-extension.ts`：`RteamToolDefinition.executionMode` 改为可选或删除；注册 rteam 工具时不再声明 `executionMode: "sequential"`。
- [ ] `delegate` action 从 `for … await` 改为无并发上限的并行执行；target 结果按输入顺序返回；重复 target 不检查，由锁自然串行。
- [ ] 单次多 target 调用使用 `Promise.allSettled` 语义：某个 target 失败不提前返回；结果中包含成功项和失败项；有失败时 tool result 标记 `isError`，但不重试、不取消其他已完成/进行中的 target。
- [ ] 独立 `rteam` 调用（codemode `Promise.all` 或同一条消息）各自独立返回/拒绝；不增加全局失败处理。
- [ ] CLI `rteam delegate a b` 改为无并发上限的并行执行；不新增 `--concurrency`；按 target 顺序输出结果，失败按 target 隔离，退出码保持“有任一失败则非 0”。
- [ ] `src/agent-extension.ts` 的 prompt guidelines 增加：不同员工可并行；同员工仍排队；需要并行时直接发多个独立 delegate 调用，或一次传多个 target。
- [ ] 文档明确副作用：移除 sequential 后，同一条 assistant 消息里的 `rteam` 与 `bash`/`edit` 等工具也可能同时执行；不只 rteam 调用之间并行。
- [ ] 保持 `consult` 现有 `concurrency`/默认 4 不变；不要把 delegate 的无上限语义套到 consult。

### 📦 任务组 4：委派链与深度保护

**难度评级**：⭐⭐ 中等

**目标**：防止并行后 A→B→A 互等死锁，并限制无限递归。

**具体行动项**：

- [ ] 定义并传递 `RTEAM_DELEGATION_CHAIN`（祖先员工列表，逗号分隔；当前员工在扩展内追加，不把当前员工写进祖先值）。
- [ ] 给 `RpcProcess` 增加显式 `delegationChain` 字段，并在 `src/rpc.ts` 底部固定写入（无链写空串，显式清除继承值）；`src/chat.ts` 顶层运行也写空链。不能只通过 `options.env` 透传。
- [ ] `delegate` 前计算 `currentPath = [...ancestors, identity.employee]`：
  - target 已在 `currentPath` 中 → `DELEGATION_CYCLE`；
  - `currentPath.length >= 3` → `DELEGATION_DEPTH_EXCEEDED`；
  - 通过校验后，把 `currentPath` 作为子进程的 `RTEAM_DELEGATION_CHAIN`。
- [ ] CLI 直接 delegate 没有祖先链，目标员工从深度 1 开始；agent 嵌套 delegate 继承链。
- [ ] 链解析只接受合法员工名；损坏/未知条目按空链处理（只收紧，不放行）。
- [ ] 记录已知绕过：模型在 `bash` 里执行 `rteam delegate` 走 CLI 路径，没有祖先链，深度恒为 1；深度 3 只约束 rteam 工具链。
- [ ] 补测试：A→B 允许、B→A 拒绝、三级允许、第四级拒绝、CLI 无链、显式空链、环境变量传递。

### 📦 任务组 5：文档、测试与验收

**难度评级**：⭐⭐ 中等

**目标**：把并行语义、锁边界和风险写清楚，并完成质量门禁。

**具体行动项**：

- [ ] README：delegate 并行/同员工排队/无并发上限/失败语义/管理操作仍串行/三级深度限制；明确进程与 token 成本会随 target 数放大。
- [ ] `docs/acceptance.md` 增加并行 delegate 章节；真实 TUI 手工项保持 ⏳ pending。
- [ ] 测试覆盖：
  - agent 工具并行峰值 > 1；同 target 峰值 = 1；
  - 多 target 结果顺序稳定；
  - 部分失败不取消其他 target，tool result 标记错误；
  - CLI 并行 delegate 与退出码；
  - 锁竞争、update/delegate、fire/delegate、recruit 全局串行；
  - `fire --purge` 在 delegate 运行中必须等待，任务结束后 session 仍存在；
  - 管理锁超时行为；
  - 委派链/深度；
  - `consult` 现有并发行为不回归。
- [ ] 运行 `npx tsx --test test/*.test.ts`、`npm run typecheck`、`npm run compile`、`npm run check-dist`、`npm run acceptance`。
- [ ] 写 `plan/rteam-parallel-employees-report.md`，列出实测证据、未验证项和风险。
- [ ] 不提交；等待用户确认后再 commit。不要提交 `plan/want.txt`。

## 5. 验收标准

- codemode 中两个不同员工的 `tools.rteam(delegate)` 可并行；总耗时明显小于串行和。
- 同一员工的两个 delegate 仍按 FIFO 排队，不并发写 generation。
- `update`/`fire` 与同员工 delegate 不会并发修改该员工；`recruit`/`update`/`fire` 管理操作仍全局串行。
- 单次多 target 中一个失败，其他 target 仍完成并可在结果中看到。
- A→B→A 被拒绝；第 4 层委派被拒绝。
- `consult` 现有并发/默认 4 不变；非并行路径无回归。
- 182+ 测试全绿（新增测试后总数以实际为准），`check-dist` 与 acceptance 通过。

## 6. 已知风险

- 无并发上限意味着 10 个 target 会同时启动 10 个 pi 子进程和模型流；token/内存/进程压力由调用方承担。
- 移除 sequential 后，同一条消息的多个 rteam 调用都可能并行；锁只能保护已知的员工/管理状态，不能保护任意项目工具副作用。
- 管理操作全局串行会降低跨员工批量配置的速度，但这是刻意的安全取舍。
- 委派链深度 3 是产品限制，不是通用死锁证明；非 rteam 造成的锁等待仍需 lock timeout 兜底；bash 里的 CLI delegate 可绕过深度限制。
- 管理操作默认超时会让长任务期间的 `update`/`fire` 失败而不是无限等待；这是待确认的 UX 取舍。
- 真实 TUI/codemode 的并行交互仍可能需要手工验收；自动测试只能覆盖 fake/headless 路径。
