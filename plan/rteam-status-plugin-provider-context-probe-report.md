# rteam status 插件 Provider CONTEXT 显示 `-` 调查

> 工作区：`/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam`
> HEAD：`a968c45`
> pi：1.7.0（`~/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent`）
> 只读调查；未修改 `src/`、`dist/`、`.rteam/`、`../pi`，未 commit。
> 实验产物：`/tmp/rteam-context-probe/`、`/tmp/rteam-context-ws-*`、`/tmp/rteam-context-ws-window-*`。

---

## 1. 结论先行

### 1.1 主根因（插件 Provider 的模型没有 `contextWindow`）

**一句话：插件的 `registerProvider(..., { models: [...] })` 走 pi 的 `extensionModelFromDefinition()`，这条路径不像 `models.json` 的 `modelFromJson()` 那样补默认 `contextWindow`；模型缺少该字段时，pi 的 `getContextUsage()` 把 `undefined` 当 0 并返回 `undefined`，`get_session_stats` 省略 `contextUsage`，rteam 也省略，CLI 最后显示 `-`。**

精确链路：

1. 扩展调用 `pi.registerProvider("litellm", { models: [{ id, ... }] })`，模型定义没有 `contextWindow`。
2. pi 注册/合成 provider 时走 `applyExtension()`：
   - `dist/core/provider-composer.js:189-196` → `config.models.map(extensionModelFromDefinition)`
   - `dist/core/provider-composer.js:133-150` → `return { ...definition, api, provider, baseUrl, headers: undefined }`
   - **没有** `contextWindow` 默认值，模型对象上该字段就是 `undefined`。
3. 对比 `models.json` 路径：
   - `dist/core/provider-composer.js:84-116` → `modelFromJson()`
   - `:110` 明确 `contextWindow: definition.contextWindow ?? 128000`
   - 所以同样的省略字段，写在 `models.json` 里会得到 128000，写在扩展 `registerProvider` 的 models 里不会。
4. `get_state` 返回 `model: session.model`（`dist/modes/rpc/rpc-mode.js:365-380`）；session.model 就是上面的对象，`contextWindow` 缺失。
5. `get_session_stats` 调用 `getContextUsage()`（`dist/modes/rpc/rpc-mode.js:486-488`）：
   - `dist/core/agent-session.js:3615-3621`：
     ```js
     const model = this._limitsModel();
     if (!model) return undefined;
     const contextWindow = model.contextWindow ?? 0;
     if (contextWindow <= 0) return undefined;
     ```
   - `contextWindow` 缺失/为 0 → 整个 `contextUsage` 为 `undefined`。
6. RPC 响应序列化时省略 `contextUsage`；rteam 的 `getEmployeeStatus()` 只复制已定义字段：
   - `src/runtime.ts:1013`：`...(stats?.contextUsage === undefined ? {} : { contextUsage: stats.contextUsage })`
   - 因此 `EmployeeStatus.contextUsage` 也为 `undefined`。
7. CLI：
   - `src/cli.ts:972`：`status.contextUsage?.percent === undefined ? "-" : ...`
   - 于是 CONTEXT 列显示 `-`。

**这不是 rteam 把 `contextWindow` 丢掉了；在这个场景下，pi 的模型对象本身就没有这个字段，rteam 无从计算百分比。**

### 1.2 第二种情况（有 `contextWindow`，但 compaction 后 usage 未知）

**`-` 之外还有一个真实的 rteam 显示 bug：pi 在 compaction 后若没有 post-compaction assistant usage，会返回 `{ tokens: null, contextWindow, percent: null }`；rteam CLI 只判断 `=== undefined`，所以会显示 `null%`。**

- pi 逻辑：`dist/core/agent-session.js:3622-3640`。
- rteam 复制该对象：`src/runtime.ts:1013`。
- CLI 判断：`src/cli.ts:972`。
- 实测：`null%`（见 §3.3），不是 `-`，也不是真实百分比。
- 这说明“未知 usage”与“真实 0%”必须区分：`0%` 是有效值，`null%` 是错误展示。

### 1.3 修复方向（推荐）

**rteam 侧先做兼容与展示修复；要真正显示上下文大小，必须让插件模型提供 `contextWindow`，或在 pi 侧为扩展 provider 补默认/校验。**

- rteam 兼容（最小）：
  1. `ContextUsage`/`RpcSessionStats.contextUsage` 允许 `tokens`、`percent` 为 `null`。
  2. `EmployeeStatus` 增加/透出 `contextWindow`，来源优先 `stats.contextUsage.contextWindow`；若 stats 缺失但 `state.model.contextWindow` 是正数，则作为元数据透出（不伪造百分比）。
  3. CLI 的 `formatContext()`：只有 `Number.isFinite(percent)` 时才显示 `${percent}%`；`percent === null` 或缺失显示 `-`（或 `?`，见 §4.3）。
  4. 当 active model 缺少 `contextWindow` 且 stats 无 contextUsage 时，增加非致命 warning（如 `model-context-window-missing`），提示插件模型元数据不完整；不要把 warning 变成 status 失败。
- 真正的上下文大小（根修）：
  - 在 litellm 插件注册的每个 model 上加真实 `contextWindow`（例如从上游 `max_input_tokens` 映射），同时补 `maxTokens`。
  - 或者改用 `models.json` 配置；pi 会给缺失的 `contextWindow` 默认 128000，但这只是默认值，可能不等于 litellm 模型的真实窗口，不能当作精确值。
  - 可选的上游改进：pi 对扩展 provider 缺少 `contextWindow` 时给出 warning/校验，或和 `models.json` 一样补默认值；这属于 pi/插件修复，不是 rteam 能独立完成的。

**不要**用 `stats.tokens.total` 反推 `percent`。`tokens.total` 是整段 session 的累计 usage，不是当前 context；用它算百分比会得到错误结果。

---

## 2. 复现与证据

### 2.1 环境说明（重要）

当前操作者 profile 中没有找到真实的 litellm 插件：

- `~/.pi/agent/models.json` 只有 `deepseek` provider；`models-store.json` 也只有 `deepseek`。
- `~/.pi/agent/extensions/` 不存在。
- 在 `~/.pi` 与用户目录浅层搜索 `litellm` 无结果。
- 因此本次用**真实 pi 1.7 RPC** + `/tmp` 中最小扩展复现“插件 Provider 的模型缺少 contextWindow”，而不是猜测真实 litellm 插件的实现。

### 2.2 构造的对照

`/tmp/rteam-context-probe/`：

| 场景 | agentDir / 配置 | 模型定义 |
|---|---|---|
| 插件 Provider，缺 `contextWindow` | `agent-ext`，扩展 `pi.registerProvider("litellm", ...)` | `models:[{id:"litellm-no-window", ...}]`，无 `contextWindow` |
| 插件 Provider，有 `contextWindow` | `agent-ext`，扩展 `pi.registerProvider("litellmwin", ...)` | `contextWindow: 200000, maxTokens: 8192` |
| `models.json`，缺 `contextWindow` | `agent-models/models.json` | 自定义 provider，无 `contextWindow` |
| 内置 provider 对照 | 当前 repo 真实员工 | `deepseek/deepseek-flash`，`contextWindow: 1000000` |

扩展只使用占位 `baseUrl` 和 `apiKey: "probe-not-a-secret"`；没有发起模型请求，没有读取或输出真实凭据。

### 2.3 真实 pi RPC 结果

脚本：`/tmp/rteam-context-probe/probe.mjs`（`pi --mode rpc -na --agent-dir ... --no-session --offline --model ...`，20s timeout）。

**A. 插件 Provider，缺 `contextWindow`：**

```json
{
  "label": "legacy-no-window",
  "model": {
    "provider": "litellm",
    "id": "litellm-no-window",
    "name": "LiteLLM No Window",
    "api": "openai-completions"
  },
  "tokens": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0 }
}
```

- `model.contextWindow` **不存在**（JSON 中没有该键）。
- `contextUsage` **完全不存在**（不是 `null`，是响应里没有这个字段）。
- `tokens` 正常。

**B. 插件 Provider，显式 `contextWindow: 200000`：**

```json
{
  "label": "legacy-with-window",
  "model": {
    "provider": "litellmwin",
    "id": "litellm-window",
    "contextWindow": 200000,
    "maxTokens": 8192
  },
  "contextUsage": { "tokens": 0, "contextWindow": 200000, "percent": 0 },
  "tokens": { "total": 0 }
}
```

- 有字段时 `getContextUsage()` 正常返回，空会话是真实 `0%`。

**C. `models.json` 自定义 provider，缺 `contextWindow`：**

```json
{
  "label": "models-json-default",
  "model": {
    "provider": "litellmjson",
    "id": "litellm-json-no-window",
    "contextWindow": 128000,
    "maxTokens": 16384
  },
  "contextUsage": { "tokens": 0, "contextWindow": 128000, "percent": 0 }
}
```

- 证明差异来自 **扩展 provider 路径**，不是“所有自定义 provider 都不补默认值”。

**D. pi `--list-models` 的旁证：**

```bash
pi --agent-dir /tmp/rteam-context-probe/agent-ext --offline --list-models litellm
```

输出在 `formatTokenCount` 处崩溃：

```text
TypeError: Cannot read properties of undefined (reading 'toString')
    at formatTokenCount (...)
```

这也说明该扩展模型对象缺少 `contextWindow`；该崩溃是 pi 的展示问题，不是 rteam 的根因，但可作为字段缺失的独立证据。

### 2.4 rteam `getEmployeeStatus()` / CLI 实测

#### 2.4.1 插件 Provider 缺 `contextWindow`

`/tmp/rteam-context-probe/status-probe.mts` 创建临时 workspace，员工 `alice` 使用真实 pi + 上述扩展：

```json
{
  "target": "alice",
  "model": "litellm/litellm-no-window",
  "configuredModel": "litellm/litellm-no-window",
  "tokens": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0 },
  "uiWarnings": []
}
```

- `contextUsage` 字段缺失（不是 `{percent:...}`）。
- `error` 缺失，`uiWarnings` 空；rteam 不认为这是错误。
- 实际 CLI 表格：

```text
NAME	ACTIVE	BUSY	GEN	MODEL	THINKING	CONFIG	COST	CONTEXT	ACTIVITY
alice	yes	no	1	litellm/litellm-no-window	off	-	$0.0000	-	...
```

`--json` 同样没有 `contextUsage`，与上述对象一致。

#### 2.4.2 内置 deepseek 对照

当前真实员工：

```text
NAME	ACTIVE	BUSY	GEN	MODEL	THINKING	CONFIG	COST	CONTEXT	ACTIVITY
planner	yes	yes	5	deepseek/deepseek-flash	max	-	$2.2018	6.1809%	...
```

`status --json` 中：

```json
{
  "model": "deepseek/deepseek-flash",
  "contextUsage": { "tokens": 61809, "contextWindow": 1000000, "percent": 6.1809 }
}
```

对照成立：同一 rteam/CLI，仅模型对象不同。

#### 2.4.3 `contextWindow` 存在 + compaction 后无 post-compaction usage

`/tmp/rteam-context-probe/status-window-probe.mts` 创建员工 `bob`，扩展模型 `contextWindow: 200000`，session 为：

```text
session header
user u1
assistant a1 (has usage)
compaction c1
```

即最后一次 compaction 之后没有新的 assistant usage。

`status bob --json`：

```json
{
  "model": "litellmwin/litellm-window",
  "contextUsage": {
    "tokens": null,
    "contextWindow": 200000,
    "percent": null
  }
}
```

实际表格：

```text
NAME	ACTIVE	BUSY	GEN	MODEL	THINKING	CONFIG	COST	CONTEXT	ACTIVITY
bob	yes	no	1	litellmwin/litellm-window	off	-	$0.0000	null%	...
```

**确认 bug：未知 usage 被显示为 `null%`。** 这是独立于 provider 的 rteam 展示缺陷；内置 provider 在同样 compaction 状态下也会得到 `null`。

---

## 3. 数据流逐层定位

| 层 | 代码/证据 | 缺字段时的行为 | 谁的责任 |
|---|---|---|---|
| 插件 provider 注册 | `dist/core/provider-composer.js:189-196` `applyExtension()`；`:133-150` `extensionModelFromDefinition()` | 直接展开 definition，不补 `contextWindow` | 插件模型定义 / pi 合成逻辑 |
| `models.json` 对照 | `dist/core/provider-composer.js:84-116` `modelFromJson()`，`:110` | `definition.contextWindow ?? 128000` | pi 对 JSON 路径有默认值 |
| session model | `dist/modes/rpc/rpc-mode.js:365-380` | `model: session.model`，原样暴露 | pi |
| `getContextUsage` | `dist/core/agent-session.js:3615-3621` | `contextWindow ?? 0 <= 0` → `undefined` | pi |
| `get_session_stats` | `dist/modes/rpc/rpc-mode.js:486-488` | 返回对象里 `contextUsage: undefined`；JSON 序列化省略 | pi |
| rteam RPC 类型 | `src/rpc.ts:99-121` | `contextUsage?` 可选；`percent?: number` 但 pi 可给 `null` | rteam 类型过窄 |
| rteam 状态聚合 | `src/runtime.ts:955-967` 获取 state+stats；`:1013` 只复制已定义 contextUsage | 缺失 → `EmployeeStatus.contextUsage` 缺失 | rteam 未做 fallback/诊断 |
| CLI 展示 | `src/cli.ts:972` | `percent === undefined` → `-`；`percent === null` → `null%` | rteam 展示判断不完整 |

### 3.1 为什么 `state.model.contextWindow` 不是默认可用

- 有 `contextWindow` 时：`get_state.model.contextWindow` 存在（实测 200000）。
- 缺 `contextWindow` 时：`get_state.model` 里也没有该字段（实测无键）。
- 所以“读取 `state.model.contextWindow`”只能解决“pi 有字段但 stats 缺失”的少数情况；**不能修复插件模型本身没声明窗口的主场景**。

### 3.2 `stats.contextUsage` 与 `state.model.contextWindow` 的优先级

- **计算百分比必须用 `stats.contextUsage`**：`percent` 是 pi 用 `_limitsModel()`（可能是 routed/physical model）和当前 projection 算出的值；`state.model` 是 session model，虚拟模型/路由场景下不一定等于实际 limits model。
- `state.model.contextWindow` 只适合作为**元数据 fallback**（例如 stats 调用失败时显示窗口大小），不应替代 `stats.contextUsage.percent`。
- 不需要在 RPC 启动时额外解析模型 catalog：`get_available_models` 返回的是同一批 model 对象；插件缺字段时 catalog 也缺，无法补出真实窗口，反而增加一次 RPC 和延迟。

### 3.3 未知 vs 0 vs 真实百分比

| 情况 | pi 返回 | 当前 rteam 显示 | 期望 |
|---|---|---|---|
| 正常有 usage | `{tokens:N, contextWindow:W, percent:P}` | `P%` | `P%` |
| 空会话/真实 0 | `{tokens:0, contextWindow:W, percent:0}` | `0%` | `0%`（不要显示 `-`） |
| compaction 后无 post-usage | `{tokens:null, contextWindow:W, percent:null}` | **`null%`（bug）** | `-` 或 `?`（未知） |
| 模型缺 `contextWindow` | 无 `contextUsage` | `-` | `-` + warning/JSON 元数据；只有插件补字段才能出现百分比 |

---

## 4. 修复建议（不在本任务实施）

### 4.1 rteam 最小兼容补丁

**文件：`src/rpc.ts`、`src/runtime.ts`、`src/cli.ts`（以及对应测试）**

1. 类型修正：
   ```ts
   contextUsage?: {
     tokens?: number | null;
     contextWindow?: number;
     percent?: number | null;
   };
   ```
   `ContextUsage` 同样允许 `null`。这是对 pi 实际 RPC 契约的匹配。

2. `getEmployeeStatus()`：
   - 继续以 `stats.contextUsage` 为主。
   - 若 `stats.contextUsage` 缺失，且 `state.model?.contextWindow` 是 `>0` 的数字，可透出：
     ```ts
     contextUsage: { contextWindow: state.model.contextWindow }
     ```
     但这只提供窗口元数据，**不生成 percent**。
   - 若 active model 既无 `contextWindow` 也无 `contextUsage`，追加非致命 warning（例如 `model-context-window-missing`），说明插件 provider 的模型元数据不完整；不要覆盖 `error`，不要让 status 失败。
   - 可选：新增 `contextWindow?: number` 顶层字段，避免让消费者误以为 `contextUsage` 一定含 percent。

3. CLI 增加纯函数：
   ```ts
   function formatContext(usage: ContextUsage | undefined): string {
     if (!usage) return "-";
     if (usage.percent === null || usage.percent === undefined) return "-";
     if (!Number.isFinite(usage.percent)) return "-";
     return `${usage.percent}%`;
   }
   ```
   这样可以同时修复 `null%` 和缺失场景。是否把 compaction 未知显示为 `?`/`unknown` 是产品选择；如果保持表格紧凑，`-` 最一致。

4. `--json` 契约：
   - 建议保留 pi 的 `null` 原值（区分“未知”与 0），不要归一化成 0。
   - 若增加 warning/`contextWindow`，写入 `--json`，方便脚本消费。

### 4.2 真正的上下文大小（根修）

二选一：

- **推荐：修插件配置**。在 litellm 扩展的每个 model 定义中补真实 `contextWindow`（和 `maxTokens`）；如果上游返回 `max_input_tokens`/`context_length`，做显式映射。这样 `getContextUsage()`、compaction、TUI、rteam status 全部恢复。
- **或改用 `models.json`**：pi 会给缺失字段默认 128000；但 128000 只是默认，可能不等于 litellm 的真实窗口，状态会显示一个“能算但可能错误”的百分比。仅适合确认模型确实 128K 的场景。

可选 pi 上游改进（不在本任务范围）：
- 扩展 provider 模型缺 `contextWindow` 时 warning/校验；
- 或与 `models.json` 一致补默认值。
- 不应由 rteam 自己发明 128000 默认值；那会把“未知”伪装成“精确”。

### 4.3 CLI 语义建议

| 值 | 展示 |
|---|---|
| `percent` 是有限数字（包括 0） | `0%` / `6.1809%` |
| `percent === null`（compaction 后未知） | `-`（或统一 `?`） |
| `contextUsage` 缺失（插件模型无窗口） | `-`；stderr warning + `--json` 诊断 |
| `contextWindow` 有值但 usage 未知 | 表格仍 `-`；`--json` 至少能看到 `contextWindow` |

不建议把 `contextWindow` 直接塞进 CONTEXT 列（例如 `200K`），因为该列当前语义是“上下文使用百分比”，混入大小会破坏脚本/用户预期；若要显示大小，应新增列或明确格式 `? / 200K`。

---

## 5. 测试矩阵

### 5.1 单元/RPC

| 测试 | 输入 | 断言 |
|---|---|---|
| `rpc.test.ts` null contract | fake-pi `contextUsage: {tokens:null,contextWindow:1000,percent:null}` | `getSessionStats()` 保留 null；不抛错 |
| `runtime.test.ts` missing contextUsage | fake-pi state model 无 `contextWindow`，stats 无 `contextUsage` | `status.contextUsage` 缺失；`status.error` 缺失；有 `model-context-window-missing` warning（若实现） |
| `runtime.test.ts` state fallback | state model `contextWindow:200000`，stats 无 `contextUsage` | `contextUsage.contextWindow === 200000`；`percent` 缺失；不伪造 percent |
| `runtime.test.ts` zero | stats `{tokens:0,contextWindow:1000,percent:0}` | 保留 0，不被当成缺失 |
| `runtime.test.ts` compaction null | stats `{tokens:null,contextWindow:1000,percent:null}` | 保留 null；JSON 不把 null 变 0 |

### 5.2 CLI

| 测试 | 输入 | 断言 |
|---|---|---|
| `cli-*.test.ts` 正常 | fake stats percent 1.8 | CONTEXT `1.8%` |
| 真实 0 | percent 0 | CONTEXT `0%` |
| compaction 未知 | percent null | CONTEXT `-`，且不是 `null%` |
| 缺失 | contextUsage 缺失 | CONTEXT `-`；stderr 有 warning（若实现） |
| `--json` | 上述四种 | JSON 中 null/0/缺失语义保持，不互相混淆 |

### 5.3 真实 pi 集成（可选，不放入默认单测）

- 用 `/tmp` 最小扩展注册 litellm provider（无 `contextWindow`），`get_state` 无字段、`get_session_stats` 无 `contextUsage`。
- 同一扩展补 `contextWindow: 200000` 后，`contextUsage.percent` 恢复。
- 已是本次实验；如果需要固化，建议放到手工 smoke，而不是 repo 单测（避免依赖外部 pi）。

---

## 6. 仍未验证 / 风险

1. **没有找到真实 litellm 插件源码**：当前操作者 profile 只有 deepseek；本次复现是“同样形态的最小扩展”。真实插件是否使用 legacy `registerProvider`、是否已有 `contextWindow` 映射、是否用 native provider，需要在插件代码中确认。核心数据流已用真实 pi 验证。
2. **未测试 native provider 路径**：`pi.registerNativeProvider(provider)` 直接提供完整 Provider 对象；源码上模型对象原样进入 session，缺字段同样会失败，但本次没有运行时复现。
3. **未实际向 litellm 发请求**：所有实验用占位 baseUrl、`--offline`，不验证真实流式/usage；本问题只涉及模型元数据，不影响结论。
4. **未修改 pi**：如果最终需要在 pi 侧补默认值/校验，需要单独评估兼容性。
5. **`--list-models` 崩溃**：这是 pi 展示层对缺失 `contextWindow` 的另一个症状；不应由 rteam 修复。
6. **模型默认 128000 的风险**：`models.json` 路径会给缺失字段 128000；如果 litellm 模型真实窗口不同，会显示错误百分比。不要把“有数字”误当成“准确”。
7. **rteam 的 `ContextUsage` 类型目前不允许 null**：实现时必须先改类型，否则 `percent === null` 分支在 TS 下会被认为不可达/类型错误；建议把 `tokens`/`percent` 改为 `number | null`。
8. **未提交**：本报告是唯一新增文件。

---

## 7. 建议改动文件与证据充分性

### 建议改动文件（若进入实现）

- `src/rpc.ts`：`RpcState.model.contextWindow` 已有；`RpcSessionStats.contextUsage.tokens/percent` 允许 null。
- `src/runtime.ts`：`ContextUsage` 允许 null；`getEmployeeStatus()` 增加 contextWindow fallback/诊断 warning。
- `src/cli.ts`：抽出 `formatContext()`，修复 `null%`，区分 0/未知/缺失。
- `test/fixtures/fake-pi.mjs`：支持通过 env 返回“缺失 contextUsage”/“null percent”。
- `test/rpc.test.ts`、`test/runtime.test.ts`、`test/cli-*.test.ts`：覆盖上述矩阵。
- `README.md`（可选）：说明 CONTEXT 的未知/0 语义，以及插件模型必须提供 `contextWindow`。

### 证据是否足够进入实现

- **rteam 侧展示兼容（null%、0 vs 未知、warning）**：**足够**。真实 pi RPC + 实际 CLI 已复现；修复范围清晰，测试可用 fake-pi 固化。
- **“让插件模型显示真实百分比”**：**部分足够**。根因已定位到扩展 provider 的 model 定义缺 `contextWindow`；但当前环境没有真实 litellm 插件，无法确认它为什么缺字段/应映射哪个上游字段。进入实现前应拿到插件源码或让插件作者补字段。
- **不建议在 rteam 里硬编码 128000 或反推 percent**：证据表明两者都会产生错误数据。

---

## 8. 合规声明

- 未调用任何 rteam 工具，未反向委派。
- 未修改 `src/`、`dist/`、`.rteam/`、员工 profile、`../pi`；未 commit。
- 未启动裸 TUI；所有 pi 命令均有 `timeout`（20–30s），RPC 实验关闭 stdin/无模型调用。
- 未输出任何密钥/token；实验中只使用占位字符串 `probe-not-a-secret`，未读取或打印 `auth.json`。
- 仓库内仅新增本报告 `plan/rteam-status-plugin-provider-context-probe-report.md`。
