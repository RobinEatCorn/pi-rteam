# rteam delegate 实时进度计划

> 状态：计划阶段（未实施）
> 工作区：`/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam`
> 基线：HEAD `993cd2f`，pi `1.7.0`
> 依据：TG1 可行性探查报告 [`plan/rteam-delegate-progress-probe-report.md`](./rteam-delegate-progress-probe-report.md)
> 约束：本计划只做设计与拆分；不修改 `src/`、`dist/`、`.rteam/`、`../pi`，不 commit，不调用 rteam 工具。

---

## 1. 状态与基线

### 1.1 当前状态

- `rteam delegate` 是阻塞工具：父会话发出调用后，TUI 只显示静止的 tool 面板，直到所有 target settle。
- 多 target 并行 delegate 已在 runtime 支持（`delegateMany` 无并发上限，失败不取消其他 target），但当前没有 per-target 进度展示。
- `RpcProcess` 已经支持 child 事件回调和事件历史，但 delegate 没有接线：
  - `RpcProcessOptions.onEvent` 存在（`src/rpc.ts`）；
  - `TaskRunnerOptions` 没有进度 callback；
  - `rpcOptions()` 没有透传 `onEvent`；
  - `delegateEmployee()` 创建 `RpcProcess` 时没有消费事件。
- `rteam` tool 的 `execute()` 已收到 `toolCallId` 和 `onUpdate`，但当前忽略二者；`RteamToolContext.ui` 只声明了 `notify`，还没有进度 UI 类型。
- TUI 已有 `setWidget`/`setStatus` 能力；RPC/json/print/CLI 没有 TUI。

### 1.2 TG1 探查结论

TG1 已完成，详见 [`plan/rteam-delegate-progress-probe-report.md`](./rteam-delegate-progress-probe-report.md)。核心结论：

- 推荐使用 child RPC 事件，不采用 tail session JSONL；
- UI 采用多行 widget + footer 汇总；
- 必须按 `ctx.mode === "tui"` 守卫，不能只用 `ctx.hasUI`；
- 进度必须是纯 display-only，不进入父会话上下文或最终 tool result；
- 事件回调异常和高频刷新是最大实现风险。

### 1.3 测试基线

- 当前测试基线：**255 tests**（以现有 `npm test` 为准）。
- 本计划要求：新增测试全部通过，且现有 255 tests 不回归。
- 实施后至少运行：`npm run typecheck`、`npm test`；TG4 增加 TUI 手工验收项。

---

## 2. 目标与非目标

### 2.1 目标

1. **TUI 执行期可见**：`rteam delegate` 在父会话 TUI 中显示每个被委派员工的“最后一条有意义的进度”。
2. **多 target 可区分**：并行 delegate 时每个 target 至少有一行可识别的内容；同一 target 重复出现时可区分排队/运行状态。
3. **display-only**：
   - 不写入父会话 messages；
   - 不写入最终 tool result 的 `content`；
   - 不写入 tool result 的 `details`；
   - 不进入父会话上下文；
   - 不调用 `pi.sendMessage`，不使用会被模型看到的通道。
4. **最终语义不变**：最终 `DelegateResult`、成功/失败文本、usage、generation、compact 信息、错误码与现状完全一致。
5. **正确清理**：正常完成、单 target 失败、abort、timeout、compaction/restart、session shutdown 都不留下 stale widget/status。
6. **非 TUI 安全 no-op**：RPC/json/print/CLI 不产生进度 UI，不产生 `extension_ui_request`。

### 2.2 非目标

- 不改变 delegate 的最终结果、错误语义、超时语义或锁语义。
- 不新增任何父会话消息、custom entry、custom message 或 tool result 字段。
- 不做远程/网络进度通道（不引入 WebSocket/HTTP/事件总线）。
- 不要求被委派员工新增内部日志格式，也不要求修改员工扩展。
- 不把进度持久化到 session，不提供历史回放。
- 不采用 tail `sessions/gen-*.jsonl` 作为进度来源。
- 不实现 RPC host 的进度 UI；RPC 下只要求安全 no-op。
- 不递归展示 nested delegate 的内部进度（父只看到直接 child；嵌套边界在 §5/Q6 和 §8 说明）。

---

## 3. 事实依据

### 3.1 pi 1.7 TUI API

| 能力 | 事实 | 计划含义 |
|---|---|---|
| `ctx.ui.setWidget(key, string[], opts)` | 支持多行字符串数组、按 key 幂等替换、`undefined` 清除；TUI 只取前 10 个数组项，超出追加 truncated 提示 | 用作 per-target 主面板 |
| `ctx.ui.setStatus(key, text)` | footer 单行；换行/制表符会被压成空格；按 key 排序拼接 | 用作总状态，不承载明细 |
| `ctx.ui.notify` | 追加到聊天区域（不是 footer）；不幂等 | 不用于进度，避免 transcript 污染 |
| `ctx.ui.setWorkingMessage` | 只有一条全局 working message；RPC 下 no-op | 不用于 per-target 进度 |
| `Text` 渲染 | 会按终端宽度 word-wrap | 10 个数组项不等于 10 行；必须主动截断单行内容 |
| RPC 模式 `hasUI` | TUI 和 RPC 都为 `true` | 不能用 `hasUI` 判断；必须 `ctx.mode === "tui"` |
| RPC 下 `setWidget/setStatus` | 会发出 `extension_ui_request`，不是 no-op | 非 TUI 必须完全不调用 |
| JSON/print | 无 TUI UI context | 安全 no-op |

### 3.2 child 事件来源

- `RpcProcess` 已有 `onEvent` 回调和 `events` 历史；每个 JSONL event 都会进入 `onEvent` 和 `eventListeners`。
- 但 `TaskRunnerOptions`、`rpcOptions()`、`delegateEmployee()` 当前没有把 `onEvent` 接到 extension；这是本功能首先要补的链路。
- `message_update` 在 RPC 线上是 **delta-only**：
  - 需要按 `contentIndex` 累积；
  - `text_end`/`thinking_end` 用权威内容替换；
  - `message_end` 的 assistant message 是最终权威，必须替换累计文本。
- `tool_execution_start` 提供 `toolCallId`、`toolName`、`args`；`tool_execution_end` 提供 result/isError/duration。
- `compaction_start`/`compaction_end` 可感知 mid-run 或 post-run compaction；delegate supervisor 可能重建 RPC 进程并创建新 generation。
- `agent_settled` 表示 child 不再自动继续，但 delegate 仍可能在随后消费 compact_self / 提交 generation。

### 3.3 不采用 tail JSONL

- session 主要在 `message_end` 时落盘；`message_update` 不写 session。
- 因此 tail 看不到流式文本和“工具正在执行”，长 bash 期间会长时间没有更新。
- 排队中的员工没有启动文件；无法显示 queued。
- compaction/handoff 会更换 generation 文件，tail 需要跟随 `currentGenerationPath`，容易读到旧 generation。
- 多 target 需要 N 个 watcher，且存在半行 JSON、大文件、轮转和敏感内容问题。
- 结论：不采用 tail；RPC 事件是唯一推荐来源。

### 3.4 display-only 边界

- `setWidget` 只操作 TUI 组件 map，`setStatus` 只操作 footer 数据；两者都不调用 session 持久化。
- `onUpdate` 的 partial result 只更新 tool UI，不持久化；但本方案不依赖它，避免和最终 tool result 混淆。
- `pi.appendEntry` 虽然不进 LLM context，但会持久化到父 session，不符合“只显示”的边界；不使用。
- 最终 `content`/`details` 必须保持现有结构；进度不能附加到 `details`。

---

## 4. 推荐设计（默认值）

### 4.1 总体结构

- **runtime 层**：把 child RPC 事件翻译成带 `target` 的语义进度，并向 extension 提供进度回调；不把原始 RPC record 暴露给 UI。
- **extension 层**：按 `toolCallId` 维护进度注册表，负责聚合、节流、格式化和清理；只在 TUI 调用 `setWidget`/`setStatus`。
- **CLI/headless**：不传进度 callback，天然 no-op。
- **delegated employee**：运行在 RPC 模式，即使代码路径被调用，也因 `ctx.mode` 守卫不产生 UI。

### 4.2 UI 形态（rev2：rich progress，按用户反馈修订）

> 用户反馈第 1 版“太简略，看不出进度怎么样”，并明确“哪怕把最近一条完整打印出来都
> 不要紧”。因此面板从“每 target 一行”升级为 **rich progress**：阶段/耗时/步数/
> 工具数 + 当前工具 + 最新 assistant 文本，且单 target 时最新文本按**全文**显示。
> 详细规格见 §4.9。

主面板（`setWidget`），单 target 完整块：

```text
rteam delegate · 1 target · 02:14
  bob · running · gen 1 · 02:14 · step 7 · tools 6
  > read src/parser.ts (00:42)
  "I traced the failure to the re-entrancy guard in parseExpression(): … the only files touched are src/parser.ts, src/tokenizer.ts and test/parser.test.ts."
```

2–3 个 target：每个 target 三行（摘要 / 工具 / 文本尾部）：

```text
rteam delegate · 2 targets · 02:14
  bob · running · gen 1 · 02:14 · step 7 · tools 6
  > read src/parser.ts (00:42)
  "…touched are src/parser.ts, src/tokenizer.ts and test/parser.test.ts."
  carol · running · gen 1 · 00:11 · step 2 · tools 1 · idle 00:03
  > edit src/tokenizer.ts (00:08)
```

4–5 个 target：每 target 一行紧凑摘要（文本预算按剩余宽度动态分配）：

```text
rteam delegate · 5 targets · 02:14
  bob    running · gen 1 · 02:14 · step 7 · tools 6 · idle 00:02 · > read src/parser.ts (00:42) · "…parser.test.ts."
  carol  running · gen 1 · 00:11 · step 2 · tools 1 · > edit src/tokenizer.ts (00:08)
  dave   running · gen 1 · 00:04 · step 1 · tools 0
  erin   queued · gen 1 · 00:00
  frank  queued · gen 1 · 00:00
```

footer（`setStatus`）：

```text
rteam: 2 delegates · 02:14 · bob running, carol queued
```

约束：

- widget key：`rteam-delegate-progress:<toolCallId>`；
- **数组项上限 10**（pi `MAX_WIDGET_LINES`），超出由 `clampRows()` 主动裁剪，绝不交给 pi 丢弃；
- 最多展示 5 个 target；超过时前 5 + `+N more`；
- 摘要/工具行 ≤120 字符；**文本行不按字符截断**（单 target）；
- 单行纯文本，去控制字符/ANSI/换行/制表符；
- 不使用 Markdown，不做颜色依赖（只用 `·`、`>`、`·`、`"` 等 ASCII/通用符号）。

### 4.3 内容优先级（rev2）

每行按下列优先级渲染，且**当前工具与最新文本同时可见**（不再互相覆盖）：

1. **摘要行**（必有一行）：`阶段 · gen N · 已耗时 [· step N · tools N] [· idle MM:SS]`；
   - 终态优先于工具（timeout/abort 落在工具执行中时显示 `failed [CODE]`）；
   - `step` = assistant 消息数（`message_start.role === "assistant"`）；
   - `tools` = `tool_execution_start` 次数；
   - `step`/`tools` 只在 >0 时显示；
   - `idle` = 距最近事件的时间，≥1s 且非 queued/starting/终态时显示。
2. **工具行**（有工具时）：`> 工具名 + 安全摘要 (该工具已运行时长)`；已结束则 `· 工具名 ok/error (耗时)`；
3. **文本行**（有文本时）：`"最新 assistant 文本"`；单 target 为全文，多 target 为尾部预算；
4. 队列中的 target 只有摘要行（`queued · gen N · 等待时长`）。

工具参数安全摘要规则：

- 只对白名单工具提取安全字段，例如 `read`/`write`/`edit` 的路径（相对化、截断）；
- `bash` 默认只显示 `bash`，不显示完整命令（可能含密钥/环境变量）；
- `rteam` 可显示 action/target；
- 其他工具只显示工具名；
- 绝不显示完整 args JSON、tool result 内容、stderr、完整 assistant 文本。

### 4.4 文本与安全

- 单行化：把 `\r\n\t` 和 C0/C1 控制字符替换/删除；
- 截断：按 Unicode 字符而非字节截断，建议 100–120 字符；
- 常见密钥模式做 best-effort redaction（如 `sk-`、`ghp_`、`AKIA`、`password=` 等），但文档必须说明不能保证覆盖所有密钥；
- **assistant 文本**：单 target 时显示**完整最新文本**（不做字符截断，见 §4.9.3）；
  多 target 时每 target 显示尾部预算（默认 100 字符或按剩余宽度动态分配）；
  thinking/reasoning 任何情况下都不显示；
- 错误只显示安全 code/短摘要，完整错误仍在最终 tool result；
- 不把带主题 ANSI 的字符串缓存在状态里，避免主题切换后残留。

### 4.5 更新频率与节流

- 事件到达时只更新内存状态，不同步调用 UI；
- 默认 **150ms** 节流合并渲染；
- 阶段变化（tool start/end、done/failed/aborted、compaction、queued→started）立即 flush；
- **ticker：每 1s 强制重绘一次**（即使 child 没有任何事件），用于推进 elapsed、
  当前工具时长、idle；所有 target 进入终态后 ticker 自动停止；
- ticker 与节流定时器都在 `end()` 中取消（`finally` 保证）；
- 内容未变化时跳过 `setWidget`；
- 单 target 的 assistant buffer 上限 2–4 KiB，完成后释放；
- 定时器必须清理，避免 session shutdown 后仍触发。

### 4.6 生命周期与清理

每个 `rteam` tool 调用：

1. `execute(toolCallId, ...)` 创建进度注册表条目；
2. delegate 开始前为所有 target 初始化 `starting` 行；
3. runtime 通过 `onProgress` 更新 queued/assistant/tool/compaction/done/failed；
4. `finally` 调用 `registry.end(toolCallId)`：
   - 清除该调用的 widget/status；
   - 若还有其他并行调用，保留它们的行，只重新渲染剩余内容；
5. abort/error/timeout 与正常完成走同一清理路径；
6. `session_shutdown` 清空注册表和定时器；TUI rebind 导致 widget 被清空时，下一次进度会重建。

### 4.7 并行、重复 target、嵌套

- 并行 target：每个 target 一行；行顺序保持输入顺序，不按完成时间重排。
- 同一 target 重复 delegate：两行都保留；第二行显示 `排队中`/`queued`，可用输入索引后缀区分。
- nested delegate：父 TUI 只显示直接 child 的进度；child 内部的 delegate 只表现为 `tool: rteam`，不递归透传。
- codemode 并行：每个 `rteam` tool 调用有独立 `toolCallId`；widget key 必须包含 `toolCallId`，避免一个调用结束时清掉另一个调用的面板。
- 超过 5 个 target：前 5 + `+N more`；不要把 10 个 target 全部塞满并导致换行溢出。

### 4.8 非 TUI 行为

- `ctx.mode !== "tui"`：注册表直接 no-op；不调用 `setWidget`/`setStatus`。
- RPC/json/print：零 `extension_ui_request`。
- CLI `rteam delegate`：没有 extension 上下文，天然无进度 UI；输出与现状一致。
- 即使 TUI 下 `ctx.ui.setWidget` 缺失/抛错，也只静默禁用进度，不影响 delegate 结果。

### 4.9 rich progress 规格（rev2，实现口径）

#### 4.9.1 数据（`TargetProgress`）

| 字段 | 含义 | 来源 |
|---|---|---|
| `phase` | 当前阶段 | 事件归约 |
| `generation` | 员工当前 generation | `starting`/`restarting`/`done` 附带 |
| `startedAt` / `endedAt` | 开始/终态时刻 | reducer 本地时钟 |
| `steps` | assistant 消息数 | `message_start(role=assistant)` 计数 |
| `tools` | 工具调用数 | `tool_execution_start` 计数 |
| `activeTool.startedAt` | 当前工具开始时刻 | `tool_execution_start` |
| `updatedAt` | 最近一次可见变化时刻 | 每次 `touch()` |
| `text` | **完整**最新 assistant 文本（单行、已净化） | `message_update`/`message_end` |

计数器在 `reset()`（新 generation）时**不清零**：它们描述整次委派的工作量。

#### 4.9.2 布局与预算

| target 数 | 布局 | 数组项 |
|---|---|---|
| 1 | 标题 + 摘要 + 工具 + 全文文本 | ≤4 |
| 2–3 | 标题 + 每 target 3 行 | ≤10（3 个 target 正好 10） |
| 4–5 | 标题 + 每 target 1 行紧凑 | ≤6 |
| >5 | 前 5 + `+N more` | ≤7 |

`clampRows()` 在超过 10 项时优先裁剪尾部可选行，保留标题与 `+N more`。

#### 4.9.3 完整文本策略

- **单 target：不按字符数截断**。最新 assistant 文本只做三件事：去 ANSI/C0、
  压成单行、best-effort 脱敏；然后整段作为**一个** widget 数组项交给 pi。
  pi 的 `Text` 组件会按终端宽度自动 word-wrap，所以“1 个数组项”可能占多行屏幕。
- **多 target：预算化**。2–3 target 用 `PROGRESS_TEXT_LIMIT`(100) 尾部；4–5 target
  按剩余行宽动态分配（<20 字符时省略文本，保留摘要与工具）。
- 唯一的字符上限是 reducer 的 **16 KiB assistant buffer**（内存保护）；超过该值
  只保留尾部。文档明确说明这一点，不把 100–120 字符规则用于单 target 文本行。

#### 4.9.4 计数与时间口径

- `elapsed` = `now - startedAt`（终态冻结在 `endedAt`）；`formatClock` 输出 `MM:SS`
  （≥1h 为 `H:MM:SS`）。
- `step` = assistant 消息数；一条只有 tool call 的 assistant 消息也算 1 step。
- `tools` = `tool_execution_start` 次数（并行 target 各自独立计数，互不影响）。
- `idle` = `now - updatedAt`，≥1s 且非 queued/starting/终态时显示。
- 并行安全：reducer 每 target 一个实例，计数器无共享状态。

### 4.10 rev3：每 target 的 context 大小与 latest 短摘录

用户第二次反馈：rich progress "只能看到做了多少工作，看不到在做什么工作"。rev3 在
§4.9 之上增加两项**每 target 必显**的信息。

#### 4.10.1 context（被委派员工的上下文大小）

| 项 | 口径 |
|---|---|
| 主来源 | child RPC `get_session_stats().contextUsage`（`tokens` / `contextWindow` / `percent`），即 pi 自己的投影，与 `rteam status` 的 `CONTEXT` 同源 |
| 回退 1 | `get_state().model.contextWindow`（只取窗口；插件 provider 缺窗口时仍为空）|
| 回退 2 | 最新 assistant `message_end` 的 usage：`totalTokens || input+output+cacheRead+cacheWrite`（与 pi `calculateContextTokens` 同公式），标记 `estimated: true`，UI 显示 `~` |
| 禁止 | 伪造 128000 默认窗口、借用其他模型的窗口、从 `tokens.total`（累计用量）推导百分比 |
| 刷新时机 | 运行开始时一次、每个 assistant 回合结束（`message_end`）、`compaction_end`、settle 之前一次；并发轮询合并（coalesce），不排队 |
| 未知语义 | `tokens: null`（compaction 后 pi 的语义）= 未知 → 显示 `ctx ?/200k`，不显示旧值；generation 重启清 tokens、保留窗口 |
| 安全性 | pi 1.7.0：RPC `prompt` 不阻塞命令循环（`void session.prompt(...); return undefined`），`getSessionStats()` 是同步投影（无 agent 锁、无模型调用）→ 运行中调用安全且廉价 |

格式化：`ctx 12.3k/200k 6.2%` / `ctx 12.3k` / `ctx ?/200k` / `ctx ?` / `ctx ~900`。

#### 4.10.2 latest 短摘录（每 target 必显）

- 优先级：最新 assistant 文本（尾部，默认 80 字符，`…` 标记截断）→ 当前工具动作 /
  最近工具结果（`> read src/parser.ts`、`· bash error`；永不显示命令行、args、stderr、
  结果正文）→ 阶段词（`compacting`、`waiting for the employee lock`、`launching pi`）。
- 长度：默认 `PROGRESS_LATEST_LIMIT = 80`，允许 60–100；紧凑布局按剩余宽度分配，
  下限 `PROGRESS_LATEST_MIN = 24`，**永不省略**。
- 显示：detail 布局单独一行 `latest: …`；紧凑布局内联在行尾。
- 净化：与文本行同一套 ANSI/C0 去除、单行化、best-effort 脱敏。
- 单 target：已显示**完整**文本，故不再重复一行 `latest:`。

#### 4.10.3 布局预算（rev3）

| target 数 | 行结构 | 数组项 |
|---|---|---|
| 1 | 标题 + 摘要（含 ctx）+ 工具 + 完整文本 | ≤4 |
| 2–3 | 每 target：摘要（含 ctx）+ 工具（有则）+ `latest:`（工具即最新内容时与工具行合并）| ≤10（3 个 target 正好 10）|
| 4–5 | 每 target 一行：`name phase [gen] elapsed [s t] [idle] · ctx · 工具或 latest` | ≤6 |
| >5 | 前 5 + `+N more` | ≤7 |

裁剪优先级：先丢 `gen`/`s t`/`idle`，再压缩 latest 宽度（≥24），**ctx 与 latest 不丢**。

---

## 5. 决策问题 Q1–Q6

### Q1 展示通道

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. widget + footer | 多 target 明细清楚；footer 有总览 | 需要维护两处状态 |
| B. footer only | 实现简单 | 只能一行，无法区分多 target |
| C. notify | API 简单 | 追加聊天，刷屏；不是稳定面板 |

➡️ **推荐 A：widget + footer。** widget 承载 per-target 明细，footer 只显示总数/阶段。

### Q2 内容

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. 工具动作 + assistant 文本 | 长任务中既有“在做什么”，也有模型最近说明 | 需要文本清洗/截断 |
| B. 仅工具 | 最安全、稳定 | 只有 thinking/长文本时面板像卡住 |
| C. 仅文本 | 自然 | 工具执行期间可能长期没有文本更新 |

➡️ **推荐 A：当前工具动作优先，其次最新 assistant 文本，最后阶段状态。**

### Q3 更新频率

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. 150ms 节流 | 接近实时，TUI 压力可控 | 需要合并逻辑 |
| B. 500ms | 更省资源 | 工具切换/阶段变化显得迟钝 |
| C. 每事件 | 最简单 | token 级 `message_update` 会造成抖动/CPU 高 |

➡️ **推荐 A：150ms 节流；阶段变化立即刷新。**

### Q4 多 target 展示

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. 每 target 一行，上限 5 | 可区分、可扩展 | target 很多时需要 `+N more` |
| B. 只显示当前 target | 简洁 | 并行时看不到其他员工 |
| C. 聚合成一行 | 最省空间 | 无法区分员工 |

➡️ **推荐 A：每 target 一行，最多 5 行，超出显示 `+N more`。**

### Q5 结束清理

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. 立即清除 | 不留 stale 信息；符合 display-only | 用户可能来不及看最后一行 |
| B. 保留 3s | 有完成反馈 | 需要定时器；并行/abort 时状态复杂 |

➡️ **推荐 A：立即清除。** 最终结果已经在 tool result 中，widget 不承担完成通知。

### Q6 开关与嵌套边界

| 选项 | 优点 | 缺点 |
|---|---|---|
| A. TUI 默认开启 | 符合需求；无需配置 | 嵌套/codemode 需要唯一 key |
| B. 配置项 | 可关闭 | 增加 settings 面；默认仍要开 |
| C. 仅单 target | 简单 | 不满足多 target 需求 |

➡️ **推荐 A：TUI 默认开启。** 嵌套/codemode 的唯一 widget key 作为已知边界在 TG3 处理，后续如出现冲突再评估配置项。

---

## 6. TG 拆分

### TG2：事件与 reducer

**目标**：把 child RPC 事件变成稳定、可测试的 per-target 语义进度，不涉及 UI。

**范围**：

- `src/runtime.ts`
  - 定义 `DelegateProgress` 语义类型（queued/started/thinking/assistant/tool/tool_result/compacting/restarting/settling/done/failed/aborted）；
  - 在 `TaskRunnerOptions` 增加进度回调；
  - `delegateEmployee()` 包装 lock `onWait` 发 queued；
  - 构造 `RpcProcess` 时接入 `onEvent`，实现事件 reducer；
  - 成功/失败/abort 发 done/failed/aborted；
  - 每次 generation 重启清空 assistant buffer，发 restarting。
- `src/rpc.ts`
  - 隔离 `onEvent` 异常，避免进度回调打断 RPC stdout 处理；
  - 回调错误记录为 warning/诊断，不影响 delegate。
- `test/fixtures/fake-pi.mjs`
  - 增加可选进度事件流：`message_update` delta、`text_end`、`message_end`、`tool_execution_start/end`、`compaction_start/end`。
- `test/rpc.test.ts`
  - `onEvent` 序列、delta-only 结构、回调异常隔离。
- `test/runtime.test.ts`
  - delta 累积、`text_end`/`message_end` 权威替换、tool 事件、compaction generation、done/failed/aborted。

**退出标准**：

- reducer 单测覆盖所有阶段；
- 现有 255 tests 不回归；
- callback 抛错时 delegate 仍返回原有结果；
- 不新增任何会话消息/tool result 字段。

### TG3：UI reporter 与生命周期

**目标**：把 TG2 的语义进度接到 TUI，并保证清理/非 TUI no-op。

**范围**：

- `src/agent-extension.ts`
  - `RteamToolContext.ui` 增加可选 `setWidget`/`setStatus`；
  - 增加 `DelegateProgressRegistry`（按 `toolCallId` 分组、聚合、格式化、节流、清理）；
  - `execute()` 使用 `toolCallId` 创建/结束 registry；
  - delegate 分支把进度回调传给 `delegateMany`；
  - 只在 `ctx.mode === "tui"` 调用 UI；
  - `finally` 清空；UI 抛错时静默禁用该调用进度。
- `src/agent-extension.ts` 的 `onUpdate` 保持不依赖；不把进度写进 `details`。
- 不修改 `src/cli.ts`、`src/chat.ts`（CLI 无 extension UI；TUI 已加载 extension）。
- `test/agent-extension.test.ts`
  - fake context 记录 `setWidget`/`setStatus`；
  - 多 target、重复 target、上限 5、`+N more`；
  - abort/error/timeout 清理；
  - RPC/json/print 零调用。

**退出标准**：

- TUI 下每个 target 一行正确显示；
- RPC/json/print 不产生 `extension_ui_request`；
- `finally` 清理，不残留 widget/status；
- 最终 tool `content`/`details` 与现状一致。

### TG4：测试、文档与验收

**目标**：补齐自动化、用户文档和手工 TUI 验收，形成可发布证据。

**范围**：

- 新增 `test/delegate-progress.test.ts`（或等价文件）：
  - TG2 reducer + TG3 registry 的跨层测试；
  - 节流合并、UI 抛错隔离、并行 target、codemode key 唯一性。
- `test/fixtures/fake-pi.mjs`：固定进度事件 fixture，供多测试复用。
- `docs/acceptance.md`：加入 delegate 进度验收矩阵（TUI 项标注 ⏳）。
- `README.md`：如用户可见行为有变化，增加一段简短说明（TUI 进度、RPC/JSON no-op）。
- 全量验证：`npm run typecheck`、`npm test`（含现有 255 tests）、可选 `npm run acceptance`。

**退出标准**：

- 自动化测试全绿，现有 255 tests 不回归；
- 手工 TUI 验收项完成或明确记录未完成；
- 文档说明 display-only 和非 TUI 行为。

### 依赖关系

- TG2 先完成 reducer/事件接线；
- TG3 依赖 TG2 的语义事件；
- TG4 可在 TG2/TG3 后并行准备 fixture 和文档，但最终验收必须等待两者完成。

---

## 7. 测试矩阵

### 7.1 自动化

| 类别 | 测试点 | 期望 |
|---|---|---|
| RPC 事件 | `onEvent` 收到 `message_update` | 有 `assistantMessageEvent`/delta；不要求 cumulative message |
| RPC 异常 | `onEvent` 回调抛错 | delegate 继续；错误只记录，不打断 stdout |
| reducer | `text_delta` 多次 | 按 `contentIndex` 累积，不丢/不重复 |
| reducer | `text_end` / `message_end` | 用权威内容替换累计文本 |
| reducer | `tool_execution_start` → `end` | 先 tool，后 tool_result；只保留安全摘要 |
| reducer | `compaction_start`/`end` | compacting/restarting；generation 增加后清空文本 |
| reducer | 成功/失败/abort/timeout | done/failed/aborted；最终结果不变 |
| extension | TUI `setWidget` | 每个 target 一行；最多 5 行 + `+N more` |
| extension | TUI `setStatus` | 总状态单行；不与明细重复 |
| extension | 最终 tool result | `content`/`details` 不含任何进度文本 |
| extension | RPC/json/print | `setWidget`/`setStatus` 调用次数为 0；无 `extension_ui_request` |
| extension | `ctx.mode=tui` 但 UI 抛错 | delegate 正常返回；该调用进度静默禁用 |
| extension | 并行多 target | 行数/target 对应；一个完成不影响其他行 |
| extension | 重复 target | 两行可区分；第二行 queued，第一行运行 |
| extension | abort/timeout/error | `finally` 清空；无 stale widget/status |
| extension | 节流 | 高频 delta 合并为有限次数渲染；阶段变化立即刷新 |
| extension | codemode/nested 边界 | widget key 含 `toolCallId`，并行调用不互相覆盖 |

### 7.2 集成/回归

| 测试 | 期望 |
|---|---|
| `npm test`（现有 255 tests） | 全绿，无回归 |
| `npm run typecheck` | 通过 |
| fake pi 完整 delegate | 最终 `DelegateResult` 与改动前一致 |
| parent session 检查 | 无新增消息/entry；tool result 不含进度 |
| RPC child 检查 | 不产生 extension UI 请求 |
| CLI `rteam delegate` | stdout/stderr 与现有语义一致 |

### 7.3 真实 TUI 手工验收（⏳）

| # | 场景 | 验收 |
|---|---|---|
| 1 | 两个不同 target 并行 | 两行同时出现；分别更新，最终结果正常 |
| 2 | 同一 target 连续两次 delegate | 第二行 queued；第一行结束后第二行开始 |
| 3 | Escape/abort | widget/status 立即清除；最终 tool result 为 aborted/error |
| 4 | `timeoutSeconds` 超时 | 面板清除；最终 error 为 timeout |
| 5 | mid-run compaction | 显示 compacting/restarting；新 generation 后不显示旧文本 |
| 6 | 超过 5 个 target | 前 5 + `+N more`；不超过 10 个 widget 数组项 |
| 7 | 窄终端/宽字符 target 名 | 不溢出、不产生超长换行；截断合理 |
| 8 | transcript 检查 | 聊天区没有进度文本；只有最终 tool result |
| 9 | codemode 并行 delegate | 多个 widget key 不互相覆盖，或按既定边界表现 |
| 10 | 嵌套 delegate | 父只显示直接 child 的 `rteam` 工具动作，不递归泄漏 |

---

## 8. 风险与未验证项

### 8.1 风险

1. **TUI 抖动/性能**：`message_update` token 级事件，若每个事件都 `setWidget` 会频繁销毁/重建组件；必须 150ms 节流，回调只更新内存。
2. **回调异常**：`RpcProcess.onEvent` 当前无 try/catch；progress/UI 异常可能影响 child 事件处理。必须在 runtime/RPC 层隔离，并测试“回调抛错仍能完成 delegate”。
3. **密钥/路径泄漏**：assistant 文本、tool args、tool result、stderr 都可能含敏感信息；只显示安全摘要，不显示完整 args/result，redaction 只能是 best-effort。
4. **codemode/嵌套 key 冲突**：多个 `rteam` 调用共享 TUI；必须用 `toolCallId` 生成唯一 widget key，否则一个调用结束会清掉另一个。
5. **RPC UI 模式误触发**：RPC `hasUI=true`，`setWidget/setStatus` 会产生 `extension_ui_request`；必须用 `ctx.mode === "tui"` 守卫，并加零请求测试。
6. **最终结果与进度不一致**：进度是“最后活动”，不是最终答案；结束立即清除，最终结果仍以 tool result 为准。
7. **窄终端换行**：`Text` 会 wrap，`MAX_WIDGET_LINES` 只限数组项；必须主动截断，手工验收窄终端。
8. **事件顺序/并行**：tool 事件可能交错，多个 child 进程独立；按 target 分状态，不依赖全局“最后事件”。
9. **compaction/restart**：RPC 进程会重建；必须重置 buffer/generation，避免旧文本被当成当前进度。
10. **嵌套 delegate 递归**：本计划明确不递归展示；如果未来需要，必须单独设计跨进程进度协议，不能在当前实现里临时拼接。

### 8.2 未验证项

- 真实 TUI 视觉：未启动裸 TUI；换行、宽度、10 行限制、主题行为需要 TG4 手工验收。
- 真实 provider 长任务：TG1 用 fake pi 验证了 RPC schema；未用真实模型跑长任务。
- `onEvent` 回调异常的实际后果：源码未捕获；TG2 需要补隔离和测试。
- codemode 嵌套调用中的 `ctx.mode`/上下文：预期父 session 为 TUI，但未运行时验证。
- `onUpdate` 是否完全不持久化：源码显示只更新 tool 组件；本计划不依赖。
- 多 target 上限 5 的实际视觉高度：需按终端宽度手工确认。
- nested delegate 的 widget key 策略：计划列为待确认边界；TG3 先保证直接 child 与 codemode 不冲突。

---

## 9. 实施顺序与完成定义

### 9.1 顺序

1. **TG2**：事件接线 + reducer + RPC 异常隔离 + 单元测试；
2. **TG3**：TUI registry + widget/status + 生命周期清理 + extension 测试；
3. **TG4**：fixture/文档/手工验收 + 全量回归。

### 9.2 完成定义（DoD）

- 所有新增测试通过，现有 255 tests 不回归；
- TUI 下每个 target 有可区分的一行进度，footer 有汇总；
- 父会话 messages/tool result/details/上下文没有进度内容；
- RPC/json/print/CLI 零进度 UI；
- abort/error/timeout/compaction/shutdown 均清理；
- 手工 TUI 验收项完成或明确记录未完成；
- 文档更新，说明 display-only、非 TUI no-op、文本截断/安全边界。

---

## 10. 参考

- TG1 探查报告：[`plan/rteam-delegate-progress-probe-report.md`](./rteam-delegate-progress-probe-report.md)
- pi 1.7 扩展 UI：`docs/extensions.md`、`docs/tui.md`、`docs/rpc-extension-ui.md`
- pi 1.7 RPC 事件：`docs/json.md`、`docs/rpc.md`
- 现有 delegate 生命周期：`src/agent-extension.ts`、`src/runtime.ts`、`src/rpc.ts`
- 现有测试基线：`test/agent-extension.test.ts`、`test/runtime.test.ts`、`test/rpc.test.ts`、`test/fixtures/fake-pi.mjs`
