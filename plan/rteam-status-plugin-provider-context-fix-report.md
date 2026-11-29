# rteam `status` 插件 Provider `CONTEXT` 修复报告

> 状态：**修复完成，全部门禁通过，未 commit。**
> 基线：HEAD `a968c45`。pi 1.7.0、Node 24.16.0。
> 前置调查：`plan/rteam-status-plugin-provider-context-probe-report.md`。

## 1. 结论速览

| 问题 | 结果 |
| --- | --- |
| `percent: null`（compaction 后无 post-compaction usage）显示成 `null%` | ✅ 已修：显示 `-`，JSON 保留 `null` |
| 真实 `0%` 被当成缺失 | ✅ 保持 `0%` |
| 插件模型未声明 `contextWindow` → `CONTEXT` 为 `-` 且无任何提示 | ✅ `-` + 非致命 `model-context-window-missing` warning（stderr + `--json` `contextWarnings`），status 仍 exit 0 |
| `stats.contextUsage` 缺失但 `state.model.contextWindow` 有值 | ✅ 透出 `contextUsage: {contextWindow: W}`，**不伪造** percent |
| 真实 litellm 场景能否显示百分比 | **取决于插件**：插件模型声明 `contextWindow` 时显示真实百分比（实测 `0%`）；未声明时只能 `-` + warning，rteam 不会猜 |

没有触发"立即停止"条件。

## 2. 根因确认（与调查一致，并补充一条否定结论）

1. 操作者 profile 中**没有**真实 litellm 插件（`~/.pi/agent` 仅 `deepseek`，无 `extensions/` 目录，浅层搜索无 `litellm`），因此用真实 pi 1.7 + `/tmp` 最小 `pi.registerProvider` 扩展复现同一形态。
2. `getContextUsage()`（`dist/core/agent-session.js:3615`）：
   - `model.contextWindow ?? 0`；`<= 0` → 返回 `undefined`（RPC 序列化时整个字段消失）。
   - 有 compaction 且其之后没有带 usage 的 assistant → `{tokens: null, contextWindow, percent: null}`。
3. 扩展 provider 路径（`provider-composer.js` 的 `extensionModelFromDefinition`）**不补** `contextWindow` 默认值；`models.json` 路径（`modelFromJson`）会补 128000 —— 这就是"同字段、不同路径、不同行为"的来源。
4. **否定结论（本轮新增验证）**：`get_available_models` RPC 命令确实存在（`rpc-types.d.ts:53`，返回 `Model[]`），但它返回的是**同一批注册表对象**。对缺 `contextWindow` 的插件模型，catalog 里同样没有该字段（实测输出 `contextWindow: "(absent)"`）。因此 catalog **不能**补齐窗口；对 routed/virtual model 去猜哪个 catalog 条目对应 limits model 属于猜测。→ 不使用 catalog，避免多一次 RPC 和错误数据。

## 3. 改动

### 源码

| 文件 | 变更 |
| --- | --- |
| `src/rpc.ts` | 新增 `RpcContextUsage`：`tokens?: number \| null`、`contextWindow?: number`、`percent?: number \| null`；`RpcSessionStats.contextUsage` 改用它，并加注释说明两种"未知"语义（保留 pi 原值，不归一化） |
| `src/runtime.ts` | `ContextUsage` 同步允许 `null`；`EmployeeStatus` 新增 `contextWarnings?: Diagnostic[]`；`getEmployeeStatus()` 新增 context 解析：stats 优先 → `state.model.contextWindow` 兜底（只补窗口）→ 都没有且无 RPC 错误时给 `model-context-window-missing` warning；`stats` 有 usage 但缺窗口时用 state 窗口补齐（不动 tokens/percent） |
| `src/cli.ts` | 新增纯函数 `formatContext(usage)`（仅有限数字输出 `${percent}%`，否则 `-`）；`status` 表使用它；stderr 输出 `contextWarnings` |

关键实现（`src/runtime.ts`）：

```ts
let contextUsage: ContextUsage | undefined = stats?.contextUsage;
const stateWindow = state?.model?.contextWindow;
if (contextUsage === undefined) {
  if (isPositive(stateWindow)) contextUsage = { contextWindow: stateWindow };  // 只补窗口
  else if (error === undefined) contextWarnings.push({ code: "model-context-window-missing", ... });
} else if (!isPositive(stats?.contextUsage?.contextWindow) && isPositive(stateWindow)) {
  contextUsage = { ...contextUsage, contextWindow: stateWindow };              // 不碰 tokens/percent
}
```

```ts
export function formatContext(usage: Pick<ContextUsage, "percent"> | undefined): string {
  const percent = usage?.percent;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "-";
  return `${percent}%`;   // 0 → "0%"
}
```

### 测试

| 文件 | 变更 |
| --- | --- |
| `test/fixtures/fake-pi.mjs` | 新增 `FAKE_PI_CONTEXT_USAGE`（`normal`/`missing`/`null`/`zero`）与 `FAKE_PI_CONTEXT_WINDOW`（数字/`missing`）；`get_state.model.contextWindow` 与 `get_session_stats.contextUsage` 都受其控制 |
| `test/rpc.test.ts` | +2：`null` 契约保留（`tokens/percent` 均为 `null`）；`percent: 0` 保留、`contextUsage` 缺失时不产生字段 |
| `test/runtime.test.ts` | +3：`null` vs `0` 不混淆；state 窗口兜底不产生 percent；无窗口 → 1 条 `model-context-window-missing`，`error` 仍为空 |
| `test/cli-status-context.test.ts`（新增，4 个） | `formatContext` 表（`undefined`/`null`/`NaN`/`Infinity` → `-`，`0` → `0%`）；表格四种单元格（`1.8%`/`0%`/`-`/`-`，断言不含 `null`）；`--json` 三种语义 + 兜底窗口；warning 走 stderr 且 exit 0 |

### 文档

- `README.md`：新增 **`### Context usage (CONTEXT)`** 小节（pi 返回值 → 列显示 → JSON 的三行对照表；`null ≠ 0%`；插件必须声明 `contextWindow`；routed model 只补窗口），修正过期的状态表列说明（补上 `COST`），并在 Known limitations 增加 `CONTEXT` 一条。
- `docs/acceptance.md`：新增 **§15**（自动化表、真实 pi 证据表、4 项 ⏳ pending 手工项、边界）。
- 本报告。

`dist/**` 重新编译（`dist/rpc.*`、`dist/runtime.*`、`dist/cli.*`）。

## 4. 门禁

```
$ npm run typecheck                 -> 无诊断
$ npx tsx --test test/*.test.ts     -> tests 252 | pass 252 | fail 0
$ npm run compile                   -> exit 0
$ npm run check-dist                -> dist/ matches a clean build of src/
$ npm run acceptance                -> PASS
```

测试数 **243 → 252（+9）**。未跑 `npm test`（pretest 会重写已跟踪的 `dist/`）。未 commit。

## 5. 真实 pi 证据（`/tmp/ctx-fix-real`，真实 pi 1.7.0，无网络请求）

最小扩展在员工 `extensions/` 中注册 `litellm`（无 `contextWindow`）与 `litellmwin`（`contextWindow: 200000`），通过 `rteam status`（真实 pi RPC `get_state` + `get_session_stats`）：

```text
NAME     ACTIVE BUSY GEN MODEL                        THINKING CONFIG COST     CONTEXT
nowin    yes    no   1   litellm/litellm-no-window    off      -      $0.0000  -
withwin  yes    no   1   litellmwin/litellm-window    off      -      $0.0000  0%
rteam: warning: The active model (litellm/litellm-no-window) does not declare contextWindow,
so pi cannot report context usage. Add contextWindow (and maxTokens) to the provider's model
definition to see a percentage. [model-context-window-missing]
```

`--json`（`nowin`）：`contextUsage` 缺失、`contextWarnings[0].code = model-context-window-missing`、`error` 为空。
`--json`（`withwin` 空会话）：`{tokens: 0, contextWindow: 200000, percent: 0}`。

compaction 后无 post-compaction assistant usage（真实 pi，`withwin` + 手工构造 session：`user → assistant(usage) → compaction`）：

```
修复前（调查记录）：CONTEXT = null%
修复后：            CONTEXT = -
--json: { tokens: null, contextWindow: 200000, percent: null }   （null 保留，未变 0）
```

## 6. 真实 litellm 场景的回答

- **当前操作者环境里没有真实 litellm 插件**，因此"真实插件是否已经声明 `contextWindow`"无法在本机确认，只能给出条件结论：
  - 若该插件的 `registerProvider(..., { models: [...] })` 里每个 model **有** `contextWindow`（正数），修复后 `rteam status` 会显示真实百分比（已用同形态扩展实测 `0%`；有对话时 pi 会算真实值）。
  - 若**没有**，`CONTEXT` 仍是 `-`，但不再"静默"：stderr 有 `model-context-window-missing`，`status --json` 的 `contextWarnings` 里写明模型名和修法。rteam 不会用 128000 之类的默认值伪造百分比。
- **插件侧最小修改建议**（二选一）：
  1. 在每个 model 定义里补 `contextWindow`（以及 `maxTokens`）。如果上游有 `max_input_tokens` / `context_length` 之类的字段，显式映射，例如：
     ```ts
     pi.registerProvider("litellm", {
       // ...
       models: models.map((m) => ({
         id: m.id,
         name: m.name,
         reasoning: false,
         input: ["text"],
         contextWindow: m.max_input_tokens ?? 128000,   // 用上游真实值，不要硬编码猜测
         maxTokens: m.max_output_tokens ?? 8192,
         cost: { input: m.input_cost ?? 0, output: m.output_cost ?? 0, cacheRead: 0, cacheWrite: 0 },
       })),
     });
     ```
  2. 或改用 `models.json` 配置该 provider：pi 会给缺失的 `contextWindow` 默认 128000。**只有当模型确实是 128K 上下文时才建议这样做**，否则百分比会"能算但算错"。
- 上游可选改进（不属于本任务）：pi 在 `extensionModelFromDefinition` 里对缺 `contextWindow` 的扩展模型给出 warning 或与 `models.json` 一致地补默认值；目前该缺失还会让 `pi --list-models` 在 `formatTokenCount` 处崩溃（`Cannot read properties of undefined (reading 'toString')`），属同一根因的另一个症状。

## 7. 未验证 / 风险

1. **真实 litellm 插件未在本机出现**，只在同形态最小扩展上验证；插件实际字段仍需在插件代码中确认。
2. **真实 TUI**：pi 自身 footer 的 context 显示、真实 compaction 后的 `rteam status` 手工对照，保持 ⏳（acceptance §15.3）。
3. **routed / virtual model**：`state.model.contextWindow` 兜底路径只用 fake-pi 覆盖，未在真实 routed 模型上复现。
4. **`--list-models` 崩溃**是 pi 展示层问题，未修（不属于 rteam）。
5. **百分比精度**沿用 pi 原值（如 `6.1809%`），未做四舍五入；这是既有行为，未改动。
6. **`contextWarnings` 是新字段**（与 `costWarnings` 并列），`--json` 消费者需按需读取；`status` 人类表格列未变。
7. 只在 `error === undefined` 时发 context warning：RPC 整体失败时不再叠加 context 提示（避免噪音），失败原因由 `error` 表达。

## 8. 针对性自检（复核轮）

对已完成的修复逐项复核，结论：**1 项加固、0 项误报**，其余按原样 PASS。

| # | 复核项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1a | `stats.contextUsage` 缺失 + `state.model.contextWindow` 存在时只透出窗口 | **PASS** | `src/runtime.ts:1019`（`contextUsage = { contextWindow: stateWindow }`）；`test/runtime.test.ts` 断言 `"tokens" in` / `"percent" in` 均为 `false`，不是 0 |
| 1b | RPC 失败时不得误报 `model-context-window-missing` | **原本就无误报，已加固 + 回归测试** | 原条件 `error === undefined` 已足够（`Promise.all` 任一拒绝都会置 `error`）；现收紧为 `probeComplete = error === undefined && state !== undefined && state.model !== undefined && stats !== undefined`（`src/runtime.ts:1009-1014`），避免"pi 回了空对象"这类情形下凭空指责模型元数据。新增测试：`get_state` / `get_session_stats` / `both` 三种失败各断言有 `error`、无 `contextWarnings` |
| 2 | `RpcContextUsage` 契约 | **PASS，未改动** | `src/rpc.ts:128-133`：`tokens?: number \| null`、`contextWindow?: number`（**未**放宽为 null，pi 有窗口时始终是数字）、`percent?: number \| null` |
| 3a | `formatContext()` | **PASS** | `src/cli.ts:938-942`：仅 `typeof === "number" && Number.isFinite` 输出 `${percent}%`；`0 → 0%`，`null`/`undefined`/`NaN`/`±Infinity → -`（单测覆盖 7 种输入） |
| 3b | `contextWarnings` 只写 stderr、每条一次 | **已修复**（原实现 `--json` 模式完全不输出 warning） | `src/cli.ts:969-982` 抽出 `writeStatusWarnings()`，人类表格与 `--json` 两条路径各调用一次；测试断言 stderr 中 `model-context-window-missing` 恰好出现 1 次 |
| 3c | `status --json` stdout 纯 JSON | **PASS（新增断言）** | 测试 `JSON.parse(result.stdout)` 成功，且 stdout 中没有任何以 `rteam: warning:` 开头的行（结构化 `code` 字段仍在 JSON 内，属正常数据） |
| 4 | 边界测试 | **已补齐** | 见下表 |
| 5 | README/acceptance 说明 | **已补强** | `README.md:776-783`：明确不套用 `models.json` 的 128000 默认值、不跨模型借窗口、不从 `tokens.total` 反推百分比；`docs/acceptance.md:1142-1154` 同步列出同样四条"rteam 不会做"的行为 |

### 8.1 新增/强化的测试

| 文件 | 用例 | 断言 |
| --- | --- | --- |
| `test/runtime.test.ts` | `state` 有窗口、`stats` 无 `contextUsage`（强化） | `deepEqual({contextWindow: 200000})` **且** `"tokens" in`/`"percent" in` 为 `false` |
| `test/runtime.test.ts` | RPC 探测失败（新增，3 种模式） | `error` 匹配 `pi RPC command ".+" failed`；`contextUsage` 缺失；`contextWarnings` 缺失 |
| `test/cli-status-context.test.ts` | `--json` 纯净 + warning 一次（新增） | `JSON.parse(stdout)` 成功；stderr 计数 `=== 1`；stdout 无 `rteam: warning:` 行 |
| `test/cli-status-context.test.ts` | RPC 失败（新增，2 种模式） | JSON 有 `error`，无 `contextUsage`/`contextWarnings`，stderr 无该 warning |
| `test/fixtures/fake-pi.mjs` | 新增 `FAKE_PI_RPC_FAIL=get_state\|get_session_stats\|both` | `respond(command, false, ...)` 触发 rteam 的 `RPC_COMMAND_FAILED` 路径 |

### 8.2 门禁（复核轮，两次连续）

```
$ npm run typecheck                 -> 无诊断
$ npx tsx --test test/*.test.ts     -> tests 255 | pass 255 | fail 0
$ npm run compile                   -> exit 0
$ npm run check-dist                -> dist/ matches a clean build of src/
$ npm run acceptance (run 1)        -> tests 255 | pass 255 | acceptance: PASS
$ npm run acceptance (run 2)        -> tests 255 | pass 255 | acceptance: PASS
```

测试数 **252 → 255（+3 用例，+2 断言强化）**。

> 过程中有一次 `npm run acceptance` 里 `test/parallel-delegate.test.ts` 的计时断言
> （`elapsed < 2300ms`，实际 2778ms）在整包并行执行时失败；该文件单独运行连续两次
> 均通过，属既有的负载敏感计时断言。为降低争用，本轮把新 CLI 测试从"每个用例各建
> 一个 workspace"改为"整个文件共享一个 workspace"，其后两次 `acceptance` 均全绿。

### 8.3 复核轮结论

- **没有发现误报**：RPC 失败路径原本就因为 `error` 判断而不会发 `model-context-window-missing`；本轮把它收紧成显式 `probeComplete` 并加了回归测试，防止未来改动把"探测失败"重新误判为"模型缺字段"。
- **发现并修复一处真实缺陷**：`--json` 模式下 `contextWarnings` 完全不出现在 stderr（人类模式才输出），与"只写 stderr 且每条输出一次"不一致；现已两种模式一致。
- `RpcContextUsage.contextWindow` 保持 `number`，未放宽。
