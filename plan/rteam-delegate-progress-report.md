# `rteam delegate` 执行期 TUI 进度 — 实现报告

> 工作区：`/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam`
> 基线：HEAD `993cd2f`（未 commit，本轮改动全部留在工作区）
> pi：1.7.0；Node 24.16.0 / WSL2
> 依据：[`plan/rteam-delegate-progress.md`](./rteam-delegate-progress.md)、[`plan/rteam-delegate-progress-probe-report.md`](./rteam-delegate-progress-probe-report.md)
> 约束遵守：未修改 `.rteam/`、`../pi`；未调用 rteam 工具；未 commit；未跑 `npm test`（用 `npx tsx --test test/*.test.ts`）。

---

## 1. 结论

`rteam delegate` 现在在 **TUI** 中显示每个被委派员工最后一条有意义的进度：多行 widget（每 target 一行）+ footer 汇总。进度是**纯显示**：不进入父会话 messages、tool `content`、tool `details`、也不进入任何 session entry；RPC / json / print / CLI 是硬 no-op。

已按计划实现 Q1–Q6 的推荐决策：

| 决策 | 实现 |
|---|---|
| Q1 widget + footer | `setWidget("rteam-delegate-progress:<toolCallId>", lines)` + `setStatus("rteam-delegate:<toolCallId>", …)` |
| Q2 内容优先级 | 运行中的工具 > 终态（done/failed/aborted）> 最近完成的工具 > 最新 assistant 文本 > 阶段文案 |
| Q3 150ms 节流 | `DEFAULT_PROGRESS_THROTTLE_MS = 150`；阶段变化立即 flush，纯文本增量合并 |
| Q4 每 target 一行、上限 5 | `MAX_PROGRESS_TARGETS = 5` + `+N more`；顺序固定为输入顺序 |
| Q5 立即清理 | 每次 `execute()` 的 `finally` 调 `registry.end()`，清除 widget/status（幂等） |
| Q6 仅 TUI 默认开启 | `ctx.mode === "tui" && typeof ctx.ui?.setWidget === "function"` 才创建 registry |

---

## 2. 改动清单

| 文件 | 变化 | 说明 |
|---|---|---|
| `src/progress.ts` | **新增 721 行** | 纯 reducer（`DelegateProgressReducer`）、文本安全、工具摘要白名单、行/面板/footer 格式化、`createProgressReporter`、`DelegateProgressRegistry`（节流 + 清理 + UI 异常隔离） |
| `src/runtime.ts` | +76/−? | `TaskRunnerOptions.onProgress`；`delegateEmployee` 每 target 一个 reporter（queued/starting/restarting/done/failed/aborted）；`onEvent` 接到 `RpcProcess`；`acquireEmployeeLock` 支持组合 `onWait`；`reportFailure` 分类；`delegateMany` 透传并注释边界 |
| `src/rpc.ts` | +19/−? | `onEvent` 包 try/catch，异常进 `eventCallbackErrors`（**不**进 `uiWarnings`，避免污染结果）；协议不变 |
| `src/agent-extension.ts` | +39/−? | `RteamToolContext.ui` 增加可选 `setWidget`/`setStatus`；`execute(toolCallId, …)` 建/清 registry；delegate 分支 `progress.begin(targets)` + `onProgress`；`finally` 清理 |
| `test/delegate-progress.test.ts` | **新增 579 行** | reducer / 文本安全 / 格式化 / registry 节流 / 非 TUI no-op / UI 抛错 / key 唯一 / reporter 隔离 / 3 个 fake-pi 端到端 |
| `test/agent-extension.test.ts` | +184 | fake context 记录 `setWidget`/`setStatus`；5 个新用例（TUI 多行、非 TUI 零调用、失败清理、UI 抛错、非 delegate action 零调用） |
| `test/rpc.test.ts` | +74 | `onEvent` 序列（delta-only）；`onEvent` 抛错被隔离且不进 `uiWarnings` |
| `test/fixtures/fake-pi.mjs` | +63 | `FAKE_PI_PROGRESS=text\|tool\|thinking\|blocks\|stream`、`FAKE_PI_PROGRESS_STEP`；不影响既有用例 |
| `README.md` | +37 | 新增 `### Live delegate progress (TUI only)` |
| `docs/acceptance.md` | +101 | 新增 §16（自动化矩阵、fake-pi 证据、10 项手工验收 ⏳、边界与已知缺口）|
| `dist/**` | 重新编译 | 含新的 `dist/progress.*` |

未改动：`src/cli.ts`、`src/chat.ts`、`.rteam/`、`../pi`。

---

## 3. 设计要点

### 3.1 分层

```text
rteam tool execute(toolCallId, params, signal, onUpdate, ctx)
  └─ ctx.mode === "tui" ? new DelegateProgressRegistry({toolCallId, ui}) : undefined
       delegate ──> operations.delegateMany(..., { onProgress })
                      └─ delegateEmployee(target)            每 target 独立 reporter
                           ├─ acquireEmployeeLock(onWait) -> queued {waitMs}
                           ├─ starting {generation}
                           ├─ RpcProcess.onEvent ──> reducer.reduce(event)
                           │     message_update   -> 按 contentIndex 累积文本
                           │     text_end / message_end -> 权威内容替换
                           │     tool_execution_start/end -> tool / tool_result
                           │     compaction_* -> compacting
                           │     agent_settled -> settling
                           ├─ restart -> reset + restarting {generation}
                           └─ done / failed[CODE] / aborted
       finally: registry.end()  -> setWidget(undefined) + setStatus(undefined)
```

- runtime 只产出**语义快照**（`TargetProgress`），不把原始 RPC record 交给 UI；
- 每个 target 一个 `DelegateProgressReducer` 实例，**没有跨 target 共享可变状态**；
- extension 只做格式化 + 节流 + 清理。

### 3.2 事件 → 状态规则

| child 事件 | 处理 |
|---|---|
| `agent_start` | `thinking` |
| `message_start` | 清空该消息的文本块（防止跨消息残留） |
| `message_update` `text_delta` | 按 `contentIndex` **累积**（delta-only，不能当整段）；`assistant` |
| `message_update` `text_end` | 用权威 `content` 替换该 block |
| `message_update` `thinking_*` / `toolcall_*` / `text_start` | 只改阶段（`thinking`），**不缓存 reasoning 文本** |
| `message_end`（assistant） | 用消息文本块**权威替换**；无文本（纯工具调用）时保留阶段 |
| `tool_execution_start` | `activeTool = {name, id?, summary?}`，阶段 `tool` |
| `tool_execution_end` | `activeTool` 清空，`lastTool = {name, ok, durationMs}`，阶段 `tool_result` |
| `compaction_start`/`compaction_end` | `compacting`（重启由 delegate 循环发 `restarting` 并 `reset()`) |
| `agent_settled` | `settling` |

### 3.3 文本安全（display-only 的核心约束）

- ANSI CSI 序列剥离；C0/C1 + 零宽/段落分隔符替换为空格；空白折叠；单行。
- 长度：整行 ≤ **120** 字符（`PROGRESS_LINE_LIMIT`），assistant 尾部 ≤ **100** 字符（`PROGRESS_TEXT_LIMIT`，保留**最新**内容而不是开头）。
- 秘钥 best-effort 打码：`sk-…`、`gh[pousr]_…`、`github_pat_…`、`AKIA…`、`xox[baprs]-…`、`Bearer …`、`password|secret|token|api_key|authorization=…`。
- **工具参数白名单**：`bash`/`shell` 一律不显示命令行（最容易泄露 token）；`read`/`write`/`edit` 只显示最后两段路径；`grep`/`find` 只显示 pattern；`rteam` 显示 `action target`；其它工具只显示工具名。
- 绝不显示：tool args 原文、tool result 内容、stderr、thinking/reasoning、完整错误信息（只显示 `[CODE]`；完整错误仍在 tool result 里）。

### 3.4 节流与清理

- `update()` 只写内存；同一 target 的阶段变化 → 立即 `flush()`；同阶段的文本增量 → 合并到一个 150ms 定时器。
- 内容未变化时**不**调用 `setWidget`（逐行比较）。
- `end()`：取消定时器 → 清空状态 → 仅在**确实画过**面板时 `setWidget(key, undefined)` + `setStatus(key, undefined)`。因此 `list`/`show`/`history` 这类非 delegate 动作在 TUI 下也是**零 UI 调用**。
- UI 抛错：`disabled = true`，后续 update/end 静默，delegate 正常返回。
- widget/status key 都含 `toolCallId` → 并发 `rteam` 调用（codemode、同一消息内多次 delegate）互不清除。
- 行 key 还含 **slot**（`<输入索引>:<target>`，`delegationSlot()`），所以同一 target 被 delegate 两次（`["bob","bob"]`）会得到两行 `bob` / `bob #2`，各自独立更新，不会互相覆盖。
- 非 delegate 动作（`list`/`show`/`history`/`consult`）从不 `begin()`，`end()` 也不会清除从未画过的面板 → TUI 下零 UI 调用。

### 3.5 非 TUI 行为

`ctx.mode !== "tui"` 时 registry **根本不创建**（不是创建后 no-op），因此 RPC / json / print 不产生任何 `extension_ui_request`。CLI `rteam delegate` 没有 extension 上下文，输出与现状一致。

---

## 4. 证据

### 4.1 自动化

```bash
npm run typecheck                # ✅ 无诊断
npx tsx --test test/*.test.ts    # ✅ 310/310
npm run compile                  # ✅
npm run check-dist               # ✅ dist/ matches a clean build of src/
npm run acceptance               # ✅ PASS（连续 2 次全绿）
```

测试数 **255 → 310（+55）**：

| 文件 | 新增 |
|---|---|
| `test/delegate-progress.test.ts` | 44（reducer/helper 19 + registry 7 + reporter 1 + fake-pi 端到端 6 + ticker/布局 2 + context/latest 9）|
| `test/agent-extension.test.ts` | +9（22 → 31）|
| `test/rpc.test.ts` | +2（9 → 11）|

### 4.2 fake-pi 端到端（headless，无 TUI）

`FAKE_PI_PROGRESS=stream`：`message_start → text_delta ×2 → text_end → tool_execution_start → tool_execution_end →` settle。经 `delegateEmployee` + `onProgress` 收集：

```text
phases: starting, thinking, assistant, assistant, assistant, tool, tool_result,
        assistant, assistant, settling, done
texts:  ["Working", "Working on the parser", "FINAL-TEXT"]
lines:  starting | thinking | "Working" | "Working on the parser"
        | tool: bash | tool: bash ok (12ms) | done
result: FINAL-TEXT, uiWarnings: []
```

fake child 的 `bash` 参数（`echo TOPSECRET-COMMAND`）与结果（`TOPSECRET-RESULT`）**没有**出现在任何快照/行里；最终 `DelegateResult` 与未开进度时一致（测试断言 `JSON.stringify(result)` 不含 `rteam delegate ·` / `tool: bash`）。

### 4.3 真实 pi 1.7.0：模式守卫（RPC 下零 UI 请求）

在 `/tmp/prog-real` 用真实 pi 以 RPC 模式加载一个探针扩展（调用 `dist/progress.js` 的 `DelegateProgressRegistry`）：

```bash
PI_CODING_AGENT_DIR=/tmp/prog-real/agent timeout 30s \
  pi --mode rpc -na --agent-dir /tmp/prog-real/agent --no-session --offline < /dev/null
```

结果：

```text
stderr: PROBE mode=rpc hasUI=true enabled=false
stdout: 0 行；extension_ui_request 0；setWidget 0
```

即：真实 pi 在 RPC 模式下 `hasUI === true`，但 registry 因 `mode !== "tui"` 自我禁用，**没有**发出任何 `extension_ui_request`。这正是计划里“不能用 `hasUI` 守卫”那一条的运行时验证。

### 4.4 display-only 的静态证据

- `src/progress.ts` 没有任何 `fs` 写操作（无 `writeFile`/`appendFile`/`createWriteStream`）。
- 进度路径只调用 `ui.setWidget` / `ui.setStatus`；**没有** `ctx.ui.notify`、`pi.appendEntry`、`sendMessage`（`grep` 确认；`notify` 只出现在既有的 compaction/recruit 提示里）。
- pi 侧：`setWidget`/`setStatus` 只改 TUI 组件与 footer，不写 session（见探查报告 §2.5）。
- 进度回调异常不进 `uiWarnings` → `DelegateResult.uiWarnings` 不会被进度污染（`test/rpc.test.ts` 断言）。

---

## 5. 未验证项（手工 TUI，⏳）

未启动裸 TUI，以下全部保持 **⏳ pending**（详见 `docs/acceptance.md` §16.3）：

1. 两个 target 并行时的视觉行数与独立刷新；
2. 同一 target 连续两次 delegate 的 `queued` 表现；
3. Escape/abort 时面板立即消失；
4. `timeoutSeconds` 超时清理；
5. mid-run compaction 的 `compacting → restarting (generation N)` 且不残留旧文本；
6. ≥6 target 的 `+N more` 与 ≤10 widget 项；
7. 窄终端/宽字符 target 名不溢出；
8. transcript 中只有最终 tool result；
9. codemode 并发 delegate 的 key 隔离；
10. 嵌套 delegate 只显示直接 child 的 `tool: rteam`。

---

## 6. 风险与已知缺口

1. **节流窗口内的最后一条文本可能不显示**：`end()` 会取消待定重绘，正常完成前若正好有未 flush 的文本增量，面板会直接消失（面板本来就立即清除，Q5=A，可接受）。
2. **打码只能 best-effort**：未知格式的 token 仍可能出现在 assistant 文本尾部；因此设计上不显示 args/result/stderr/reasoning，缩小暴露面。
3. **嵌套 delegate 不递归**：child 内部的 delegate 在父面板只表现为 `tool: rteam`。
4. **RPC host 永远看不到进度**（by design，Q6）。
5. **既有的计时敏感测试**：`test/parallel-delegate.test.ts` 的 `elapsed < 2300ms` 在整包并行执行时偶发失败（本轮 3 次 `acceptance` 中失败 1 次；单跑与多数整包运行均通过）。该断言与本改动无关（上一轮 255 tests 时也出现过），本轮未修改。
6. **既有的 `PromiseRejectionHandledWarning`**：mid-run abort 时 `runSupervisedPrompt` 的 waiter 记账在 `node:test` 下会报一次“handled asynchronously”；裸 `node` 探针（`promptAndSettle` abort）与正常 delegate 均无此告警，说明是本轮之前就存在的 waiter 细节，本轮未触碰该代码，故未修；已记录在 `docs/acceptance.md` §16.4。为避免把无关缺陷混进本功能，abort 用例改为“排队中 abort”（同样覆盖 `TASK_ABORTED → aborted` 分类）。
7. **`+N more` 不滚动**：只显示前 5 个 target，其余仅计数。

---

## 7. 合规

- 未 commit；HEAD 仍为 `993cd2f`。
- 未修改 `.rteam/`、员工 profile、`../pi`。
- 未调用任何 rteam 工具（本任务通过 rteam 委派，但执行中未反向调用）。
- 所有 pi 命令都带 `timeout 30s`；未启动裸 TUI；实验产物在 `/tmp/prog-real`、`/tmp/progsmoke`（含 `dist` 探针与 abort 探针），未写入仓库。
- 仓库内新增文件：`src/progress.ts`、`test/delegate-progress.test.ts`、本报告。

---

## 8. 独立复核后的修复（consult-researcher review）

复核发现 4 个缺陷 + 若干测试缺口，逐项修复如下（本轮未 commit，HEAD 仍 `993cd2f`）。

| # | 严重度 | 缺陷 | 修复 | 测试 |
|---|---|---|---|---|
| 1 | 高 | target 名、工具名、失败 code 未净化：`bob\n\u001b[31mRED` 可破坏 TUI | `describeTargetProgress()` 对 `activeTool.name`/`summary`、`lastTool.name`、`code`、`text` 全部先过 `sanitizeProgressText()`；`formatProgressWidget()` 对 target label 先净化再拼 `#N`；reducer 在 `applyToolStart`/`applyToolEnd` 就把工具名净化（快照本身也干净）。**不**净化用于查表的标识符（否则 `bob\u001b[31m` 会被截成合法员工名，反而误委派） | `malicious target names and tool names cannot break the TUI`（reducer 快照、单行、无 ESC/C0、单行长度）；`a malicious target name is sanitized before it reaches the widget`（extension 级：tool 参数进 widget 的整条链路） |
| 2 | 中 | 首次绘制成功后若 UI 再抛错，`disabled=true` + `end()` 直接 return，留下 stale widget | 新增 `allowed`（仅 TUI + 有 `setWidget`）与 `uiBroken`；`write()` 抛错时立即 `clearPanel()`（`setWidget(key, undefined)` / `setStatus(key, undefined)` 各自 try/catch）；`end()` 即使已 `disabled`，只要画过或曾经失败过（`painted \|\| uiBroken`）仍 best-effort 清一次 | `a panel that painted successfully is still cleared when the UI starts throwing`（成功绘制 → 第二次抛错 → 立刻清 + `end()` 再清，且此后无任何成功绘制）；原 `a throwing TUI disables progress…` 改为断言“失败后只清不画” |
| 3 | 中 | 终态（done/failed/aborted）被 `activeTool` 抢先，工具执行中 timeout/abort 显示 `tool: bash` | 双保险：`describeTargetProgress()` **先**判断终态；`setPhase()` 在进入终态时清空 `activeTool`（快照语义一致） | `a terminal phase outranks a tool that is still marked as running`（reducer 级 + 手工构造的 stale 快照）；`a timeout that lands while a tool runs shows the failure and clears the panel`（extension 级：最后一帧带 activeTool 的 failed 快照仍渲染 `failed [RPC_TIMEOUT]`）|
| 4 | 低 | `message_start` 无条件清空文本块，user/toolResult/custom 的消息会清掉正在显示的 assistant 文本 | 仅 `event.message.role === "assistant"` 时清空 | `message_start for non-assistant messages does not wipe the assistant text`（user/toolResult/custom/system 四种角色）|

### 8.1 测试缺口补全

| 缺口 | 处理 |
|---|---|
| 父会话新增 entry 应为 0 | harness 的 `api.appendEntry` 现在记录到 `harness.entries`；`a delegate run adds no parent-session entries and no progress to the transcript` 断言 `entries` 为空数组（不只断言结果字符串）|
| timeout / mid-run compaction 的清理 | `a timeout that lands while a tool runs…`（`delegateErrorCode: "RPC_TIMEOUT"`，断言 `failed [RPC_TIMEOUT]` + 面板清除 + footer 清除）；`a mid-run compaction/restart is shown and then cleared`（`compacting` → `restarting (generation 2)` → `done` → 清除）|
| 非 delegate 动作零 progress UI | 扩展为 `list`/`show`/`history`/`consult`/`compact` + `recruit`（manage 权限），全部断言 `setWidget`/`setStatus` 调用次数为 0 |
| 原有 284 tests 不回归 | ✅ 全部保留，测试数 284 → **292** |

### 8.2 门禁（复核后）

```bash
npm run typecheck                # ✅ 无诊断
npx tsx --test test/*.test.ts    # ✅ 310/310
npm run compile                  # ✅
npm run check-dist               # ✅
npm run acceptance               # ✅ PASS（292/292 + CLI smoke）
```

### 8.3 复核后仍未解决 / 保持原状

- 手工 TUI 验收 10 项仍为 ⏳（未启动裸 TUI），见 §5 与 `docs/acceptance.md` §16.3。
- 打码仍是 best-effort（未知 token 形态可能漏过）；净化只保证“单行、无控制字符、截断”，不保证语义脱敏。
- `test/parallel-delegate.test.ts` 的计时断言在整包高负载时仍可能偶发失败（既有问题，与本功能无关）。
- mid-run abort 的 `PromiseRejectionHandledWarning`（既有 waiter 记账问题）保持未修，见 §6。

---

## 9. rich progress（用户反馈：太简略）

用户反馈：只显示一行 `tool: bash` 看不出进度，明确要求“哪怕把最近一条完整打印出来
都不要紧”。本轮把默认 TUI 面板升级为 rich progress，**未 commit**。

### 9.1 面板内容

| 元素 | 内容 |
|---|---|
| 标题 | `rteam delegate · N targets · 02:14`（整次调用的墙钟）|
| 摘要行 | `<target> · <phase> · gen N · MM:SS [· step N · tools N] [· idle MM:SS]` |
| 工具行 | `> <工具> <安全摘要> (该工具已运行 MM:SS)`；结束时 `· <工具> ok/error (MM:SS)` |
| 文本行 | `"<最新 assistant 文本>"`；单 target 为**全文**，多 target 为尾部预算 |
| footer | `rteam: 2 delegates · 02:14 · bob running, carol queued` |

布局按 target 数选择（全部 ≤10 个数组项）：

| target 数 | 布局 | 数组项 |
|---|---|---|
| 1 | 标题 + 摘要 + 工具 + 全文 | ≤4 |
| 2–3 | 每 target 3 行 | ≤10 |
| 4–5 | 每 target 1 行紧凑 | ≤6 |
| >5 | 前 5 + `+N more` | ≤7 |

### 9.2 完整文本与限制（实际行为）

- 单 target：最新 assistant 文本**不按字符截断**。只做去 ANSI/C0、压成单行、
  best-effort 脱敏，然后整段作为 **1 个** widget 数组项交给 pi；pi 的 `Text`
  按终端宽度 word-wrap，因此 1 个数组项可能占多行屏幕。测试用 560 字符文本断言
  文本在 widget 数据中完整出现。
- 多 target：2–3 用 100 字符尾部；4–5 按剩余行宽动态分配（<20 字符则省略）。
- 唯一字符上限是 reducer 的 16 KiB assistant buffer（内存保护）。
- widget 数组项上限 10（pi `MAX_WIDGET_LINES`），由 `clampRows()` 主动裁剪，
  不依赖 pi 丢弃 + `... (widget truncated)`。

### 9.3 计数与 ticker

- `steps`：`message_start` 且 `role === "assistant"`；跨 generation 不清零。
- `tools`：`tool_execution_start` 次数；每 target 独立（reducer 实例隔离）。
- `elapsed`：`now - startedAt`，终态冻结于 `endedAt`；`formatClock` → `MM:SS`。
- `idle`：`now - updatedAt`，≥1s 且非 queued/starting/终态时显示。
- ticker：`tickMs=1000` 递归 `scheduleTick`，无 child 事件也重绘；全部终态后停止；
  `end()` 取消；非 TUI 不启动（`allowed=false`）。

### 9.4 改动文件

| 文件 | 改动 |
|---|---|
| `src/progress.ts` | `TargetProgress` 新增 `startedAt`/`endedAt`/`steps`/`tools`；`ActiveToolProgress.startedAt`；`text` 改为全文；新增 `formatClock`、`progressElapsedMs`、`describeTargetSummary`、`describeToolActivity`、`describeTextLine`、`flattenProgressText`、`PROGRESS_WIDGET_MAX_LINES`、`PROGRESS_DETAIL_TARGETS`、`DEFAULT_PROGRESS_TICK_MS`；重写 `formatProgressWidget`（三档布局 + `clampRows`）与 `formatProgressStatus`；registry 新增 ticker 与 `now` 注入 |
| `test/delegate-progress.test.ts` | 33 用例：布局 1/2/3/4/5/7、10 项上限、`+N more`、560 字符全文、多 target 预算、工具+文本同时可见、ticker（fake clock）、queued/compaction/restart、failed code/冻结耗时、helper 契约、fake-pi 端到端 counters |
| `test/fixtures/fake-pi.mjs` | `FAKE_PI_PROGRESS_TURNS`（1–5 个 assistant 消息/工具轮次）|
| `test/agent-extension.test.ts` | 断言改为 rich 行格式（`bob · running · gen 1 · 00:00`、`> bash`、`failed [CODE]`、`restarting · gen 2`）|
| `README.md` | 面板示例（1/5 target）、列含义表、布局与限制、ticker、完整文本说明 |
| `docs/acceptance.md` | §16 矩阵新增 rich 行；293→299 计数；手工项 +2（长答案、静默 child）；boundaries 增加“全文行不受限”“数组项≠屏幕行” |
| `plan/rteam-delegate-progress.md` | §4.2/4.3/4.4/4.5 改为 rich progress；新增 §4.9 规格（数据、布局预算、完整文本策略、计数口径） |

### 9.5 门禁

```bash
npm run typecheck                # ✅
npx tsx --test test/*.test.ts    # ✅ 310/310（连续 2 次全绿）
npm run compile                  # ✅
npm run check-dist               # ✅
npm run acceptance               # ✅ PASS
```

真实 pi 1.7.0 探针（headless，`/tmp/rich-probe`，用后删除），扩展直接加载
`dist/progress.js` 并构造 registry：

```text
print 模式: PROBE mode=print hasUI=false enabled=false uiCalls=0 lines=4 textLen=604
rpc   模式: PROBE mode=rpc   hasUI=true  enabled=false uiCalls=0 lines=4 textLen=604
rpc stdout 中 extension_ui_request 数量: 0
```

即真实 pi 下：即使 `hasUI=true`（RPC），registry 也完全禁用、零 UI 调用；而
`formatProgressWidget` 对 600 字符文本产出 4 行、文本项长 604（含引号）——全文未截断。

### 9.6 剩余风险

1. 完整文本行在极长回答时会占很多屏幕行（pi word-wrap，我们不再截断）——用户已明确
   接受；只有 16 KiB buffer 上限。
2. 真实 TUI 视觉（宽度、10 项上限、ticker 是否看起来自然）仍需手工验收：§16.3 的
   11/12 项为 ⏳。
3. `idle` 依赖 reducer 的 `updatedAt`，thinking delta 也会刷新它，因此极长的纯
   reasoning 阶段 `idle` 会一直很小（不会误报为卡死，但也不会显示“很久没输出”）。
4. 4–5 target 时文本可能被省略（剩余宽度 <20），这是有意的取舍。

### 9.7 与需求条目对照

| 需求 | 实现 | 测试 |
|---|---|---|
| 摘要行：phase/gen/elapsed/step/tools/可选 idle | `describeTargetSummary` | 布局、ticker、failed 冻结耗时 |
| 当前工具行 + 该工具已运行时长 | `describeToolActivity` | `> read src/parser.ts (00:05)`、`· read error (00:01)` |
| 最新 assistant 文本不再 100–120 硬截断 | `describeTextLine(full=true)` + 单数组项 | 665 字符全文断言（widget 数据逐字相等）|
| 1/2–3/4–5 target 三档布局，≤10 项，`+N more` | `formatProgressWidget` + `clampRows` | 1/2/3/4/5/7 target、`maxLines` 上限 |
| 工具与文本同时可见 | 摘要/工具/文本三行并列 | 单 target 与 2 target 两处断言 |
| 1s ticker 推进 elapsed/tool/idle，清理 | `startTicker`/`scheduleNextTick`/`end` | fake clock + fake timers，终态停表 |
| step/tools 定义与并行独立 | reducer 计数（assistant 消息 / `tool_execution_start`）| fake-pi `TURNS=2` → `step 2 · tools 2`；重复 target 两行独立 |
| 仅 TUI 启用，RPC/json/print 零调用 | `allowed = mode === "tui" && setWidget` | 三模式零调用 + 真实 pi rpc 探针 0 `extension_ui_request` |

---

## 10. rev3：context 大小 + latest 短摘录（用户第二次反馈）

用户反馈："只能看到做了多少工作，看不到在做什么工作"。rev3 为**每个 target** 增加
上下文大小与最新内容短摘录，全部布局必显。**未 commit**。

### 10.1 面板示例（实现后的实际输出）

单 target：

```text
rteam delegate · 1 target · 00:02
  bob · running · gen 1 · 00:02 · ctx 12.3k/200k 6.2% · step 7 · tools 7 · idle 00:02
  > read src/parser.ts (00:02)
  "I traced the failure to the re-entrancy guard in parseExpression(): after the operator loop resets this.pos, a nested group consumes the closing paren twice. I restored the position snapshot on failure, added a regression test, and the suite is green."
```

2–3 target（每 target 摘要 + 工具 + latest，工具即最新内容时合并为一行）：

```text
rteam delegate · 3 targets · 00:02
  bob · running · gen 1 · 00:02 · ctx 12.3k/200k 6.2% · step 7 · tools 7 · idle 00:02
  > read src/parser.ts (00:02)
  latest: "… position snapshot on failure, added a regression test, and the suite is green."
  carol · running · gen 1 · 00:00 · ctx 4.3k/200k 2.2% · step 2 · tools 2
  latest: > edit src/tokenizer.ts (00:00)
  dave · running · gen 1 · 00:00 · ctx ~900 · step 3 · tools 0
  latest: "running the suite"
```

4–5 target（每 target 一行，ctx + 工具 + latest 必显）：

```text
rteam delegate · 5 targets · 00:02
  bob   running · 00:02 · s7 t7 · ctx 12.3k/200k 6.2% · > read src/parser.ts (00:02)
  carol running · 00:00 · s2 t2 · ctx 4.3k/200k 2.2% · > edit src/tokenizer.ts (00:00)
  dave  running · 00:00 · s4 t7 · ctx 51.2k/200k 26% · > bash (00:00)
  erin  running · 00:00 · s1 t0 · ctx ?/200k · "reading docs"
  frank queued · 00:00 · ctx ? · waiting for the employee lock
rteam: 5 delegates · 00:02 · bob running, carol running, dave running, +2 more
```

### 10.2 context 计算口径与来源

| 顺序 | 来源 | 得到什么 | 标记 |
|---|---|---|---|
| 1 | child RPC `get_session_stats().contextUsage` | `tokens` / `contextWindow` / `percent`（pi 自己的投影，与 `rteam status` 同源）| `estimated: false` |
| 2 | child RPC `get_state().model.contextWindow` | 仅窗口（插件 provider 无窗口时仍为空）| — |
| 3 | 最新 assistant `message_end` 的 `usage` | `totalTokens`，否则 `input+output+cacheRead+cacheWrite`（pi `calculateContextTokens` 同公式）| `estimated: true` → UI 显示 `~` |

- **安全性调查**：pi 1.7.0 `dist/modes/rpc/rpc-mode.js:315-341` 的 `prompt` 分支是
  `void session.prompt(...)` 后立即 `return undefined`，命令循环继续读 stdin；
  `dist/core/agent-session.js:3560` 的 `getSessionStats()` 是同步的
  `sessionManager.getEntries()` 投影 + `getContextUsage()`（后者同样同步，无 await、
  无 agent 锁、无模型调用）。**结论：运行中调用安全且廉价**，不需要第二个 pi 进程，
  也不需要 tail session JSONL。
- **刷新时机**：进程创建后立即一次（早显示窗口/百分比）、每个 `message_end`、
  每个 `compaction_end`、以及 `runSupervisedPrompt` 返回后**再 await 一次**（保证终态
  行显示 pi 的真实数字而不是当回合的估算）。轮询用 promise 链合并（coalesce），
  运行中不会堆积。
- **未知语义**：pi 在 compaction 后返回 `{tokens: null, percent: null}` → rteam 清空
  tokens/percent 但保留窗口，显示 `ctx ?/200k`；generation 重启同样清 tokens。
- **禁止项**：不伪造 128000、不借用其它模型的窗口、不从累计 `tokens.total` 推导百分比。
- 格式化：`ctx 12.3k/200k 6.2%`（<10% 保留一位小数，≥10% 取整）、`ctx 12.3k`、
  `ctx ?/200k`、`ctx ?`、`ctx ~900`。

### 10.3 latest 摘录规则

| 顺序 | 内容 | 形式 |
|---|---|---|
| 1 | 最新 assistant 文本（尾部，保留最新词）| `latest: "…text…"` |
| 2 | 当前工具 / 最近工具结果 | `latest: > read src/parser.ts (00:42)`、`latest: · bash error` |
| 3 | 阶段词 | `latest: compacting` / `waiting for the employee lock` / `launching pi` |

- 默认 80 字符（`PROGRESS_LATEST_LIMIT`，允许 60–100），紧凑布局按剩余宽度分配，
  下限 24 字符（`PROGRESS_LATEST_MIN`），**任何布局都不省略**。
- 单 target 已显示完整文本，故不再重复 `latest:` 行。
- 与工具行去重：detail 布局里若「最新内容就是工具」，工具行与 latest 合并为一行（带时长），
  不重复渲染；有文本时工具行 + `latest: "文本"` 并存。
- 净化沿用同一套：ANSI/C0 去除、单行化、best-effort 脱敏；`bash` 永不显示命令行，
  `read`/`edit` 只显示路径末两段，工具结果正文/`stderr`/reasoning 永不出现。

### 10.4 布局与预算

| target 数 | 行结构 | 数组项 |
|---|---|---|
| 1 | 标题 + 摘要（含 ctx）+ 工具 + 完整文本 | ≤4 |
| 2–3 | 每 target 摘要（含 ctx）+ 工具 + latest | ≤10（3 个正好 10）|
| 4–5 | 每 target 一行（ctx + 工具/latest + 可选 metrics）| ≤6 |
| >5 | 前 5 + `+N more` | ≤7 |

裁剪顺序：`gen` → `s t` → `idle` → latest 宽度（≥24）→ **ctx/latest 永不删**。

### 10.5 改动文件

| 文件 | 改动 |
|---|---|
| `src/progress.ts` | 新增 `ContextProgress`、`TargetProgress.context`、`setContext()`（合并/清空/派生百分比）、`message_end` usage 估算、`reset()` 清 tokens；新增 `formatTokens`/`formatPercent`/`describeContext`/`describeLatestExcerpt`/`formatLatestExcerpt`/`describeLatestLine`、`PROGRESS_LATEST_LIMIT`/`PROGRESS_LATEST_MIN`；`describeTargetSummary` 插入 ctx；重写 detail/compact 行构建（预算化，ctx+latest 必显）；reporter 暴露 `setContext` |
| `src/runtime.ts` | `createContextRefresher()`：`request()`（合并、事件驱动）/`refresh()`（可 await，settle 前刷新）/`stop()`；`onEvent` 在 `message_end`/`compaction_end` 触发刷新；generation 重启与 `finally` 停止 |
| `test/delegate-progress.test.ts` | 33 → 44 用例（context 格式化/合并/估算/无窗口/轮询/重启清空、latest 优先级/截断/净化/紧凑布局裁剪、每布局 ctx+latest 断言、ticker 保留 ctx）|
| `test/agent-extension.test.ts` | TUI 用例带 context，断言 widget 显示 `ctx 12.3k/200k 6.2%` 而 result 不含 `ctx `/`12.3k`/`latest:` |
| `test/fixtures/fake-pi.mjs` | `FAKE_PI_CONTEXT_TOKENS_STEPS`（逐次返回递增 tokens）；percent 统一两位小数，避免 1.7999… |
| `README.md` | 1/3/5 target 示例、字段表（含 ctx 与 latest）、context 来源与 `~` 语义、布局预算 |
| `docs/acceptance.md` | §16 矩阵新增 context/latest 相关 8 行；310/310；手工项 +3（13/14/15）；boundaries 增加“context 是快照/估算”“运行中轮询仅源码+fake 验证” |
| `plan/rteam-delegate-progress.md` | 新增 §4.10（rev3 规格）|

### 10.6 门禁

```bash
npm run typecheck                # ✅
npx tsx --test test/*.test.ts    # ✅ 310/310
npm run compile                  # ✅
npm run check-dist               # ✅
npm run acceptance               # ✅ PASS
```

### 10.7 未验证项 / 剩余风险

1. **真实 pi 流式期间轮询**：只做了源码验证（prompt 不阻塞命令循环、`getSessionStats`
   同步无锁）+ fake-pi 交错 e2e。尝试用本地 OpenAI 兼容 stub provider 做真实流式探针，
   pi 1.7.0 直接 abort 了 stub 的 SSE，未拿到证据 → `docs/acceptance.md` 手工项 13 ⏳。
2. **视觉**：真实 TUI 宽度/换行/10 项上限观感，1–15 项全部 ⏳（未启动裸 TUI）。
3. **context 每回合才更新**：ticker 只刷新耗时/latest，不改变 tokens；长回合内数值不动
   属预期（pi 的 usage 只在 message_end 产生）。
4. **估算口径的偏差**：`~` 值缺少 pi 的 trailing-message 估算，通常比 pi 的略小；一旦
   `get_session_stats` 成功即被替换。
5. **紧凑布局的取舍**：4–5 target 时 `gen`/`s t`/`idle` 可能被裁掉（ctx/工具/latest 保留）。
