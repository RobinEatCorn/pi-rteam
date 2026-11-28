# 🚀 阶段性实施计划：rteam Phase 4 — 员工 model/thinking 配置与已有 session 生效

> 计划文件：`plan/rteam-phase-4-model-thinking.md`
> 触发问题：`rteam update --model` 只改员工 `settings.json`；已有聊天记录时，pi 会从 session 的 `model_change` 恢复旧模型，所以重启 chat 仍用旧模型。`thinking` 没有一等公民入口，只能绕过 `--setting defaultThinkingLevel=...`，也没有 `status`/`show` 展示。
> 宏观决策：**Q1 = A（员工显式 model/thinking 是权威配置）；Q2 = A（覆盖 chat + delegate + consult + compact；status 只读）；Q3 = A（员工级 thinking 一等公民）**。
> 依据：rteam 当前 `src/`；pi 1.7.0 安装版与 `../pi` 源码（`cli/args.ts`、`core/sdk.ts`、`core/session-manager.ts`、`core/agent-session.ts`、`core/model-resolver.ts`）。
> 状态：**TG1/TG2A/TG2B/TG2C/TG3 自动化完成（146/146 测试，compile/check-dist/release:check/acceptance 通过）；真实 TUI/真实模型手工验收 pending（`docs/acceptance.md` §9.2）**。结论：flags 单独为 **NO-GO**；采用 `rteam-agent` 扩展作为唯一权威应用器，且不传 `--model`/`--thinking`；`status` 用 `RTEAM_APPLY_BEHAVIOR=0` gate，并加 `CONFIG` 列显示 configured 与 actual 的差异。报告：`plan/rteam-phase-4-task-group-1-report.md`、`...-2a-report.md`、`...-2b-report.md`、`...-2c-report.md`、`plan/rteam-phase-4-report.md`。

---

## 1. 当前阶段目标与宏观共识 (Phase Objective & Consensus)

### 1.1 阶段目标

让员工的 model/thinking 成为**可复现的行为配置**：

- `rteam update --model` / `--thinking` 修改员工配置后，下一次 `chat` / `delegate` / `consult` / `compact` 使用新值；
- **已有聊天记录/已有 session 也生效**，不再被 session 里的旧 `model_change` / `thinking_level_change` 锁住；
- thinking 有正式入口、取值校验、`status`/`show` 展示；
- RPC 与 TUI 行为一致；`status` 只读，不因为查看状态而修改 session；
- 不修改 pi 源码，不提高 pi 最低版本（继续兼容 1.7.0）。

### 1.2 当前实现与根因（已核对）

| 事实 | 当前状态 |
| --- | --- |
| 员工模型配置 | `rteam recruit/update --model` 写 `settings.defaultProvider` / `defaultModel`；`--clear-model` 删除 |
| 员工 thinking 配置 | 没有专用 CLI/API；`rteam update --setting defaultThinkingLevel=high` 能写，但无校验、无展示 |
| chat 启动参数 | `pi -na --agent-dir <agentDir> --session <generation> --tools <allowlist>`，**没有** `--model` / `--thinking` |
| RPC 启动参数 | `pi --mode rpc -na --agent-dir <employeeDir> --session <generation> --tools <tools>`，同样没有 |
| pi 已有 session 行为 | 没有 CLI model 时，从 branch 最新 `model_change` 恢复模型；没有 CLI thinking 时，从 `thinking_level_change`（或 settings 默认）恢复 thinking |
| 结果 | 改员工 settings 后，已有 session 仍用旧值；`status` 读 RPC state，也显示旧 session 值 |
| pi 1.7.0 可用 flags | `--model <pattern>`、`--thinking <off\|minimal\|low\|medium\|high\|xhigh\|max>`，所有 mode 都解析 |
| 未确定 | TG1 已确认：flags 不追加 `model_change`；扩展 `session_start` 可追加并持久化；status 必须 env gate |

### 1.3 已确认的宏观决策

#### Q1 = A：员工显式 model/thinking 是权威配置

- 每次 `chat` / `delegate` / `consult` / `compact` 启动时，如果员工 `settings.json` **显式设置**了 model/thinking，就通过 `rteam-agent` 扩展在 `session_start` 应用（TG1 结论；不传 `--model`/`--thinking`）。
- 已有 session 的旧 `model_change` / `thinking_level_change` 不再优先；扩展通过 `pi.setModel()` / `pi.setThinkingLevel()` 追加新记录，使 resume/status 一致。
- 未显式设置的字段不应用，保留 session/pi 默认，避免 rteam 凭空发明默认值。
- chat 内 `/model`、`/thinking` 只影响当前进程；下一次 rteam 启动扩展重新应用员工配置（值不同时追加记录）。
- 不把 chat 内临时改动写回员工 `settings.json`，也不写回全局配置。

#### Q2 = A：覆盖所有执行路径，`status` 只读

- 应用：`chat`、`delegate`、`consult`、`compact`，由扩展在 `session_start` 执行。
- 例外：`status` 只做展示，不应用扩展逻辑；`RpcProcess` 注入 `RTEAM_APPLY_BEHAVIOR=0` 让扩展跳过。
- 理由：同一员工在 chat 与 delegate 下必须使用同一 model/thinking，否则产出/成本不可复现。
- `consult` 在临时 session 副本上运行；扩展写入只影响副本，不影响目标员工的真实 session。
- `compact` 使用员工配置，意味着摘要模型/思考级别也会随配置改变；这是有意的行为变化，需在文档中说明。

#### Q3 = A：员工级 thinking 一等公民

- `rteam recruit --thinking <level>` 与 `rteam update --thinking <level>` 写入 `settings.defaultThinkingLevel`。
- `rteam update --clear-thinking` 删除该键。
- 合法值固定为 pi 1.7.0 的 `off, minimal, low, medium, high, xhigh, max`；非法值在 rteam 侧直接拒绝。
- `status`/`show`/`--json` 展示 thinking；agent 的 `rteam` tool 的 `update` 也接受 `thinking`。
- `settings.modelThinkingLevels` 仍保留为 pi 高级能力：**只有员工显式设置 `defaultThinkingLevel` 时**，扩展才应用该值，此时显式 default 优先；未设置时不应用，保留 pi 的 per-model 行为。
- 本期不做 per-model CLI（`--thinking provider/model=level` 之类）。

### 1.4 行为语义表（执行时按此表实现）

| 场景 | 期望行为 |
| --- | --- |
| 员工有 `defaultProvider` + `defaultModel` | 扩展在启动时 `find()` + `setModel()`；不传 `--model` |
| 员工只有 `defaultModel` | 扩展按 model id 解析；解析失败 → warning + 保持当前模型，不退化 custom model |
| 员工没有 model 配置 | 扩展不应用；新 session 用 pi 默认，已有 session 保持其记录 |
| 员工有 `defaultThinkingLevel` | 扩展 `setThinkingLevel()`；模型不支持时由 pi clamp |
| 员工没有 thinking 配置 | 扩展不应用；保留 session/pi 默认（含 `modelThinkingLevels`） |
| `--clear-model` / `--clear-thinking` | 删除员工 override；扩展不再应用。已有 session 不会因此被重写；新 session 走 pi 默认 |
| `status` | `RTEAM_APPLY_BEHAVIOR=0`，扩展跳过；展示实际 session 值（`state.model` / `state.thinkingLevel`） |
| `show` | 展示员工配置值（configured model/thinking），以及当前 session/generation 概况 |
| chat 内改 model/thinking | 只写当前 session/overlay；下次 rteam 启动扩展按员工配置重新应用 |
| chat compaction restart | 新进程重新触发 `session_start`，扩展再次应用；同值不写，不同值追加记录 |
| RPC 自动 compaction/restart | 每次 `RpcProcess` 启动都触发扩展应用；不依赖 session 旧值 |

### 1.4.1 TG1 结论（已完成，2026-11-28）

真实 pi 1.7.0 探查结果（详见 `plan/rteam-phase-4-task-group-1-report.md`）：

- `--model` / `--thinking` 只在当前进程内生效；已有 session **不会追加** `model_change`，`thinking_level_change` 也只在旧 session 缺该条目时由 pi 补写一次。去掉 flags 重开/resume 会回落到 session 旧值。
- 因此 **flags 单独无法满足 Q1=A**：运行值虽然变了，但 resume/status 仍看到旧值，session 中没有权威记录。
- `rteam-agent` 扩展在 `session_start` 调用 `pi.setModel()` / `pi.setThinkingLevel()` 会真正 append `model_change` / `thinking_level_change`；resume/status 随后看到新值，且同值时会跳过（幂等）。
- **flags 与扩展不能同时用**：flags 先把 effective 值改好，扩展的“同值跳过”会导致 thinking 不落盘；即使强制 `setModel`，`setThinkingLevel` 同值仍 no-op。
- `status` 会加载同一个扩展；若扩展无条件应用，每次只读 status 都会写 session。必须用显式开关（建议 `RTEAM_APPLY_BEHAVIOR=0`）让 status 跳过。
- 扩展对“模型不存在 / 无凭据”是安全的（`find()` undefined / `setModel() === false` → 跳过）；flags 对这两种情况会静默退化为 custom model 或无 warning 切换，风险更高。

**TG1 推荐架构（用户已批准）**：扩展为唯一权威应用器；不传行为 flags；扩展内做同值跳过、模型解析失败/无凭据 warning、保持当前模型；status 通过 env gate 跳过。

### 1.5 非目标（本期不做）

- 不修改 `../pi` 源码，不要求 pi 版本 > 1.7.0。
- 不做 per-model thinking CLI；不替代 pi 的 `modelThinkingLevels`。
- 不做模型目录校验服务；不保证员工写的模型一定存在/有凭据（由 pi 报错/回退）。
- 不在 `rteam update` 时直接改写当前 session 文件（通过 pi 扩展 API 在启动时记录真实发生的 model/thinking 切换，是 TG1 推荐方案，待确认；不是 update 时改写）。
- 不处理 Windows 特有问题（本功能不新增平台相关路径）。
- 不改变 Phase 3 的展示层 overlay 语义；行为应用与 overlay 独立。

---

## 2. 微观决策授权范围 (Micro-Decision Authority)

执行 AI 可以在不改变上述宏观语义的前提下自行决定：

- 新模块命名（建议 `src/behavior.ts` 或 `src/employee-behavior.ts`）与 helper 位置；
- 扩展 `session_start` 中的读取/比较/日志顺序；
- 扩展解析失败/无凭据时的 warning 文案与 `ui.notify` 形式；
- thinking 合法值常量放在哪个模块、错误消息措辞；
- `status` 表格列宽/顺序、`show` 文本排版、`--json` 字段命名（但需保留/兼容现有 `model` 字段）；
- `rteam update` 对 `--setting defaultThinkingLevel` 的校验实现方式；
- 测试 fixture 的具体构造方式、fake-pi 日志字段；
- 文档措辞、示例、迁移说明；
- `--clear-model` 与 `--clear-thinking` 同时使用、以及与 `--model`/`--thinking` 冲突时的具体报错格式（必须明确失败，不能静默）。

以下不属于微观授权，遇到必须停下来问：

- 是否改成“session 优先/仅新会话默认”；
- 是否只对 chat 生效；
- 是否引入 per-model CLI；
- 是否直接改写 session 文件；
- 是否修改 pi 源码或提高最低版本。

---

## 3. ⚠️ 异常与变动汇报机制

**请执行 AI 注意**：计划赶不上变化。如果在此次执行过程中，发现实际情况与本计划有明显出入、基础假设被推翻、或遇到重大阻碍，**请立即停止后续执行，并向用户汇报问题。** 用户将会转述给规划 AI 进行重新规划。

特别是：

- 如果扩展在真实 TUI/RPC 下不能可靠应用（模型解析、无凭据、status gate）；
- 如果扩展写入 session 的副作用超出用户接受范围；
- 如果按 Q2=A 覆盖 `compact` 会改变现有 compaction 行为并造成不可接受的风险。

---

## 4. 任务分组与难度评级 (Task Groups)

### 🔍 任务组 1：pi 行为探查（已完成，2026-11-28）

- **难度评级**：⭐⭐ [中等]
- **目标**：在真实 pi 1.7.0 上确认 `--model`/`--thinking` 对已有 session 的覆盖、持久化、status/resume 语义，并决定 TG2 用“启动 flags”还是“rteam-agent 扩展内 setModel/setThinkingLevel”或两者组合。
- **环境与安全约束**：
  - Linux/WSL2，Node 24.16.0，pi 1.7.0；
  - 所有探查在 `/tmp/rteam-phase4-probe/` 做，使用 session **副本**；不写 `.rteam/`、员工 profile、真实全局配置；
  - **不要调用任何 rteam 工具**（delegate/consult/compact/list/show 等）；
  - 所有 `pi`/`script`/可能挂起的命令用 `timeout 30s` 包裹；不要裸启动交互 TUI；
  - 不发起真实模型请求（只用 `--mode rpc` 的 `get_state`/`get_session_stats`，不 `prompt`）；如必须发请求，先说明成本并避免。
- **探查行动项**：
  - [ ] 准备一个已有消息的 session 副本，记录 branch 中最新 `model_change` 与 `thinking_level_change`；记录文件 hash。
  - [ ] 用 `--mode rpc` 启动副本，分别测试：只 `--model <另一个已配置模型>`、只 `--thinking <不同级别>`、两者同时；调用 `get_state` 记录实际 model/thinking；关闭后检查 JSONL 是否新增 `model_change`/`thinking_level_change`。
  - [ ] 去掉 flags 重新启动同一副本，确认恢复的是旧值还是新值；模拟 `rteam status` 的只读读取，确认是否产生 session 写入。
  - [ ] 测试非法 thinking（如 `banana`）、模型不支持的高 level（如模型只支持 low/medium/high 时传 max）、不存在的模型、provider 无凭据：记录 warning/error、实际 state、是否回退 custom model。
  - [ ] 测试 `--model provider/model` 精确形式与 `--model modelId` 形式；确认与员工 `settings.json` 的 `defaultProvider/defaultModel` 组合一致。
  - [ ] 用临时扩展原型（放 `/tmp`，通过 `--extension` 加载）在 `session_start` 中调用 `ctx.modelRegistry.find` + `pi.setModel` + `pi.setThinkingLevel`；比较 JSONL 写入、state、status/resume 与 flags 方案的差异。
  - [ ] 检查 TUI 的 `--thinking` 是否与 RPC 共用同一解析路径；如无法安全启动 TUI，记录“未实测”，不要用 PTY 硬跑。
  - [ ] 结论必须明确回答：flags 是否足以满足 Q1/Q2；若不满足，推荐扩展方案还是“flags + 接受 status/resume 差异”；给出 TG2 的最终机制建议。
- **⚠️ 探查汇报**：完成后写 `plan/rteam-phase-4-task-group-1-report.md`，包含矩阵、原始命令、关键 JSONL 片段、风险与 go/no-go。**报告后立即停止，不进入 TG2**，等待规划 AI/用户复核。

---

### 📦 任务组 2A：配置模型、CLI 与展示入口（TG1 通过后）

- **难度评级**：⭐⭐ [中等]
- **目标**：让 thinking 成为与 model 对称的一等配置，并保证配置写入/清除/展示正确。
- **具体行动项**：
  - [ ] 新增 thinking 合法值常量与校验（`off|minimal|low|medium|high|xhigh|max`），错误用 `INVALID_INPUT`/usage error。
  - [ ] `RecruitEmployeeInput` / `UpdateEmployeeInput` 增加 `thinking` 字段；写入/删除 `settings.defaultThinkingLevel`；不碰 `modelThinkingLevels`。
  - [ ] `rteam recruit` / `rteam update` 增加 `--thinking <level>`；`rteam update` 增加 `--clear-thinking`；更新 usage 文本。
  - [ ] `--model` 与 `--clear-model`、`--thinking` 与 `--clear-thinking` 成对冲突检测；`--setting defaultThinkingLevel=...` 也校验（避免写入非法值）。
  - [ ] agent 的 `rteam` tool schema 增加 `thinking`；`update` action 支持 `thinking`，`recruit` action 如已有 model 也支持 thinking；保持权限检查不变。
  - [ ] `rteam update` 的 `changed`/cache-invalidation 输出包含 model/thinking 变化说明；busy 时提示“下次启动生效”。
  - [ ] `rteam show` 文本/JSON 增加 configured model/thinking；`rteam status --json` 增加 configured 字段（不改变现有 `model` 字段含义）。
  - [ ] 复用/抽取 `parseModelSpec` 附近的解析逻辑，避免 CLI 与 agent tool 两套行为分叉。
- **测试（可在 TG3 统一补，但本组至少加最小单测）**：
  - [ ] recruit/update 写入、清除、非法值、冲突 flags；
  - [ ] agent tool schema/参数透传；
  - [ ] show/status JSON 字段。

---

### 📦 任务组 2B：启动行为注入（TG1 通过后，机制按 TG1 结论）

- **难度评级**：⭐⭐⭐ [困难]
- **目标**：让 chat/RPC 在已有 session 上使用员工显式 model/thinking，同时保持 status 只读。
- **TG1 结论（2026-11-28）**：flags 单独 **NO-GO**；推荐“扩展为唯一权威应用器、不传 flags；status 用 `RTEAM_APPLY_BEHAVIOR=0` gate”。以下原“默认/备选”顺序按 TG1 调整为：扩展为推荐，flags 仅作不接受 session 追加时的降级备选。
- **推荐方案（TG1 结论，用户已批准）**：扩展为唯一权威应用器；**不传** `--model`/`--thinking`。
  - [ ] 扩展 `rteam-agent.ts` 的 `RteamPiApi`，增加 `setModel` / `getThinkingLevel` / `setThinkingLevel`（或在现有类型上增加最小声明），并在 `session_start`（`startup`/`resume`/`new`/`fork`）读取员工 `settings.json` 的 `defaultProvider/defaultModel/defaultThinkingLevel`。
  - [ ] 目标模型：用 `ctx.modelRegistry.find(provider, modelId)` 解析；找不到则 warning + 保持当前模型，**不要**退化为 custom model。
  - [ ] `pi.setModel(model)` 返回 `false`（无凭据）→ warning + 保持当前模型；成功后如有显式 `defaultThinkingLevel`，再 `pi.setThinkingLevel(level)`。
  - [ ] 同值跳过，避免每次启动重复写；`session_start` 是 await 的，首条命令前完成，无竞态。
  - [ ] `RpcProcess` 增加 `applyBehavior?: boolean`：`delegate`/`consult`/`compact` 为 true；`getEmployeeStatus` 为 false，并注入 `RTEAM_APPLY_BEHAVIOR=0`。chat/task 显式注入 `1`，避免继承外部环境变量。
  - [ ] 扩展内 `RTEAM_APPLY_BEHAVIOR=0` 时整体 return；status 不得写 session。
  - [ ] 不修改 `RTEAM_*`、`--session`、`--tools`、`--agent-dir` 语义；不改 Phase 3 overlay 生成逻辑。
  - [ ] 若 `ensureRteamAgentExtension` 发现员工用了自定义 `rteam-agent.ts`（`skippedCustom`）且员工有显式 model/thinking：**fail closed**，给出可操作错误（恢复生成扩展或清除行为配置）；不要静默退回 flags。
- **降级备选（仅在不接受扩展写 session 时；需弱化 Q1=A 的验收）**：
  - [ ] 从 `employee.settings` 生成 `["--model", spec]` / `["--thinking", level]`，chat/RPC 启动时传入；status 不传。
  - [ ] 接受 resume/status 看到旧值的限制，并在文档/验收中明确降级；不采用此备选时不要保留 flags。
- **必须保持**：
  - [ ] `status` 只读：不应用扩展、不传 `--model`/`--thinking`、不新增 session 写入；
  - [ ] `consult` 只改临时副本；
  - [ ] `chat` 的 Phase 3 presentation overlay 不受影响；
  - [ ] RPC `--tools` allowlist、`-na`、caller identity 不变；
  - [ ] flags 与扩展不得同时启用（TG1 实测会互相破坏）。

---

### 📦 任务组 2C：status/show 展示与只读语义（可与 2A/2B 合并）

- **难度评级**：⭐ [简单]
- **具体行动项**：
  - [ ] `RpcState.thinkingLevel` 映射到 `EmployeeStatus.thinking`（仅展示）。
  - [ ] `status` 人类表格增加 `THINKING` 列（保留 `MODEL` 现有“实际 session”语义）和 `CONFIG` 列（configured 与 actual 不同时显示）；`--json` 增加 `thinking`、`configuredModel`、`configuredThinking`。
  - [ ] `show` 文本增加 `Configured model` / `Configured thinking`；`show --json` 明确包含。
  - [ ] 文档说明：`status` 是实际值，`show` 是配置值；更新后需下一次 chat/RPC 启动才反映到 actual。
  - [ ] 确保 `status` 不因为新增字段而启用行为应用。

---

### 📦 任务组 3：测试、文档与验收

- **难度评级**：⭐⭐ [中等]
- **测试**：
  - [ ] 单测：thinking 校验、recruit/update 写入/清除、冲突 flags、agent tool 参数、扩展配置解析（有/无 provider、有/无 thinking、非法 legacy 值、模型不存在/无凭据的跳过逻辑）。
  - [ ] 集成（fake-pi）：已有 session + 更新 settings 后，chat/RPC 启动 env 为 `RTEAM_APPLY_BEHAVIOR=1` 且**不含** `--model`/`--thinking`；`status` env 为 `0`；overlay/`--no-user-settings` 路径一致；compaction restart 复用。
  - [ ] 集成：`--clear-model`/`--clear-thinking` 后扩展不再应用；非法值不写入。
  - [ ] 集成：`status --json` 包含 actual/configured；`show --json` 包含 configured；`status` 不修改 session（可用 fake-pi 日志/真实副本 hash）。
  - [ ] 真实 pi 回归：用 TG1 的副本复测扩展路径（`session_start` → `setModel`/`setThinkingLevel`）的 JSONL/state/resume；若采用降级 flags，复测 flags 限制。
  - [ ] 全量：`npm run typecheck`、`npx tsx --test test/*.test.ts`、`npm run compile`、`npm run check-dist`、`npm run acceptance`；必要时 `npm run release:check`。不要跑 `npm test`（pretest 会重写已跟踪的 `dist/`）。
- **文档**：
  - [ ] README `recruit`/`update` options 增加 `--thinking`/`--clear-thinking`；`status`/`show` 字段说明。
  - [ ] 新增“Model and thinking configuration”小节：权威语义、已有 session 覆盖、chat 内改动不持久、`--clear-*` 语义、per-model `modelThinkingLevels` 交互、status vs show、resume 限制。
  - [ ] 更新 `docs/acceptance.md`（新增 Phase 4 矩阵；真实 TUI/RPC 项按实际状态标注）。
  - [ ] 说明 `--no-user-settings` 只影响展示层，不影响 model/thinking 行为配置。
- **手工验收（真实 TUI/RPC）**：
  - [ ] 已有历史的员工，`rteam update --model`/`--thinking` 后重启 chat，确认实际使用新值；
  - [ ] `rteam status` 显示 actual；`rteam show` 显示 configured；
  - [ ] chat 内 `/model`/`/thinking` 改动，退出再启动恢复员工配置；
  - [ ] `delegate`/`consult`/`compact` 使用新配置；
  - [ ] `--clear-model`/`--clear-thinking` 后不再强制；新 session 走 pi 默认；
  - [ ] `modelThinkingLevels` 在未设置 `defaultThinkingLevel` 时仍按 pi 行为工作；
  - [ ] 失败/回退（模型不存在、level 不支持）有清晰提示。

---

## 5. 验收标准 (Acceptance Criteria)

满足以下全部条件才算 Phase 4 完成：

1. **已有 session 生效**：员工已有聊天记录时，`rteam update --model X` 后下一次 chat/RPC 使用 X，而不是 session 里的旧模型。
2. **thinking 生效**：`rteam update --thinking high` 后下一次 chat/RPC 使用 high；模型不支持时被 pi clamp，不崩溃。
3. **thinking 入口完整**：CLI、agent tool、`--clear-thinking`、非法值校验、`show`/`status` 展示均可用。
4. **范围一致**：chat / delegate / consult / compact 使用同一员工配置；`status` 不启用行为应用。
5. **status 只读**：查看 status 不新增/改写 session 的 model/thinking 条目（除非 pi 既有兼容行为；不得由本次扩展应用引起）。
6. **不破坏 Phase 3**：presentation overlay、`--no-user-settings`、RTEAM handoff、session 路径、tool allowlist、caller identity 全部保持。
7. **测试/文档**：新增测试通过，README/docs 更新，手工验收项有明确状态。
8. **兼容性**：只依赖 pi 1.7.0 已发布行为；不改 pi 源码。

---

## 6. 风险与已知限制

- **扩展会写 session**：每次员工配置与 session 记录不一致时，扩展会追加 1–2 条 `model_change`/`thinking_level_change`。这是 Q1=A 的持久化代价，不是 `rteam update` 直接改写。
- **flags 不能与扩展混用**：TG1 实测会破坏 thinking 落盘；TG2B 只能选一种机制，推荐扩展。
- **status env gate 必须可靠**：若漏注入 `RTEAM_APPLY_BEHAVIOR=0`，每次 status 都会写 session；需集成测试 + 真实副本 hash 回归。
- **自定义 rteam-agent 扩展**：若员工替换了生成扩展（`skippedCustom`），行为应用会缺失；推荐 fail closed，至少 warning，不能静默退回 flags。
- **status 的 actual 值可能滞后**：更新配置后、下一次启动前，`status` 仍显示旧 session 值；这是有意的只读语义，需在文档中解释，并用 `show` 展示 configured。
- **chat 内改动不持久**：Q1=A 的代价。用户若希望保留临时 `/model`，需要直接使用 pi 或调整员工配置；文档需明确。
- **`--clear-*` 不重置已有 session**：删除 override 后扩展不再应用，已有 session 仍可能恢复旧记录；新 session 才走 pi 默认。若用户要求“清空并立即重置”，需要后续单独设计。
- **per-model `modelThinkingLevels`**：显式 `defaultThinkingLevel` 存在时会覆盖 per-model；未设置时保留 pi 行为。执行/文档不能把两者混为一谈。
- **compact 模型变化**：Q2=A 会让摘要使用新模型/thinking，可能改变摘要质量、成本与缓存；需在文档中提示。
- **配置更新与运行中进程**：`rteam update` 不改变已运行的 chat/RPC；下一次启动生效。busy 时 update 可能仍可写配置，需提示用户。
- **status 启动 pi 的既有副作用**：当前 status 会启动 RPC 读取 state；pi 对旧 session 可能补写 thinking metadata。本次通过 env gate 确保扩展不额外写入。

---

## 7. 执行顺序与停止点

1. [x] **TG1 已完成**：真实 pi 1.7.0 探查，报告 `plan/rteam-phase-4-task-group-1-report.md`；结论 flags 单独 NO-GO，推荐扩展方案。
2. [x] **批准点（已完成）**：用户已确认“扩展在启动时向 session 追加 1–2 条 `model_change`/`thinking_level_change`”的语义；进入 TG2。
3. [x] **TG2A/TG2B/TG2C 已完成**：配置/CLI/agent tool、扩展应用 + status gate、status/show 展示（含 `CONFIG` 列）；146/146 测试通过；报告 `plan/rteam-phase-4-task-group-2a-report.md`、`...-2b-report.md`、`...-2c-report.md`。
4. [x] **TG3 自动化完成**：README/docs/最终报告；typecheck、146/146 测试、compile、check-dist、release:check、acceptance 通过；真实 TUI/真实模型手工验收 pending（`docs/acceptance.md` §9.2）。
5. 任何阶段发现宏观假设被推翻，立即停止并汇报。

---

## 8. 备注：本次 compact 的由来

上一轮用户明确要求“自己给自己 compact 一下”，rteam 将 self-compaction 排在安全点执行；本次会话在任务边界执行了该请求，不是新的异常。用户已表示先不追这个 bug，本计划不展开。
