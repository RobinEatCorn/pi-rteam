# rteam 员工改名与员工总费用显示计划

> 状态：**TG1–TG4 完成（复核后 243/243 测试）；真实 TUI/手工验收 pending；未 commit**。
> 计划：`plan/rteam-rename-total-cost.md`；探查报告：`plan/rteam-rename-total-cost-probe-report.md`。
> 目标：支持安全地给员工改名；在 status/show 中显示该员工跨全部 generation 的总费用。
> 基线：HEAD `dde9d7a`，pi 1.7.0。

## 1. 当前阶段目标与宏观共识

### 已确认决策

| 决策 | 结论 |
| --- | --- |
| 改名入口 | CLI `rteam rename <old> <new>` + agent `rteam` 的 `rename` action（`manage` 权限） |
| agent 自改名 | 不允许；agent 只能改其他员工 |
| 改名占用策略 | 仅当目标员工 idle（无 held、无排队）时允许；busy 立即 `EMPLOYEE_BUSY`，不等待 |
| inactive 员工 | 允许改名；保留 `active`/`firedAt` |
| 改名语义 | **硬改名**：旧名字释放，不保留 alias；sessions/AGENTS/历史文本不重写；更新目录、`employee.json.name`、生成的 `rteam-agent.ts`；删除旧 chat overlay |
| 旧锁目录 | 不改名、不移动、不清理，保留为空 tombstone；删除/移动会让已排队 waiter 永久悬挂 |
| 历史路径 | **TG1 已验证** pi 不读 `parentSession` 来 resume/加载；不重写历史；TUI `/resume` 树会降级为并列根节点 |
| 自定义扩展 | `extensions/rteam-agent.ts` 不是生成版时拒绝改名，提示恢复生成版 |
| 费用口径 | 该员工所有 generation 的 assistant + compaction/branch_summary + `type:"usage"` + `toolResult.usage`，按 **entry id** 去重；只算该员工自己的模型调用（已确认） |
| 费用显示 | `status` 新增 `COST` 列；`status --json` 新增 `totalCost`；`show` 显示总费用；`list` 不变 |
| 现有 `status.cost` | 保留为 pi 当前 session 的 cost；新增 `totalCost` 表示跨 generation 去重总额 |
| 费用失败 | 扫描失败不阻断 status；显示 `-` 并 warning |
| 暂不做 | 新 `rteam cost` 命令、alias/redirect、重写历史 session、把子员工费用汇总给调用者 |

### TG1 探查结论

- **改名 GO**：pi 的 `parentSession` 仅用于 TUI `/resume` 树；旧路径缺失只是降级为根节点，不影响 `--session`/RPC/resume。
- **锁修正**：`timeoutMs:1` 不能模拟 tryAcquire（空闲锁 4/10 误报）；必须新增真正的 `tryAcquire()`；旧锁目录删/移都会让 waiter 永久悬挂，必须原地保留；死进程要用 `staleMs:0` 当 idle。
- **事务修正**：只 move 目录会因 `employee.json.name` 交叉校验立即无效；不重写生成扩展会在 compact/handoff 时重建旧目录（幽灵员工）；move 前预生成 metadata/扩展文本，失败必须回滚，移回失败要停止并给人工修复指引。
- **费用修正**：只算 assistant 会低估约 11%；pi 的 `get_session_stats.cost` 实际累加 4 类 usage；跨代重复 id 高估约 27%，必须按 entry id 去重；真实数据重复费用一致（先到先得安全）。

## 2. 为什么改名不能只改目录

员工名字同时出现在：

- `.rteam/employees/<name>/` 目录与 `employee.json.name`；
- 生成的 `extensions/rteam-agent.ts` identity（含绝对 `employeeDir`）；
- `.rteam/locks/<name>/` 员工锁作用域；
- `.rteam/runtime/chat/<name>/...` presentation overlay；
- 历史 session 的 `parentSession` 绝对路径；
- `AGENTS.md`、历史消息、`from` 等文本引用。

因此改名必须作为一个受锁保护的事务：先确认 idle，再移动目录、更新 metadata/生成扩展，最后处理旧 overlay/lock；任何一步失败都要尽量回滚目录。

## 3. 微观决策授权范围

执行 AI 可以自行决定：

- `src/rename.ts`/`management.ts` 的具体模块划分、事务步骤和错误码文案。
- `tryAcquire`（非阻塞取锁）或等价的 idle 检查实现；不能改变“busy 立即失败”的语义。
- 目录移动的原子性策略、回滚实现；旧锁 tombstone 必须原地保留，不清理。
- 费用扫描器的文件名/API、entry id 缺失时的保守策略、warning 文案。
- `COST` 格式化精度（建议沿用 `$0.0000` 风格）、`show` 输出字段顺序。
- 测试 fixture、README/acceptance 的具体措辞。

不在授权范围、需要重新确认的：

- 把改名改成 alias/redirect 或重写历史 session；
- 允许 busy 员工改名；
- 把费用口径改成只算当前 generation/session；
- 把 delegated work 的费用汇总给调用者；
- 新增 `rteam cost` 命令或修改 `list` 输出。

## 4. 异常与变动汇报机制

**请执行 AI 注意**：计划赶不上变化。若出现以下情况，立即停止后续动作并向用户汇报：

- TG1 发现 pi 依赖 `parentSession` 旧路径，改名后会话无法 resume/读取；
- 改名锁策略无法避免等待者悬挂，或需要修改 pi 源码；
- 费用扫描无法可靠去重，或 message id 在真实 session 中不唯一；
- 加 `COST` 列导致现有 status 测试/acceptance 无法稳定适配；
- 需要修改 `.rteam/` 以外的系统状态或引入新依赖。

## 5. 任务分组与难度评级

### 🔍 任务组 1：改名与费用口径探查（✅ 已完成）

**难度评级**：⭐⭐ 中等

**探查产物**：`plan/rteam-rename-total-cost-probe-report.md`

**结论**：改名方向 GO；`parentSession` 不影响加载；必须新增 `tryAcquire()`、原地锁 tombstone、预生成 metadata/扩展；费用必须对齐 pi 的四类 usage 并按 entry id 去重。

### 📦 任务组 2：员工改名

**难度评级**：⭐⭐⭐ 困难

**目标**：安全地硬改名，保留历史、设置和活跃状态。

**具体行动项**：

- [ ] 在 `src/lock.ts` 增加真正的 `FifoLock.tryAcquire()`（非阻塞、单次、支持 `staleMs`）；不要用 `timeoutMs:1` 模拟。
- [ ] 新增改名事务（建议 `src/rename.ts`，由 `src/management.ts` 或 operations 暴露）：
  - 校验 old/new 名称合法、old != new、old 存在、new 不存在；
  - 获取 company mutation lock（默认 30s），再以 `tryAcquire(old, staleMs:0)` 获取 old employee lock；失败立即 `EMPLOYEE_BUSY`，不等待、不排队；
  - 检查 old `extensions/rteam-agent.ts` 是否为生成版（导出 `RTEAM_GENERATED_MARKER` 或加 `isGeneratedAgentExtension`）；自定义则拒绝；
  - move **之前**预生成新 `employee.json` JSON 和新扩展文本，缩小“两个名字都不可用”的窗口；
  - `renameSync(oldDir, newDir)`；立即原子写新 metadata 并重新校验；重写生成扩展 identity；
  - 失败时移回目录并恢复已写内容；**移回失败**必须停止并给出人工修复指引；
  - 旧 `.rteam/locks/<old>` 原地保留，不删、不移、不清理；
  - 旧 overlay 在事务成功后按旧名删除，失败只 warning；新 chat 自然生成新 overlay；
  - 不重写 sessions/AGENTS/history；不创建旧名字 alias；
  - 可选检查 `locks/<new>` 是否有活 ticket/持有者并 warning。
- [ ] CLI `rteam rename <old> <new> [--lock-timeout <seconds>] [--json]`；加入 HELP、usage、错误码。
- [ ] agent `rteam` 新增 `rename` action：`target` = old，`name` = new；`assertPermission(caller, "manage")`；禁止 caller 改自己；schema/prompt guidelines 更新。
- [ ] README 权限表、命令表、改名限制、历史路径/自定义扩展开关。
- [ ] 测试：idle 改名、inactive 改名、new 冲突、busy/queue 拒绝、`tryAcquire` 四种状态（空闲/活持有/活排队/死进程）、自定义扩展拒绝、overlay 清理、旧锁 tombstone、半完成态与幽灵目录回归、失败回滚、CLI/agent 一致性、历史文件 sha256 不变。

### 📦 任务组 3：员工总费用

**难度评级**：⭐⭐ 中等

**目标**：计算跨 generation 的去重总费用并显示，不影响 status 只读性。

**具体行动项**：

- [ ] 新增 `src/cost.ts`（或等价）：
  - 遍历 `metadata.generation.generations` 的记录；
  - 流式读取存在的 session 文件；容忍缺失/损坏行，返回 warning；
  - **对齐 pi `getSessionStats` 的四类 usage**：assistant message、`compaction`/`branch_summary`、`type:"usage"`、`toolResult.usage`；
  - cost 取值：`cost.total` 优先，数字次之，其它形状计 0；`Number.isFinite` 过滤；缺失不逐条 warning；
  - 先按 `entry.id` 去重，再取值（重复复制只算一次）；无 id 时每个条目各算一次 + warning；同文件重复 id 先到先得 + warning；
  - 末尾无换行半行静默跳过；其它坏行计数 warning；
  - 返回 `totalCost`、扫描/缺失 generation 数、entries、duplicates、missingCost、missingId、malformed、warnings；
  - 接口建议 `scanEmployeeCost(employee): EmployeeCostScan` / `formatCost`；
  - 扫描失败只降级为无 `totalCost` + warning，不抛异常。
- [ ] `EmployeeStatus` 增加可选 `totalCost?: number`；保留现有 `cost`（当前 session/generation）。
- [ ] `status` 人类表格新增 `COST` 列（插在 `CONFIG` 之后），格式 `$0.0000`；无数据 `-`。表头变为 `NAME ACTIVE BUSY GEN MODEL THINKING CONFIG COST CONTEXT ACTIVITY`；探查确认插在索引 7 不会移动现有 `row[0/4/5/6]` 断言，只需改表头字符串。
- [ ] `status --json` 增加 `totalCost`；失败时省略字段并带 warning，不改变退出码。
- [ ] `show` / `show --json` 增加总费用字段（建议 `totalCost`）；`list` 不变。
- [ ] 文档说明费用口径、四类 usage、去重、当前 session `cost` 与 `totalCost` 的区别、扫描成本。
- [ ] 测试：单/多 generation、重复 entry id、四类 usage、数字/object cost、缺失/损坏 usage、空 session、inactive 员工、status 表格/JSON、show、改名后费用仍可读。

### 📦 任务组 4：回归、文档与验收

**难度评级**：⭐⭐ 中等

**目标**：完成质量门禁和报告。

**具体行动项**：

- [ ] README：rename 命令/agent action/权限/限制；status `COST` 列；`cost` vs `totalCost`；历史路径、旧锁 tombstone、`/resume` 树降级。
- [ ] `docs/acceptance.md` 增加 rename + total cost 章节；真实 TUI/rename 手工项保持 ⏳ pending。
- [ ] 测试覆盖上述场景；确保现有 **209** 测试不回归。
- [ ] 跑 `npx tsx --test test/*.test.ts`、`npm run typecheck`、`npm run compile`、`npm run check-dist`、`npm run acceptance`。
- [ ] 写 `plan/rteam-rename-total-cost-report.md`，列出证据、未验证项和风险。
- [ ] 不 commit；等用户确认。不要提交 `plan/want.txt`。

## 6. 验收标准

- 空闲员工改名后，旧目录/旧名字不可用，新名字可 `list/show/status/history/chat`；设置、生成记录、sessions、权限、active 状态完整保留。
- busy 员工改名立即 `EMPLOYEE_BUSY`，不产生目录移动或数据丢失。
- 自定义 `rteam-agent.ts` 员工改名被明确拒绝，原数据不变。
- 改名后旧 chat overlay 不再使用；新 chat 生成新 overlay。
- `status` 人类表格显示 `COST`，`status --json` 有 `totalCost`；`show` 可见总费用。
- 总费用不重复计算跨 generation 复制的消息；损坏 session 只产生 warning，不阻断其他员工 status。
- 现有 209+ 测试全绿，check-dist/acceptance 通过。

## 7. 已知风险

- 硬改名不保留 alias；任何外部脚本/记忆中的旧名字会失效。
- 历史 session 的 `parentSession` 指向旧绝对路径；TG1 已验证 pi 不依赖它 resume，TUI `/resume` 树会降级为并列根（纯展示）。
- 改名事务存在 ~1–2ms 的“两个名字都不可用”窗口；`list/show/status` 不取锁，可能瞬时看到 ERROR。
- 旧 `.rteam/locks/<old>` 永久保留为空 tombstone；不清理是刻意的安全取舍。
- 删除旧 chat overlay 时，如果 overlay 内是复制而非 symlink 的 `bin/`，会丢失 fd/rg 缓存，下次可能重新下载。
- 费用扫描按 entry id 去重；缺少 id 或异常 usage 可能低估/无法计算，结果必须带 warning。
- 总费用对齐 pi 的四类 usage，但仍是历史记录估算，不保证等于 provider 账单（缓存、折扣、失败请求、`totalFromProvider` 差异）。
- status 新增列会改变人类可读表格；脚本应使用 `--json`。
