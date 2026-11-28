# Phase 4 最终报告：员工 model/thinking 配置与已有 session 生效

> 状态：**TG1 / TG2A / TG2B / TG2C / TG3 文档与自动化验收全部完成。**
> 自动化：`typecheck`、146/146 测试、`compile`、`check-dist`、`release:check`、`acceptance` 全绿。
> 未完成：真实 TUI / 真实模型的手工验收（9 项，全部 ⏳ pending，agent 未启动 TUI）。
> 未提交（`git status` 中 `README.md`、`docs/acceptance.md` 为本阶段改动；`dist/**` 与 `src/**` 无未提交差异）。

- 计划：`plan/rteam-phase-4-model-thinking.md`
- 任务组报告：[TG1](rteam-phase-4-task-group-1-report.md) · [TG2A](rteam-phase-4-task-group-2a-report.md) · [TG2B](rteam-phase-4-task-group-2b-report.md) · [TG2C](rteam-phase-4-task-group-2c-report.md)
- 验收清单：`docs/acceptance.md` §9

---

## 1. 目标与宏观决策

**问题**：`rteam update --model` 只改员工 `settings.json`，但已有 session 会从自己的 `model_change` 恢复旧模型，因此重启 chat 仍用旧模型；`thinking` 没有一等公民入口，也没有 `status`/`show` 展示。

| 决策 | 内容 |
| --- | --- |
| **Q1 = A** | 员工显式 `defaultProvider/defaultModel/defaultThinkingLevel` 是**权威配置**；已有 session 也被覆盖 |
| **Q2 = A** | 覆盖 `chat` / `delegate` / `consult` / `compact` 所有执行路径；`status` **只读** |
| **Q3 = A** | 员工级 thinking 为一等公民（CLI / agent tool / 校验 / 展示） |

非目标：不改 pi 源码、不提最低版本（仍 1.7.0）、不做 per-model CLI、不在 `rteam update` 时直接改写 session、不改变 Phase 3 overlay 语义。

---

## 2. TG1 结论：`--model` / `--thinking` flags 为 NO-GO

真实 pi 1.7.0 探查（`plan/rteam-phase-4-task-group-1-report.md`）：

| 事实 | 证据 |
| --- | --- |
| flags 只影响当前进程，**不追加** `model_change` | 4 组用例：effective 变了，session sha 不变 |
| 去掉 flags 重开/resume 回落到 session 旧值 | `flash/high` → 设 `v4-pro/low` → 重开仍 `flash/high` |
| `--thinking` 仅在旧 session **缺** `thinking_level_change` 时落盘一次 | 元数据补写路径 |
| 扩展 `pi.setModel`/`setThinkingLevel` **会**追加条目 | 扩展用例：`model_change` + `thinking_level_change`，重开后保留 |
| flags + 扩展会**互相破坏** | flags 先改 effective → 扩展“同值跳过” → thinking 不落盘（强制 `setModel` 也不行） |
| flags 对不存在模型退化为**虚构 custom model**；对无凭据 provider **完全静默** | `does-not-exist`、`anthropic/*` 用例 |
| 扩展对上述两种情况安全（`find()` undefined / `setModel()===false`） | 扩展用例 |
| `status` 会加载同一扩展 → 必须能跳过，否则每次只读都写 session | 扩展 + 只读启动用例 |

→ **结论：flags 单独无法满足 Q1=A（resume/status 不一致），采用扩展为唯一权威应用器，不传 flags，`status` 用 env gate 跳过。**

---

## 3. 最终架构

```
rteam chat / delegate / consult / compact
      │  env RTEAM_APPLY_BEHAVIOR=1   (runTui / RpcProcess, 显式覆盖父进程值)
      ▼
  pi (agentDir = employee profile)
      │
      ├── extensions/rteam-agent.ts  ── session_start ──►  读 settings.json
      │                                                    readConfiguredBehavior()
      │                                                    ctx.modelRegistry.find()
      │                                                    pi.setModel() / pi.setThinkingLevel()
      │                                                    → append model_change / thinking_level_change
      │                                                    同值跳过；失败 warning + 保持当前
      └── 不向 pi 传 --model / --thinking（启动参数中不存在）

rteam status
      │  env RTEAM_APPLY_BEHAVIOR=0
      ▼
  pi: 扩展在 session_start 立即 return → 只读 get_state / get_session_stats
```

关键不变量：

1. **单一应用器**：只有扩展改 model/thinking；`src/` 中不存在向 pi 注入 `--model`/`--thinking` 的启动参数。
2. **幂等**：与 session 当前值相同则不写；配置不变不会累积 session 条目。
3. **失败安全**：模型不在目录 / 无凭据 / settings 损坏 / pi 缺 API → warning + 保持当前模型，不 crash、不污染 session、不构造 custom model。
4. **status 三层只读**：`applyBehavior=false` → env `0` → 扩展 return；且不带行为 flags。
5. **告警可见**：TUI 走 `ctx.ui.notify`；RPC 侧 `notify` 汇入 `uiWarnings`，CLI 打印 `rteam: ui: …`。

---

## 4. 任务组交付

| 组 | 内容 | 报告 |
| --- | --- | --- |
| **TG1** | 真实 pi 1.7.0 行为矩阵（flags vs 扩展）、回退矩阵、go/no-go | [TG1](rteam-phase-4-task-group-1-report.md) |
| **TG2A** | `src/thinking.ts`（常量/校验/`readConfiguredBehavior`）；`recruit/update --thinking`、`--clear-thinking`、`--setting defaultThinkingLevel` 校验；agent tool `thinking`/`clearThinking`；`show` configured | [TG2A](rteam-phase-4-task-group-2a-report.md) |
| **TG2B** | 扩展 `session_start` 应用器（同值跳过、失败 warning）；`RTEAM_APPLY_BEHAVIOR` gate（chat/task=1、status=0）；`skippedCustom` 告警；RPC `notify` → `uiWarnings` | [TG2B](rteam-phase-4-task-group-2b-report.md) |
| **TG2C** | `EmployeeStatus.thinking` / `configuredModel` / `configuredThinking`；`status` 表格 `THINKING` + `CONFIG` 列 | [TG2C](rteam-phase-4-task-group-2c-report.md) |
| **TG3** | README「Model and thinking configuration」+ 选项/局限；`docs/acceptance.md` §9（自动化 + 9 项 ⏳ 手工矩阵）；本报告 | 本文件 |

代码交付（Phase 4 累计）：

```text
新增  src/thinking.ts
改    src/types.ts  src/scaffold.ts  src/operations.ts  src/cli.ts
      src/agent-extension.ts  src/rpc.ts  src/runtime.ts  src/chat.ts  src/index.ts
测试  test/thinking.test.ts (新)  test/cli-thinking.test.ts (新)
      test/operations.test.ts  test/scaffold.test.ts  test/agent-extension.test.ts
      test/runtime.test.ts  test/rpc.test.ts  test/chat-presentation-integration.test.ts
      test/fixtures/fake-pi.mjs
文档  README.md  docs/acceptance.md
```

---

## 5. 检查结果（真实输出，按顺序执行）

```
$ npm run typecheck
> tsc -p tsconfig.json --noEmit
（无诊断输出）                                    → exit 0

$ npx tsx --test test/*.test.ts
ℹ tests 146   ℹ pass 146   ℹ fail 0   ℹ duration_ms 47815
                                                  → exit 0

$ npm run compile
> tsc -p tsconfig.json && chmod +x dist/cli.js    → exit 0

$ npm run check-dist
== check-dist: building src/ in a clean temporary directory ==
check-dist: dist/ matches a clean build of src/.  → exit 0

$ npm run release:check
(typecheck + check-dist + npm test(146) + compile + npm pack --dry-run)
npm notice total files: 130 / package size: 299.7 kB
rteam-0.1.0.tgz                                    → exit 0

$ npm run acceptance
ℹ tests 146 pass 146 → compile → init/recruit →
  delegate, consult, status → manual compact → automatic compaction →
  RPC compact_self → chat handoff restart → permissions and strict tools
acceptance: PASS                                   → exit 0
```

测试从 Phase 3 的 121 增至 **146**（+25：thinking 校验/配置、扩展应用 6 项、env gate 2 项、status/configured 2 项、CLI thinking/status、`CONFIG` 列、RPC notify 等）。

其他验证证据：

- **真实 pi 1.7.0 端到端**（TG2B 报告 §6）：session 副本 `flash/high` + 员工配置 `v4-pro/low` → gate=1 后 effective 变 `v4-pro/low` 且 session 追加两条记录；随后无扩展无 flags 重开仍为 `v4-pro/low`；gate=0 启动 effective 保持 `flash/high` 且文件 hash 不变；无凭据 `anthropic/claude-sonnet-4-5` 产生 `no credentials … keeping …` 告警且不写 session。
- `git status`：仅 `README.md`、`docs/acceptance.md` 为本阶段改动（另有 `plan/rteam-phase-4-model-thinking.md` 的改动来自规划 AI 的状态更新，非本次执行所改）。

---

## 6. 与计划的偏差（均为微观授权或已批准项）

| # | 偏差 | 说明 / 理由 |
| --- | --- | --- |
| 1 | **扩展在启动时写 session** | TG1 结论 + 用户已批准。这是让已有 session 生效并让 resume/status 一致的唯一途径；同值跳过保证幂等。已在 README/acceptance 中明说“设计行为，不是 bug” |
| 2 | **`status` 表格新增 `THINKING` + `CONFIG` 列**（`MODEL` 之后） | 计划要求展示 thinking；`CONFIG` 显示 configured 与 actual 的差异（不是 pending 断言，pi clamp/chat 内改动也会造成差异）；列顺序变化会破坏解析人类表格的脚本 → 已进 README Known limitations；`--json` 仅新增字段 |
| 3 | **`skippedCustom` 采用 warning，而非 fail-closed** | 计划写“至少 warning，能安全 fail-closed 更好”。fail-closed 会让所有自定义扩展员工无法 chat/delegate，且 rteam 无法判断自定义扩展是否自行实现了应用 → 判定不安全。warning 文案含可操作提示（恢复生成扩展或清除配置） |
| 4 | **RPC `notify` 汇入 `uiWarnings`** | TG1 未覆盖的可见性缺口：headless 调用方原本看不到扩展告警。零架构改动（复用既有 `rpc.uiWarnings → CLI` 链路）。副作用：其他扩展的 notify 也会出现在 `rteam: ui:` 输出 |
| 5 | **`--clear-thinking` 删键 vs `--setting defaultThinkingLevel=null` 保留 null** | 两种“不生效”在文件形态上不同；已在 README 与 TG2A 报告说明 |
| 6 | **CLI 新 flag 的端到端测试放在 `test/cli-thinking.test.ts`（跑 `src/cli.ts`）** | TG2A/B/C 期间要求不编译 `dist`，而 `test/cli.test.ts` 跑 `dist/cli.js`。TG3 已编译 dist，`test/cli.test.ts` 的 dist 路径当前全绿，但新 flag 的断言仍在 src-based 测试里（两者都覆盖真实 CLI） |

无“文档与实现不一致”需要修正代码的情况。

---

## 7. 待办：手工验收（全部 ⏳ pending）

`docs/acceptance.md` §9.2 记录了 9 项需真实终端/真实模型的操作验证，agent **未** 启动交互式 TUI、未发起真实模型 prompt（仅 TG1/TG2B 的只读 `get_state` 探针）：

1. 已有历史员工 `update --model/--thinking` 后重启 chat 使用新值；
2. `status` actual / `show` configured / `status --json` 字段；
3. chat 内 `/model`、`/thinking` 改动不跨重启；
4. `delegate` / `consult` / `compact` 使用同一配置；
5. `status` 只读（session hash 不变、无行为 flags）；
6. `--clear-model` / `--clear-thinking` 后不再强制，新 session 走 pi 默认；
7. 自定义 `rteam-agent.ts` 触发 warning；
8. 不存在模型 / 无凭据 warning 并保持当前模型；
9. `modelThinkingLevels` 在未设 `defaultThinkingLevel` 时仍按 pi 行为工作。

---

## 8. 风险与已知限制

1. **session 增长**：首次使用新配置会追加 1–2 条条目（已批准）。同值跳过避免累积；但“chat 内临时改 model → 退出”会让下次启动再写回员工配置。
2. **`status` actual 滞后**：`update` 后到下次启动前，`status` 仍显示旧 session 值（设计如此）；用 `show` / `status --json.configured*` 看配置值。
3. **`--clear-*` 不重置已有 session**：只删除 override，session 保留已记录值；新 session 才走 pi 默认。
4. **自定义扩展 = 自行负责行为**：仅 warning，配置不会自动应用；stderr/UI 提示可操作。
5. **`status` 列顺序变更**可能影响解析人类输出的脚本；`--json` 兼容。
6. **pi clamp 是静默的**：不支持的 thinking level 会被 pi 调整（如 `xhigh`→`max`），因此 configured 与 actual 可能不同——这正是 `show` 与 `status` 分工的原因。
7. **真实 TUI / 真实模型未验证**：渲染、`/model`、`/thinking` 交互、真实 provider 切换仍为 operator 项。
8. **compact 使用新配置**：摘要模型/thinking 会随配置变化，可能影响摘要质量、成本与缓存（Q2=A 的有意结果）。
9. **`dist/**` 由 `npm run compile` 重建**（tracked artifact）；本次重建与已提交内容逐字节一致（`git status` 无 dist 差异），`check-dist` 亦确认与 `src/` 干净构建一致。

---

## 9. 验收标准自检（计划 §5）

| # | 标准 | 状态 |
| --- | --- | --- |
| 1 | 已有 session 生效 | ✅ 真实 pi 1.7.0 验证（TG2B §6）+ 单测 |
| 2 | thinking 生效、不支持时 clamp 不崩 | ✅ 上述 + clamp 交给 pi |
| 3 | thinking 入口完整（CLI / agent tool / `--clear-thinking` / 校验 / 展示） | ✅ TG2A/TG2C |
| 4 | 范围一致（chat/delegate/consult/compact），status 不启用应用 | ✅ env gate 测试 |
| 5 | `status` 只读 | ✅ gate=0 + 无 flags（测试断言；真实 hash 回归见手工项 5） |
| 6 | 不破坏 Phase 3 | ✅ 既有 Phase 3 测试全绿 |
| 7 | 测试/文档 | ✅ 146 测试 + README/`docs/acceptance.md`；手工项明确 ⏳ |
| 8 | 兼容性（仅 pi 1.7.0 已发布行为，不改 pi 源码） | ✅ |
