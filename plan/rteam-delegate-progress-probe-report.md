# rteam delegate 执行期 TUI 进度显示可行性调查

> 工作区：`/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam`
> HEAD：`993cd2f`
> pi：1.7.0（`~/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent`）
> 只读调查；未实现、未修改 `src/`/`dist/`/`.rteam/`/`../pi`，未 commit。
> 实验产物：`/tmp/rteam-ui-probe/`、`/tmp/rteam-progress-probe/`。

---

## 1. 结论先行

### 1.1 可行性结论

**可行。推荐用「RPC child 事件回调 + 单个 TUI widget（多行）+ footer status（单行）」实现：`delegate` 执行期间只更新 `ctx.ui`，不写父会话 messages、不写 tool result、不写 details、不调用 `sendMessage`；RPC/json/print/CLI 全部 no-op。**

一句话方案：

> 在 `delegateEmployee()` 构造 `RpcProcess` 时接入已有的 `onEvent`，把 child 的 `message_update` / `tool_execution_start|end` / `compaction_start|end` 等事件翻译成带 `target` 的语义进度；`agent-extension` 用一个 `toolCallId` 级注册表聚合所有 target，在 `ctx.mode === "tui"` 时通过 `setWidget("rteam-delegate-progress", lines)` 显示每行一个 target 的最后进度，并用 `setStatus("rteam-delegate", 汇总)` 显示总状态；`finally` 中清空。**不 tail session JSONL**。

### 1.2 三个关键事实

1. **`RpcProcess` 已经有 child 事件回调和事件队列**：
   - `src/rpc.ts:194` 定义 `onEvent`；
   - `src/rpc.ts:289` 保存回调；
   - `src/rpc.ts:702-706` 每收到一个 JSONL event 就 `onEvent(event)` + 通知 `eventListeners`；
   - `src/rpc.ts:384-386` 暴露 `events` 历史。
2. **但 delegate 目前没有接这个回调**：
   - `src/runtime.ts:32-50` 的 `TaskRunnerOptions` 没有进度回调；
   - `src/runtime.ts:234-279` 的 `rpcOptions()` 没有传 `onEvent`；
   - `src/runtime.ts:587` `new RpcProcess(rpcOptions(...))` 因此 child 事件只进入 `eventHistory`，不会到 extension。
3. **TUI 有现成的 display-only 通道，但必须按 `ctx.mode` 守卫**：
   - `ctx.ui.setWidget(key, string[], options?)` 支持多行、按 key 幂等替换、`undefined` 清除；
   - `ctx.ui.setStatus(key, text)` 是 footer 单行；
   - RPC 模式 `hasUI === true`，`setWidget/setStatus` 仍会发出 `extension_ui_request`（不是 no-op）；只有 `ctx.mode === "tui"` 才应该调用。

### 1.3 不推荐的来源

- **tail `sessions/gen-*.jsonl`**：只能在 `message_end` / tool result 落盘后看到内容，看不到流式文本和“工具正在执行”；compaction/handoff 会换 generation 文件；排队中的员工还没有文件。延迟和状态完整性都不满足“最后一条进度”。
- **`ctx.ui.notify`**：会往聊天区域追加状态文本，刷屏；不是稳定的 per-target 面板。
- **`setWorkingMessage`**：只有一条全局 working message，无法区分 target；RPC 下还是 no-op。
- **`pi.sendMessage` / 把进度写进 tool `details`**：会进入父会话上下文或最终 tool result，直接违反需求。
- **`pi.appendEntry`**：不进入 LLM context，但会持久化到父 session，属于 durable 而非 display-only；本需求也不需要。

---

## 2. pi 1.7 扩展 UI API 核对

### 2.1 精确签名

来源：`dist/core/extensions/types.d.ts:88-120`。

```ts
interface ExtensionUIContext {
  notify(message: string, type?: "info" | "warning" | "error"): void;

  setStatus(key: string, text: string | undefined): void;

  setWorkingMessage(message?: string): void;
  setWorkingVisible(visible: boolean): void;
  setWorkingIndicator(options?: WorkingIndicatorOptions): void;

  setWidget(
    key: string,
    content: string[] | undefined,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void;
  setWidget(
    key: string,
    content: ((tui: TUI, theme: Theme) => Component & { dispose?(): void }) | undefined,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void;
}
```

`ctx.mode` / `ctx.hasUI`：`dist/core/extensions/types.d.ts:237-244`。

### 2.2 行为核对表

| API | 多行 | key | 幂等/清除 | 是否进会话上下文 | 适用性 |
|---|---|---|---|---|---|
| `setStatus(key, text)` | 否，footer 单行 | 必须 | 同 key 覆盖；`undefined` 清除 | 否 | 总状态、计数 |
| `setWidget(key, string[], opts)` | 是，字符串数组每项一行 | 必须 | 同 key 覆盖；`undefined` 清除 | 否 | **每个 target 一行，主通道** |
| `setWidget(key, factory, opts)` | 由组件决定 | 必须 | 同上 | 否 | 需要自定义宽度/颜色时；RPC 忽略 |
| `setWorkingMessage(msg)` | 否，单条 | 无 | 无参数恢复默认 | 否 | 不适用（不能区分 target；RPC no-op） |
| `notify(msg, type)` | 否 | 无 | 不幂等，追加聊天状态 | 否（但不是 session entry） | 不适用（刷屏） |
| `onUpdate`（tool execute 参数） | 可放 content 文本 | 无 | 覆盖 tool UI | 部分结果不持久化 | 备选，不适合持久面板 |

### 2.3 TUI 实现细节（决定设计约束）

**`setWidget` 的字符串数组**：

- `dist/modes/interactive/interactive-mode.js:2022-2054`：
  - `setExtensionWidget` 先删除同名 key（above/below 两个 map 都删），再创建新组件；
  - 字符串数组每项包一个 `Text(line, 1, 0)`；
  - 只取前 `MAX_WIDGET_LINES` 项，超出追加 `... (widget truncated)`。
- `MAX_WIDGET_LINES = 10`：`dist/modes/interactive/interactive-mode.js:2099`。
- `Text` 自身会按宽度 **word-wrap**（`@earendil-works/pi-tui/dist/components/text.js`），所以“10 行数组”不等于“屏幕最多 10 行”；长行会换行，必须自己截断。

**`setStatus` 的 footer**：

- `dist/modes/interactive/interactive-mode.js:1941-1943` 只更新 `footerDataProvider` 并 `requestRender`。
- `dist/modes/interactive/components/footer.js:10-15` 的 `sanitizeStatusText` 把 `\r\n\t` 替换为空格并折叠空格；`:253-260` 把所有 extension status 按 key 排序后拼成 **一行** 并截断到终端宽度。
- 所以 `setStatus` 不能放换行/多 target 明细。

**`notify`**：

- TUI 的 `showExtensionNotify` 最终调用 `showStatus`，是把文本追加到聊天区域（`interactive-mode.js` 的 `showExtensionNotify`），不是 footer，也不是 session entry；频繁调用会污染 transcript。

**`setWorkingMessage`**：

- TUI 只改当前 streaming loader 的文字；RPC 明确 no-op（`dist/modes/rpc/rpc-mode.js:116` 附近注释）。
- 它不区分 target，也会被父 agent 的 streaming 状态影响，不推荐。

### 2.4 RPC / JSON / print 边界（重点）

Docs：`docs/extensions.md:1177`、`docs/rpc-extension-ui.md`。

- `ctx.hasUI`：TUI **和 RPC** 都是 `true`；print/json 是 `false`。
- RPC 下：
  - `setStatus` 发出 `extension_ui_request`；
  - `setWidget` 只支持字符串数组，发出 `extension_ui_request`；
  - `setWorkingMessage` 等是 no-op。
- 因此**不能只用 `ctx.hasUI` 守卫**；必须用 `ctx.mode === "tui"`。

实测（`/tmp/rteam-ui-probe`）：

```bash
pi --mode rpc -na --agent-dir /tmp/rteam-ui-probe/agent --no-session --offline < /dev/null
```

扩展在 `session_start` 中调用 `setStatus`、`setWidget`、`notify`，实际 stdout：

```json
{"type":"extension_ui_request","id":"...","method":"setStatus","statusKey":"probe-status","statusText":"probe status line"}
{"type":"extension_ui_request","id":"...","method":"setWidget","widgetKey":"probe-widget","widgetLines":["probe line 1","probe line 2"]}
{"type":"extension_ui_request","id":"...","method":"notify","message":"probe notify","notifyType":"info"}
```

这证明：**RPC 下 `setWidget` 不是 no-op，会走扩展 UI 子协议**。如果 rteam 的进度代码不按 `ctx.mode` 守卫，delegated employee 的 RPC 进程会不断向父 RPC 输出 UI 请求，污染协议并进入 `RpcProcess.uiRequestsSeen`；其中 `notify` 还会被收集为 `uiWarningsSeen`（`src/rpc.ts:709-718`）。

### 2.5 display-only 的证据

- `setStatus` 只写 `footerDataProvider`，`setWidget` 只写 `extensionWidgetsAbove/Below` 并渲染；两者都没有 `sessionManager.append*` 调用（`interactive-mode.js:1941-1943`, `:2022-2054`）。
- `onUpdate` 的 partial result 走 `tool_execution_update`，TUI 只调用 `component.updateResult(..., true)` 更新 tool 组件（`interactive-mode.js` 的 `handleEvent`），不会 append 到 session；最终 tool result 才持久化。但本方案不需要它，避免和最终 tool 结果混淆。
- `pi.appendEntry` 明确是持久化 custom entry，虽然不进 LLM context，但会写父 session；不建议用于“只显示”。

### 2.6 可复现代码片段（扩展侧）

```ts
pi.on("session_start", (_event, ctx) => {
  if (ctx.mode !== "tui") return; // RPC/json/print/CLI: no-op
  ctx.ui.setStatus("rteam-delegate", "rteam: idle");
  ctx.ui.setWidget("rteam-delegate-progress", [
    "rteam delegate: 2 targets",
    "  planner   12s  tool: bash",
    "  engineer   5s  \"I found the parser bug...\"",
  ]);
});
```

清除：

```ts
ctx.ui.setWidget("rteam-delegate-progress", undefined);
ctx.ui.setStatus("rteam-delegate", undefined);
```

---

## 3. 进度来源：RPC 事件 vs tail JSONL

### 3.1 当前 `RpcProcess` 已有事件能力，但 delegate 未接

`src/rpc.ts`：

- `RpcProcessOptions.onEvent?: (event: RpcEventRecord) => void`（`:194`）
- 构造函数保存（`:289`）
- `handleRecord` 每个 event：
  ```ts
  this.eventSeq += 1;
  this.eventHistory.push(event);
  this.onEvent?.(event);
  for (const listener of this.eventListeners) listener(event);
  ```
  （`:702-706`）
- `events` getter（`:384-386`）、`waitForEvent`（`:531+`）。

`src/runtime.ts`：

- `TaskRunnerOptions`（`:32-50`）只有 `onWait`，没有进度 callback；
- `rpcOptions()`（`:234-279`）没有 `onEvent`；
- `delegateEmployee`（`:539-733`）在 `:587` 直接 `new RpcProcess(rpcOptions(...))`；
- `runSupervisedPrompt`（`:355-517`）只通过 `waitForEvent` 等 `agent_settled` / `compaction_end`，没有把过程中的事件交给 caller。

**结论：child 事件已经在进程内，但 delegate 这条链没有暴露给 extension；需要把 `onEvent` 接出来。**

### 3.2 真实 RPC 事件序列（用 fake pi 验证）

实验：`/tmp/rteam-progress-probe/probe.mts` 直接构造 `RpcProcess`，`onEvent` 收集事件；fake pi 在 `prompt` 后依次发送 `message_update`（text_delta）、`tool_execution_start/end`、`turn_end`、`agent_settled`。

运行：

```bash
timeout 30s npx tsx /tmp/rteam-progress-probe/probe.mts
```

事件类型序列：

```text
agent_start
turn_start
message_start
message_update  text_start
message_update  text_delta  "Reading "
message_update  text_delta  "files"
message_update  text_end
tool_execution_start  bash
tool_execution_end    bash
turn_end
agent_end
agent_settled
```

`message_update` 在 RPC 线上是 **delta-only**：顶层没有 cumulative `message`，只有 `usage` 和 `assistantMessageEvent`（见 `docs/json.md:41,72,78-86`）。可用的关键字段：

```json
{"type":"message_update","usage":{...},"assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"Hello "}}
{"type":"tool_execution_start","toolCallId":"call_abc","toolName":"bash","args":{"command":"ls"}}
{"type":"tool_execution_end","toolCallId":"call_abc","toolName":"bash","result":{...},"isError":false,"durationMs":12}
```

设计时必须按 `contentIndex` 累积 delta，并在 `text_end`/`thinking_end`/`message_end` 用权威内容替换；不能直接把单个 delta 当作完整文本。

### 3.3 `onUpdate` 是否是更简单的来源？

`RteamToolDefinition.execute` 已经有 `onUpdate` 参数（`src/agent-extension.ts:171-176`），当前执行函数忽略它（`:1244`）。`onUpdate` 会变成 `tool_execution_update`，TUI 只更新当前 tool 组件，不写 session；因此它也是 display-only 的备选。

但不推荐作为主方案：

- 它只更新 **单个 tool call 的组件**，不是 footer/widget 的持久面板；
- 多 target 需要把全部 target 拼成一段文本，和最终 tool result 抢同一个显示位置；
- tool 组件默认折叠/展开行为由用户控制，长任务中不一定可见；
- RPC 下会产生 `tool_execution_update` 流量，虽然无 UI，但不是“no-op”；
- 最终 tool result 会覆盖它，无法表达“每 target 最后进度”的结构。

可以把它作为辅助：在最终 tool result 之外不写任何东西，不依赖它。

### 3.4 tail `sessions/gen-*.jsonl` 的可靠性

Session 落盘时机：`dist/core/agent-session.js:818-830`，只有 `message_end` 的 assistant/toolResult 才 `appendMessage`；`message_update` 只是事件，不写 session。`docs/session-format.md` 也把 `message_end` 的消息视为最终消息。因此：

- **看不到流式文本**：只有 assistant 完成后才出现整段文本；
- **看不到工具开始**：`tool_execution_start` 没有 session entry，只有 tool result 写盘；
- 长 bash 执行期间文件可能几分钟不变，最后进度会严重滞后；
- 排队阶段员工还没有启动，文件不会更新；无法显示 queued；
- compaction 后 generation 文件会变（`buildAndCommitGeneration` 在 supervisor 中，`runtime.ts:593-603`）；tail 必须跟随 `currentGenerationPath`，否则会一直读旧 generation；
- 需要从 offset 增量读取、处理半行 JSON、文件轮转/截断；多 target 是 N 个 watcher；
- session 内容包含用户任务、工具结果，可能包含敏感信息；虽然只读不进上下文，但显示本身有泄密风险；
- 与 RPC 事件相比没有优势，只在“无法改 runtime、只能从外部观察”时作为 fallback。

**结论：不采用 tail。** 如果未来必须外部观察，tail 只适合显示“最近一条已落盘 assistant 文本”，不能承担“实时进度”。

### 3.5 来源对比

| 维度 | RPC `onEvent` | tail JSONL | `onUpdate` |
|---|---|---|---|
| 实时性 | 毫秒级，含 delta | 仅 message/tool 完成后 | 毫秒级，但只更新 tool 组件 |
| 能看到工具开始 | 是 | 否（只有 toolResult） | 可，但当前未使用 |
| 排队状态 | 可由 lock `onWait` 补充 | 否 | 需要 runtime 主动发 |
| compaction/handoff | 新 `RpcProcess` 新事件流，易重置 | 需跟随 generation 文件 | 同 RPC，但只有 tool 卡片 |
| 多 target | 每进程独立 callback + target 标签 | N 个文件 watcher | 需要手动拼多 target 文本 |
| 性能 | 已有事件解析，callback 需轻量 | 轮询 + 文件 I/O；大文件风险 | 更新 tool 组件，流量中等 |
| 不进上下文 | 是（只读 event） | 是（只读） | partial result 不持久化 |
| 失败/重启 | `RpcProcess` 关闭/重建可感知 | 文件轮转容易错过 | 受最终 tool result 覆盖 |
| 推荐 | **主方案** | 不推荐 | 辅助/备选 |

---

## 4. 推荐设计

### 4.1 架构

```text
rteam tool execute(toolCallId, params, signal, onUpdate, ctx)
  └─ delegate action
       ├─ DelegateProgressRegistry.begin(toolCallId, targets)
       ├─ operations.delegateMany(..., { onProgress })
       │    └─ delegateEmployee(target)
       │         ├─ acquire lock: onWait -> { target, phase:"queued" }
       │         ├─ new RpcProcess({ onEvent })
       │         │    ├─ message_update -> { target, phase:"assistant", text }
       │         │    ├─ tool_execution_start -> { target, phase:"tool", toolName }
       │         │    ├─ tool_execution_end -> { target, phase:"tool_result", ok }
       │         │    ├─ compaction_start -> { target, phase:"compacting" }
       │         │    └─ agent_settled -> { target, phase:"settling" }
       │         └─ return/throw -> { target, phase:"done|failed|aborted" }
       └─ finally: registry.end(toolCallId) -> setWidget(undefined), setStatus(undefined)
```

分层原则：

- **runtime 产出语义进度**（带 `target`、`generation`、`phase`），不把原始 `RpcEventRecord` 暴露给 extension；
- **extension 只负责 UI 聚合/节流/清理**；
- **CLI/headless 不传 callback**，天然 no-op；
- **RPC 子进程的 `ctx.mode` 不是 tui**，不会反过来产生 UI。

### 4.2 建议的进度事件类型

```ts
export type DelegateProgress =
  | { target: string; phase: "queued"; elapsedMs: number }
  | { target: string; phase: "started"; generation: number }
  | { target: string; phase: "thinking"; generation: number }
  | { target: string; phase: "assistant"; text: string; generation: number }
  | { target: string; phase: "tool"; toolName: string; generation: number }
  | { target: string; phase: "tool_result"; toolName: string; ok: boolean; durationMs?: number; generation: number }
  | { target: string; phase: "compacting"; generation: number }
  | { target: string; phase: "restarting"; generation: number }
  | { target: string; phase: "settling"; generation: number }
  | { target: string; phase: "done"; elapsedMs: number; generation: number }
  | { target: string; phase: "failed"; code?: string; elapsedMs: number }
  | { target: string; phase: "aborted"; elapsedMs: number };
```

`TaskRunnerOptions` 增加：

```ts
onProgress?: (event: DelegateProgress) => void;
```

`delegateEmployee` 内部：

- 用 `acquireEmployeeLock` 时包装 `onWait`：
  ```ts
  onWait: (elapsed) => {
    options.onProgress?.({ target: targetName, phase: "queued", elapsedMs: elapsed });
    options.onWait?.(elapsed); // 保留旧行为
  }
  ```
- 每次 `new RpcProcess` 时：
  ```ts
  const rpc = new RpcProcess({
    ...rpcOptions(employee, tools, options),
    onEvent: (event) => translateProgress(targetName, generation, event, options.onProgress),
  });
  ```
- 成功 return 前发 `done`；catch 中按 `RPC_TIMEOUT` / `TASK_ABORTED` / 其他 code 发 `failed`/`aborted`；`finally` 里仍执行 `rpc.close()` 和 lock release。
- 新 generation 开始时发 `started` / `restarting`，并清空该 target 的 assistant buffer。

`translateProgress` 的建议规则：

| child event | 产出 |
|---|---|
| `message_start` assistant | 重置当前 assistant buffer；`phase:"thinking"` |
| `message_update` `thinking_delta` | 只更新 `phase:"thinking"`，不显示 reasoning 内容 |
| `message_update` `text_delta` | 追加到 buffer；取尾部安全文本，发 `phase:"assistant"` |
| `message_update` `text_end` | 用 `content` 替换 buffer，发 `phase:"assistant"` |
| `message_end` assistant | 用最终 text block 替换 buffer，发 `phase:"assistant"`（仅当有非空文本） |
| `tool_execution_start` | `phase:"tool"`，只传 `toolName`（可选安全摘要） |
| `tool_execution_end` | `phase:"tool_result"`，只传 name/ok/duration，不传 result 内容 |
| `compaction_start` | `phase:"compacting"` |
| `compaction_end` 成功 | 标记 `phase:"restarting"`（由 delegate loop 发 `generation+1`） |
| `agent_settled` | `phase:"settling"`，等 delegate 最终结果 |
| `agent_start` | `phase:"started"` |

注意：

- `message_update` 的 `text_delta` 可能非常频繁；runtime 只更新一个小 buffer（上限 2–4 KiB），不要保留整段。
- `tool_execution_start.args` **不要原样显示**；命令/路径可能带密钥。若确实要显示，按工具白名单提取安全字段（如 `rteam` 的 action/target），否则只显示工具名。
- `tool_execution_end.result` 同理，只显示 `ok/error` 和耗时，不显示内容。
- 错误信息用 `code` 或截断后的安全文本；完整错误仍在最终 tool result。

### 4.3 UI 形态：widget 多行 + footer 汇总

**主面板：`setWidget("rteam-delegate-progress", lines, { placement: "aboveEditor" })`**

建议格式（每 target 一行）：

```text
rteam delegate: 3 targets (2 running, 1 queued)
  planner       12s  tool: bash
  engineer       5s  "I found the parser bug; checking tests..."
  alice        queued 18s
```

- 标题行 + 最多 8 个 target 行；第 10 行可放 `+N more`。
- 每行固定包含 target 名、elapsed、最后进度；target 名截断到约 16–20 字符，总行截断到约 100–120 字符。
- target 顺序保持输入顺序，不按完成顺序重排；同一 target 重复时加 `#2` 或 `(queued)` 区分。
- 不使用 Markdown；纯文本，避免 ANSI/控制字符注入。
- `placement` 建议 `aboveEditor`（靠近对话，不易被 footer 挤掉）；如果父会话已有 plan widget，用不同 key 不会冲突。

**footer：`setStatus("rteam-delegate", ...)`**

```text
rteam: 2/3 running (1 queued)
```

- 单行，只放总数；不把明细塞进 footer。
- `setStatus` 的 key 必须唯一，只清除自己的 key。

**为什么不用 `setWorkingMessage`**：只能显示一条全局消息，且 RPC no-op；父 agent 的 streaming loader 会覆盖。
**为什么不用 `notify`**：会追加聊天文本，长任务会刷屏；也不是 per-target。
**为什么不用 `setFooter` 自定义组件**：可以实现更复杂布局，但要自己处理宽度/主题/重绘，且替换掉内置 footer，收益不大；本需求 widget 足够。

### 4.4 “最后一条进度”的判定

每个 target 维护：

```ts
{
  target, index, generation,
  phase: "queued" | "started" | "thinking" | "assistant" | "tool" | "tool_result" | "compacting" | "restarting" | "settling" | "done" | "failed" | "aborted",
  lastText?: string,
  lastTool?: string,
  lastToolResult?: { ok: boolean; durationMs?: number },
  startedAt: number,
  updatedAt: number,
}
```

判定规则（越新的实际活动优先）：

1. **有 `tool_execution_start` 且未 end**：显示 `tool: <name>`；
2. 否则 **最近一次 `tool_execution_end`**：显示 `tool: <name> ok/error (1.2s)`；
3. 否则 **最近一次 assistant 非空文本**：显示尾部安全文本（不是完整文本）；
4. 否则 **thinking 中**：显示 `thinking...`，不显示 reasoning；
5. 否则 **compaction**：显示 `compacting`；
6. 否则 **queued**：显示 `queued 18s`；
7. 否则 **started**：显示 `starting`；
8. 完成/失败/abort：显示 `done`/`failed`/`aborted`，并在批次结束后清除。

“最后一条进度”不是“最后一条完整 assistant 回答”；最终结果仍由 `formatDelegate` 返回，面板中的文本只是摘要。

**文本安全**：

- 只取 assistant text block 的尾部（例如最后 80–120 个 Unicode 字符），压缩换行/空白；
- 去掉 C0/C1 控制字符和 ESC 序列；
- 对常见 token 模式做 redaction（`sk-...`、`ghp_...`、`AKIA...`、`xoxb-...`、`password=...` 等）；这是 best-effort，不保证覆盖所有密钥；
- **绝不显示** tool args 原始 JSON、tool result 内容、stderr、完整 assistant 文本；
- 最终 tool result 仍按现有语义返回完整错误/文本。

### 4.5 更新频率与节流

- `onEvent` 回调只做 **内存状态更新**；不要在回调里同步调用 `setWidget`。
- 用 `setTimeout(0)`/microtask 合并事件；渲染节流：
  - widget：最多每 **100–200ms** 一次（5–10 Hz）；
  - status/elapsed：每 **1s** 一次；
  - 阶段变化（tool start/end、done/failed/aborted、compaction）立即 flush。
- 如果文本/阶段未变化，跳过 `setWidget`。
- `setWidget` 每次都会销毁/重建组件；10 Hz 对 TUI 可接受，但不要把 `message_update` 每个 token 直接转发。
- 一个 target 的 buffer 上限 2–4 KiB；完成后释放。
- 避免 `setInterval` 泄漏：用 `unref()`，`dispose()` 清理；`session_shutdown` 也清理。

### 4.6 排队、并行、重复 target

- `delegateMany` 一次性启动所有 target（`runtime.ts:886-905`）；extension 在开始时就为每个 target 建一行。
- `delegateEmployee` 的 `acquireEmployeeLock` 等待时发 `queued`；`onWait` 只说明“等了一会儿”，所以 extension 同时用 `startedAt` 显示 elapsed。
- 每个 `delegateEmployee` 有独立 `RpcProcess` 和 `RpcEvent` 回调；runtime 在事件里带 `target`，所以无需猜测。
- 同一 target 两次 delegate：两行都显示 target，第二行 `queued`，第一行 `tool/...`；可用输入索引后缀 `#2` 区分。
- widget 行数上限：最多 8 个 target + 标题；更多显示 `+N more`，或只显示最久未更新的 N 个（建议保持稳定，不抖动）。

### 4.7 失败、abort、超时、compaction、handoff 的清理语义

| 情况 | 进度显示 | 清理 |
|---|---|---|
| 正常完成 | `done 42s`，短暂保留（可 1s） | 批次 `finally`：清 widget/status |
| 单 target 失败 | `failed [TASK_FAILED]`（不显示完整错误） | 其他 target 继续；全部结束后清空 |
| 用户 abort / signal | `aborted` | `execute` finally 清空；`delegateEmployee` 的 catch 发 aborted |
| 超时 | `failed [RPC_TIMEOUT]` | `runSupervisedPrompt` 会 abort child；finally 清空 |
| 排队超时/锁失败 | `failed [LOCK_TIMEOUT]` | 不启动 child；清空 |
| mid-run compaction | `compacting` → `restarting (gen N)` | 清空该 target 的 assistant buffer；新 RpcProcess 继续 |
| post-run compaction | `compacting` | 完成后 `done`；最终结果仍有效 |
| handoff/session rebind | TUI 可能清空 widget | 下一次 progress 会重建；`session_shutdown` 清理注册表和 timer |
| 多个并行 rteam 调用 | 每个 `toolCallId` 独立注册表条目 | 一个调用结束只移除自己的条目，否则保留其他 target |
| nested delegate | 只显示直接 child 的进度；child 内的 delegate 只表现为 `tool: rteam` | 不递归、不跨 session 泄漏 |

**关键清理原则**：进度注册表按 `toolCallId` 分组；`execute` 的 `finally` 一定调用 `registry.end(toolCallId)`。不要只依赖 `agent_settled`，因为 tool 抛错/abort 时 UI 仍必须清理。

### 4.8 在 `agent-extension` 中的挂接点

当前：

- `executeAction(params, ctx, signal)` 没有 `toolCallId`；`execute` 的第一个参数是 `_toolCallId`（`src/agent-extension.ts:1244`）。
- `RteamToolContext.ui` 只声明了 `notify`（`:143-148`），需要扩展为可选：
  ```ts
  ui: {
    notify(...): void;
    setStatus?(key: string, text: string | undefined): void;
    setWidget?(key: string, content: string[] | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
  };
  ```
  这样测试 fake context 可以只实现部分方法，运行时缺失则 no-op。
- `execute` 中创建 `DelegateProgressRegistry`，把 `toolCallId` 传给 `executeAction`，并在 `finally` dispose：
  ```ts
  async execute(toolCallId, params, signal, _onUpdate, ctx) {
    const progress = new DelegateProgressRegistry(ctx);
    try {
      return await executeAction(params, ctx, signal, { toolCallId, progress });
    } finally {
      progress.end(toolCallId);
    }
  }
  ```
- delegate 分支把 `onProgress` 注入 `operations.delegateMany` 的 `options`；`executeAction` 不要改最终 `text/details`，只让 `onProgress` 更新 UI。
- `ctx.mode !== "tui"` 时 registry 直接 no-op（不要调用 `ctx.ui.setWidget`）；`ctx.ui.setWidget` 缺失也 no-op。
- `onProgress` 回调 try/catch 吞掉 UI 异常，绝不能让它冒泡到 RPC event handler（见风险）。

### 4.9 是否用 `onUpdate`？

可选补充，不作为主路径：

- 如果希望即使 widget 被用户折叠也能在 tool call 卡片里看到一行摘要，可以偶尔调用 `onUpdate({ content: [{type:"text", text:"rteam: 2/3 running"}], details: ... })`，但 `details` 必须与最终结果类型一致，且 partial content 不应包含敏感内容。
- 不建议把每个 target 的进度放进 `onUpdate`，因为最终 tool result 会覆盖、默认 tool 卡片可能折叠。
- 本设计不依赖 `onUpdate`，可以完全不动它。

---

## 5. 测试可行性

### 5.1 现有 fake context / fake pi 的缺口

- `test/agent-extension.test.ts:179-207` 的 `makeContext` 只有 `ui.notify`，没有 `setWidget/setStatus` 记录；需要扩展为：
  ```ts
  const widgets: Array<{ key: string; lines?: string[] }> = [];
  const statuses: Array<{ key: string; text?: string }> = [];
  const ui = {
    notify(...) {},
    setWidget(key, lines) { widgets.push({ key, lines }); },
    setStatus(key, text) { statuses.push({ key, text }); },
  };
  ```
- `test/agent-extension.test.ts` 的 `makeHarness` 的 `delegateMany` stub（`:120-142`）需要接受并触发 `options.onProgress`，才能在不启动真实 child 的情况下验证 registry。
- `test/fixtures/fake-pi.mjs` 目前只发 `message_end`/`agent_settled`，没有 `message_update`、`tool_execution_*`、`compaction_*` 的通用进度流；需要新增 env 开关（例如 `FAKE_PI_PROGRESS=1`）在 `prompt` 后按脚本发事件。
- `test/rpc.test.ts` 可以新增 `onEvent` 断言；现有 `rpcFor` 不传 `onEvent`，可加参数。

### 5.2 测试矩阵

| 层级 | 测试 | 断言 |
|---|---|---|
| RPC unit | `onEvent` 收到完整序列 | `message_update` 有 `assistantMessageEvent.delta`；`tool_execution_start` 有 toolName；`agent_settled` 最后 |
| Runtime unit | `delegateEmployee` `onProgress` | 事件 target 正确；顺序 queued→started→assistant/tool→done；compaction 后 generation 增加 |
| Runtime unit | 失败/超时/abort | `failed`/`aborted`；`rpc.close` 和 lock release 仍执行 |
| Runtime unit | 回调抛错 | delegate 最终结果不受影响（callback 异常被吞/记录） |
| Extension unit | TUI widget | `setWidget("rteam-delegate-progress", lines)` 被调用；每个 target 一行；最后 `undefined` 清理 |
| Extension unit | RPC/json/print no-op | `ctx.mode !== "tui"` 时 `setWidget/setStatus` 调用次数 0 |
| Extension unit | 多 target / duplicate | 行数与 target 对应；重复 target 可见 queued/序号；输入顺序稳定 |
| Extension unit | 失败/abort cleanup | `finally` 清空 widget/status；其他并行调用不受影响 |
| CLI/headless | `rteam delegate` | stdout/stderr 与现有结果一致；没有 `extension_ui_request`/进度文本 |
| RPC UI | delegated child `ctx.mode=rpc` | 即使代码路径被调用，也不发 `setWidget`（靠 mode guard） |
| Context isolation | 完整 delegate 后读取 parent session / tool result | 不包含进度文本；`content`/`details` 与改动前一致 |
| TUI manual | 两个 slow target | 两个名字同时出现；一个 target 的 tool/文本更新不影响另一个 |
| TUI manual | 同一 target 二次 delegate | 第二行 queued，第一行运行；一个结束后第二行开始 |
| TUI manual | Escape/abort | 面板清空；最终 tool result 是 aborted/错误 |
| TUI manual | `timeoutSeconds` | 面板清空；最终 error 为 timeout |
| TUI manual | 10+ target / 窄终端 | 不超过 10 行 widget；超长文本被截断/不换行爆炸 |
| TUI manual | compaction/restart | 进度重置到 generation 2；不显示旧文本为当前 |
| TUI manual | 嵌套 delegate | 只显示直接 child 的 `tool: rteam`；无递归面板/无跨 session 泄漏 |

### 5.3 手工 TUI 验收（必须）

当前调查未启动裸 TUI；进入实现后至少验证：

1. `rteam chat` 父会话发出 `delegate`，子员工用 slow fake 或真实长任务；
2. 观察 widget 两个 target 的行、footer 汇总、elapsed 更新；
3. 确认聊天 transcript 没有进度文本（只有最终 tool result）；
4. 按 Escape 中止，确认 widget/footer 清理；
5. 窄终端/宽字符 target 名，确认不溢出；
6. 用 `PI_TUI_WRITE_LOG` 抓取渲染日志，检查没有高频重绘/闪烁（可选）。

---

## 6. 风险与开放问题

### 6.1 高优先级风险

1. **`RpcProcess.onEvent` 异常没有保护**：
   - `src/rpc.ts:705` 直接 `this.onEvent?.(event)`，没有 try/catch；如果进度回调抛错（UI 组件异常、API 变更），可能中断 stdout 事件处理，影响 `promptAndSettle`。
   - 设计上必须让 `onProgress` 永不抛错；最好在 `RpcProcess` 也对 callback 包一层 try/catch，转成 `uiWarnings`。
2. **RPC 模式不是 no-op**：
   - 实测 `setWidget/setStatus` 在 RPC mode 发出 `extension_ui_request`。
   - 必须按 `ctx.mode === "tui"` 守卫，不能按 `ctx.hasUI`。
3. **高频更新**：
   - `message_update` token 级；`setWidget` 每次销毁/重建 Container/Text；不节流会抖动/CPU 高。
   - 回调必须轻量、合并、节流；不要在回调里同步读文件/格式化大文本。
4. **敏感信息泄露**：
   - assistant 文本、tool args、tool result、stderr 都可能含 token/路径/命令；
   - 只显示尾部安全文本，不显示 args/result；redaction 只能 best-effort；
   - 最终完整结果仍由现有 tool result 提供，不要为了“好看”把原文塞进 widget。
5. **宽度/换行**：
   - `Text` 会 wrap；`MAX_WIDGET_LINES` 只限数组项，不限视觉行；
   - 必须自己截断到约 100 字符，去掉换行/制表符/ANSI；否则 10 个 target 可能占满屏幕。
6. **最终结果与进度不一致**：
   - 进度显示的是“最后活动”，不是最终答案；最终 `DelegateResult.text` 才是权威；
   - 面板在 `done` 后清除，避免把中间文本误当最终结果。

### 6.2 中低风险 / 开放问题

1. **nested delegate**：父 TUI 只看到直接 child；child 内部的 delegate 不会递归显示。若要递归，需要跨 RPC 传递进度事件，复杂且容易重复/泄漏；建议明确不支持。
2. **codemode 并行**：多个 `rteam` tool 调用共享一个 TUI；必须用 `toolCallId` 隔离注册表，否则一个调用结束会清掉另一个。需要专门测试。
3. **同 target 重复 delegate**：两行同名；用输入索引或 `#2` 标记，避免混淆；`delegateMany` 当前不拒绝重复 target（`runtime.ts:877-884`）。
4. **compaction 重启**：`runSupervisedPrompt` 可能多次创建 `RpcProcess`；必须用 generation 重置 buffer，并明确“restarting”状态，不能把旧 generation 的文本当成当前进度。
5. **`onUpdate` 的语义**：partial result 不持久化，但它和最终 tool result 共用显示；如果未来使用，要确保 content 不包含敏感信息，且 details 类型与最终一致。
6. **RPC 客户端**：如果未来希望 RPC host 也能显示进度，可选地让 `setWidget` 请求透传；但当前需求明确“RPC/json/headless no-op”，所以 rteam 侧必须 guard，不能把决定权交给 host。
7. **session tail fallback**：若必须支持旧 pi（没有 `onEvent`），tail 只能做“最近已完成消息”，不能做实时；需要明确降级提示，否则用户会以为进度卡住。
8. **主题/颜色**：`ctx.ui.theme` 可用，但不要把带 ANSI 的字符串缓存到状态；本方案建议纯文本，减少主题切换问题。
9. **错误消息**：不要显示完整 `error`（可能含路径/命令）；用 code/短摘要，完整错误在最终结果。

### 6.3 未验证项

- **真实 TUI 视觉**：未启动裸 TUI（约束），只通过源码和 RPC 子协议验证；最终换行/视口/10 行限制需手工验收。
- **真实模型事件**：用 fake pi 验证了 RPC 事件 schema，但未用真实 provider 跑长任务；`message_update` 的 delta 序列由 pi docs + fake 验证。
- **`onUpdate` 是否完全不持久化**：源码显示只更新 tool 组件，未做端到端 session 断言；本方案不依赖它。
- **`RpcProcess.onEvent` 回调异常的实际后果**：源码未捕获；建议实现时补 try/catch 并测试。
- **`setWidget` 对超长/宽字符/ANSI 的具体裁剪**：`Text` 会 wrap；未做视觉测试。
- **`ctx.mode` 在 codemode 嵌套调用中的实际值**：预期仍为父 session 的 `tui`；未运行时验证。
- **真实 `rteam chat` 下 `delegate` 的扩展上下文**：未启动 TUI，未做端到端。

---

## 7. 建议改动文件（若进入实现）

**最小改动：**

- `src/runtime.ts`
  - 新增 `DelegateProgress` 类型和 `TaskRunnerOptions.onProgress`；
  - `delegateEmployee` 包装 `onWait` 发 `queued`；
  - `new RpcProcess` 时传 `onEvent`，实现 event → progress 翻译；
  - 成功/失败/abort 发 `done`/`failed`/`aborted`。
- `src/agent-extension.ts`
  - `RteamToolContext.ui` 增加可选 `setStatus/setWidget`；
  - 增加 `DelegateProgressRegistry`（聚合、渲染、节流、清理）；
  - `execute` 使用 `toolCallId` 创建/结束 registry，`executeAction` 接收 progress 并传给 `delegateMany`；
  - 只在 `ctx.mode === "tui"` 调 UI。
- `src/rpc.ts`（建议）
  - 给 `onEvent` 回调加 try/catch，避免进度回调异常打断 RPC 事件处理；
  - 可把 callback 错误记入 `uiWarnings`。
- `test/fixtures/fake-pi.mjs`
  - 新增 `FAKE_PI_PROGRESS` 事件流；
- `test/agent-extension.test.ts`
  - fake `setWidget/setStatus` 记录、`onProgress` stub、多 target/abort/cleanup/no-op；
- `test/runtime.test.ts`
  - `delegateEmployee` 进度事件、失败/超时/compaction generation；
- `test/rpc.test.ts`
  - `onEvent` 序列、回调异常隔离。

**不需要改：**

- `src/cli.ts`：CLI 没有 extension UI，进度 no-op；
- `src/chat.ts`：TUI 已加载 extension，不需要额外通道；
- `.rteam/`、员工 profile、`../pi` 源码。

---

## 8. 是否足以进入实现

**足够进入实现。**

- UI API 的签名、key/幂等/多行/清理、RPC 边界均已用源码和真实 RPC probe 验证；
- child 事件链路已确认存在且可用，唯一缺口是 `runtime` 未把 `onEvent` 接出来；
- 进度语义、失败/abort/compaction/并行/清理均可设计为纯 display-only；
- 测试缺口明确：fake context 增加 `setWidget/setStatus` 记录、fake pi 增加进度事件即可覆盖大部分自动化；真实 TUI 视觉验收仍需手工完成。

**最大风险**：`RpcProcess.onEvent` 回调未捕获异常 + RPC 模式误调用 UI（必须 `ctx.mode` guard）+ 高频 widget 重绘。实现时先解决这三点，再考虑文本美化。

---

## 9. 合规声明

- 未调用任何 rteam 工具，未反向委派。
- 未修改 `src/`、`dist/`、`.rteam/`、员工 profile、`../pi`；未 commit。
- 所有 pi 命令均使用 `timeout 20–30s`；未启动裸 TUI。
- 实验只在 `/tmp`；未输出任何密钥/token；未读取/打印 `auth.json`。
- 仓库内仅新增本报告 `plan/rteam-delegate-progress-probe-report.md`。
