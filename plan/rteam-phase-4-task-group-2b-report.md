# Phase 4 · TG2B 报告：rteam-agent 扩展应用员工 model/thinking（唯一权威应用器）

> 结论：**TG2B 完成，可进入 TG2C。**
> 扩展在 `session_start` 读取员工 `settings.json` 的 `defaultProvider/defaultModel/defaultThinkingLevel`，通过 `ctx.modelRegistry` 解析并调用 `pi.setModel()` / `pi.setThinkingLevel()`；同值跳过；模型找不到/无凭据 → warning + 保持当前模型（不退化 custom model、不 crash、不继续套用 thinking）。
> chat/delegate/consult/compact 注入 `RTEAM_APPLY_BEHAVIOR=1`，`status` 注入 `0`；**发给 pi 的启动参数中不存在 `--model` / `--thinking`**（`grep` 验证）。
> 已用真实 pi 1.7.0 端到端验证（含 session 落盘、gate=0 不写、无凭据告警）。

- 对应计划：`plan/rteam-phase-4-model-thinking.md` §1.4.1（TG1 结论）、§4 TG2B
- 依据：`plan/rteam-phase-4-task-group-1-report.md`（flags NO-GO / 扩展 GO / flags+扩展互破坏）、`plan/rteam-phase-4-task-group-2a-report.md`（thinking 配置面）

---

## 1. 改动文件

| 文件 | 内容 |
| --- | --- |
| `src/agent-extension.ts` | `RteamPiApi` 增加可选 `setModel` / `getThinkingLevel` / `setThinkingLevel`；新增 `RteamExtensionModel`、`RteamModelRegistry` 结构类型；新增 `behaviorApplyEnabled()`、`resolveConfiguredModel()`、`applyConfiguredBehavior()`、`applyConfiguredBehaviorFromDisk()`；`createRteamAgentExtension()` 内注册 `pi.on("session_start", …)` |
| `src/rpc.ts` | `RpcProcessOptions.applyBehavior?: boolean`；env 在 `...options.env` **之后**强制 `RTEAM_APPLY_BEHAVIOR: 1/0`；`handleUiRequest()` 把 `notify` 消息汇入 `uiWarnings`（让 RPC 侧告警不再沉默） |
| `src/runtime.ts` | `rpcOptions(..., ensureExtension, applyBehavior = true)` 透传；`getEmployeeStatus` 用 `false`；delegate/consult/compact 走默认 `true`；`skippedCustom` 且员工有显式行为配置时告警并给出可操作提示 |
| `src/chat.ts` | `runTui` env 显式 `RTEAM_APPLY_BEHAVIOR: "1"`（不继承外部值）；`skippedCustom` 告警同样附带“configured model/thinking 不会自动应用”的提示 |
| `test/agent-extension.test.ts` | harness 增加 `setModel`/`getThinkingLevel`/`setThinkingLevel` 桩与行为记录；新增 6 个 `session_start` 用例 |
| `test/runtime.test.ts` | 新增 1 个用例：delegate env=1（父进程 env=0 也不泄漏）、status env=0、args 无 `--model`/`--thinking` |
| `test/chat-presentation-integration.test.ts` | 新增 1 个用例：TUI env=1（父进程 env=0 不泄漏）、args 无 `--model`/`--thinking` |
| `test/rpc.test.ts` | 新增 1 个用例：扩展 `notify` 汇入 `uiWarnings` |
| `test/fixtures/fake-pi.mjs` | `start` 日志新增 `applyBehavior` 字段；新增 `FAKE_PI_PROMPT_MODE=notify` |

未改动：`dist/**`、`.rteam/**`、员工 profile、`plan/rteam-phase-4-model-thinking.md`、Phase 3 overlay 生成逻辑、`--agent-dir`/`--session`/`--tools`/既有 `RTEAM_*` 语义、`status` 的展示字段（TG2C）。

---

## 2. 扩展应用语义

### 2.1 时机与幂等

- 挂在 `pi.on("session_start")`，覆盖 `startup` / `resume` / `new` / `fork`（pi 每次会话替换都会重发）。
- RPC 模式中 `bindExtensions()` 会 `await` `session_start`，**先于**命令循环，因此首个 `get_state` 已能看到应用后的值（TG1 已验证，无竞态，无需 sleep）。
- **同值跳过**：目标 `provider/id` 与 `ctx.model` 相同则不调用 `setModel`；`pi.getThinkingLevel()` 已等于目标则不调用 `setThinkingLevel`。避免每次启动重复写 session。

### 2.2 解析与失败处理（全部不抛异常）

| 情况 | 行为 |
| --- | --- |
| 无 `defaultModel` 也无 `defaultThinkingLevel` | 完全 no-op（不读 registry、不写 session） |
| `provider + model` | `ctx.modelRegistry.find(provider, id)`；缺失时回退到 `getAvailable()/getAll()` 精确匹配（兼容自定义 registry 实现） |
| 只有 `modelId`（裸 id） | 先按**当前 provider** 找同 id，再在目录里找唯一匹配；多 provider 命中 → 报歧义并保持当前 |
| 模型不在目录 | `notify("<configured model> was not found in the model catalogue; keeping <current>.")` + **保持当前模型**，不构造 custom model（与 flags 行为相反） |
| `setModel()` 返回 `false`（无凭据） | `notify("no credentials for <target>; keeping <current>.")` + 保持当前 |
| `setModel()` 抛错 | warning + 保持当前 |
| 模型应用失败 | **不再应用 thinking**（避免用错误模型的 clamp 结果）；仅配置了 thinking（无 model）时照常应用 |
| `setThinkingLevel` | 交给 pi clamp（rteam 不硬编码 clamp）；同值不写 |
| `settings.json` 不存在 | 静默跳过 |
| `settings.json` 损坏（非 JSON / 非对象） | warning + 保持当前，**不 crash 会话** |
| `pi.setModel` 等 API 不存在（旧 pi / 自定义 wrapper） | warning + 保持当前 |

### 2.3 关键代码位置

- `src/agent-extension.ts:400-580` — 行为应用器（纯函数化，可单测）
- `src/agent-extension.ts:948-965` — `session_start` 接线（`ctx.modelRegistry` / `ctx.model` → 应用器，`ctx.ui.notify` 优先，无 UI 时 `stderr`）

---

## 3. env gate 矩阵

| 路径 | `RTEAM_APPLY_BEHAVIOR` | 注入位置 | 结果 |
| --- | --- | --- | --- |
| `chat`（TUI） | **`1`**（强制覆盖） | `src/chat.ts` `runTui` env | 应用；restart/handoff 每次重启同样注入 |
| `delegate` | `1` | `RpcProcess` 默认（`applyBehavior !== false`） | 应用 |
| `consult` | `1` | 同上（临时副本） | 只改副本 |
| `compact` | `1` | 同上（新 generation） | 应用 |
| `status` | **`0`** | `getEmployeeStatus` → `rpcOptions(..., false, false)` | **不应用、不写 session** |
| 手跑 `pi`（无 env） | 未设置 = 应用 | — | Q1=A：员工目录里手启动也按配置走 |

为什么“在 `...options.env` 之后”赋值：防止调用方或父 shell 的陈旧值泄漏。测试用“父进程 `RTEAM_APPLY_BEHAVIOR=0`，chat/delegate 仍为 1”专门覆盖这一点。

`--model` / `--thinking`：`grep -rn '"--model"\|"--thinking"' src/` → **无命中**（flags 路径彻底不存在，符合 TG1“不得混用”）。

---

## 4. `skippedCustom` 策略

员工用自己的 `extensions/rteam-agent.ts` 覆盖生成文件时，`ensureRteamAgentExtension()` 返回 `skippedCustom`，生成扩展不会写回 → **行为应用缺失**。

采用 **warning（不 fail-closed）**：

- `runtime.ts` / `chat.ts` 的既有 warning 升级为可操作提示：当员工**有显式** `defaultModel`/`defaultThinkingLevel` 时追加
  `; configured model/thinking (<model> / <thinking>) will not be applied automatically. Restore the generated extension or clear the override`
- 未配置行为时保持原文案（避免噪音）。

为什么不 fail-closed：
1. `skippedCustom` 是既有特性（允许员工自定义扩展），fail-closed 会让所有自定义扩展员工无法 chat/delegate；
2. rteam 无法区分“自定义扩展自己实现了行为应用”与“完全没实现”；
3. 计划要求“至少 warning，能安全 fail-closed 更好”，而此处的 fail-closed 会破坏既有可用路径 → **判定为不安全**。

残留风险：warning 只在 stderr（chat：直接可见；RPC：见 §5 的可见性说明）。TG3 文档需写明“自定义扩展 = 自行负责 model/thinking”。

---

## 5. 告警可见性（本次补充修复）

TG1 未覆盖的点：扩展 `ctx.ui.notify("…","warning")` 在 RPC 模式下走的是 `extension_ui_request`/`notify` 事件，`RpcProcess` 原本只把它收进 `uiRequestsSeen`，而 CLI 只打印 `uiWarnings` → **delegate/consult/status 调用方看不到告警**。

修复（`src/rpc.ts::handleUiRequest`）：`method === "notify"` 时把 message 也 push 进 `uiWarningsSeen`。既有链路 `rpc.uiWarnings → result.uiWarnings → CLI 打印 "rteam: ui: …"` 已存在（`runtime.ts:688/823`、`cli.ts:601/661/812`），因此零架构改动即可让 headless 调用方看到告警。TUI 侧本来就渲染 `notify`。

---

## 6. 真实 pi 1.7.0 端到端验证（`/tmp/tg2b-smoke`，已删除）

用 TG1 的 session 副本（leaf `deepseek/deepseek-flash` / `high`）+ 员工 settings（`deepseek/deepseek-v4-pro` / `low`），加载 **rteam 真实源码模块**（`src/agent-extension.ts`）作为 pi 扩展：

| 场景 | effective (model / thinking) | session 是否写入 |
| --- | --- | --- |
| `RTEAM_APPLY_BEHAVIOR=0`（status 形态），扩展加载 | `deepseek-flash` / `high`（session 原值） | **否**（sha 不变） |
| `RTEAM_APPLY_BEHAVIOR=1`（chat/task 形态） | **`deepseek-v4-pro` / `low`** | **是**：`model_change(v4-pro)` + `thinking_level_change(low)` |
| 之后重开：无扩展、无 flags | **`deepseek-v4-pro` / `low`** | 否 → **resume 一致（Q1=A 达成）** |
| settings 改成无凭据 `anthropic/claude-sonnet-4-5` + `max` | 保持 `deepseek-flash` / `high` | **否** |

最后一条的 RPC 输出实际为：

```json
{"type":"extension_ui_request","id":"…","method":"notify",
 "message":"rteam: no credentials for anthropic/claude-sonnet-4-5; keeping deepseek/deepseek-flash.",
 "notifyType":"warning"}
```

→ 目录里存在该模型、`find()` 命中、`setModel()` 返回 `false`，rteam 保持当前模型、不套用 thinking、不写 session、不崩。（`notify` 已按 §5 汇入 `uiWarnings`。）

---

## 7. 测试

```bash
npm run typecheck                                     # ✅
npx tsx --test test/agent-extension.test.ts test/runtime.test.ts \
               test/chat-presentation-integration.test.ts test/rpc.test.ts   # ✅
npx tsx --test test/*.test.ts                         # ✅ 143/143 pass (≈45s)
```

- 基线 134 → 现 **143**（新增 6 扩展行为 + 1 runtime env gate + 1 chat env gate + 1 rpc notify）。
- 未运行 `npm test` / `npm run compile`（pretest 会重写已跟踪的 `dist/`）。
- `git status`：仅 4 个 `src/` + 5 个 `test/` 文件变更；`dist/`、`.rteam/`、`plan/` 无变更。

新增用例覆盖：
1. `session_start` 应用 model + thinking（`p/small → p/big`, thinking→`high`），无告警；
2. 同值跳过（不调用 setModel/setThinkingLevel）；
3. `RTEAM_APPLY_BEHAVIOR=0` 完全跳过；
4. 模型不在目录 → 1 条 warning + 不应用 thinking；
5. `setModel` 返回 `false` → warning + 不应用 thinking；
6. 仅 thinking 配置可独立生效；`settings.json` 损坏 → warning、不崩；
7. delegate env=1 / status env=0（父进程 env=0 不泄漏）、args 无 `--model`/`--thinking`；
8. chat（TUI）env=1（父进程 env=0 不泄漏）、args 无行为 flags；
9. RPC `notify` → `uiWarnings`。

---

## 8. 未做 / 风险

| 项 | 说明 |
| --- | --- |
| `status` 的 `THINKING` 列 / `configured*` 字段 | **TG2C**，本次未动；`status` 仍是 actual-only 语义（只是新增了 env gate=0，保证不写） |
| 编译 `dist/**` / `check-dist` / `acceptance` | TG3；因此 `rteam` bin（`dist/cli.js`）目前**还没有**这套改动 |
| `--clear-model` / `--clear-thinking` 后的“立即重置已有 session” | 非目标（计划 §6）：扩展不再应用，session 保留旧记录 |
| 自定义 `rteam-agent.ts` 员工 | 仅 warning，行为应用可能缺失（§4 有理由与提示） |
| `notify` 汇入 `uiWarnings` 的副作用 | 其他扩展的 `notify` 也会出现在 `rteam: ui:` 输出里；这是有意为之（headless 可见性），若噪音过多可在 TG3 加 `notifyType === "error"` 过滤 |
| `session_start` 写入 1–2 条记录 | 已由用户批准（计划 §7 批准点）；同值幂等，配置不变不会累积 |
| 真实 TUI 交互验证 | 未跑裸 TUI（安全约束）；逻辑与 RPC 共用同一 `session_start` 路径，`chat` 的 env 注入已被 fake-pi 断言 |
| `pi build` 缺少 `setModel` API | warning + 保持当前（`RteamPiApi` 成员为可选，兼容自定义 wrapper） |

---

## 9. 进入 TG2C 的检查点

- [x] 扩展为唯一应用器；`src/` 的 pi 启动参数中不存在 `--model`/`--thinking`
- [x] env gate 三态明确（chat/task=1、status=0、手跑=应用）
- [x] 失败安全：找不到 / 无凭据 / 损坏 settings / 缺 API 都不 crash、都不污染 session
- [x] session 落盘 + resume 一致（真实 pi 1.7.0 验证）
- [x] 告警在 TUI 与 headless 两条路径都可见
- [x] typecheck + 143/143 测试绿；`dist/`、`.rteam/`、计划文件未改
- [ ] TG2C：`status` 展示 actual `thinking` + `configuredModel`/`configuredThinking`（读 `readConfiguredBehavior`），保持 `status` 只读（gate 已就绪）
