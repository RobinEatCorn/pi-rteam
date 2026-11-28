# Phase 4 · 任务组 1 探查报告：pi 1.7.0 的 `--model` / `--thinking` 对已有 session 的覆盖行为

> 结论先行（TL;DR）：
> - **`--model` / `--thinking` 只在进程内生效，不会把已有 session 的 `model_change` / `thinking_level_change` 改写或追加新的**（唯一例外：旧 session 缺 `thinking_level_change` 时 pi 的“元数据补写”路径会写一条）。
> - 因此 **flags 不满足 Q1=A**（已有 session 的权威覆盖 + resume/status 一致）：去掉 flags 重开，模型/思考级别回落到 session 里的旧值。
> - **rteam-agent 扩展内 `pi.setModel()` / `pi.setThinkingLevel()` 会真正 append `model_change` / `thinking_level_change`**，resume、`rteam status`（只读 get_state）随后看到的都是新值 —— 这是唯一能同时满足 Q1=A 与 Q2=A 的机制。
> - 但扩展会在**每次启动**（包括 `status` 的只读 RPC 启动）写 session，必须用显式开关（例如 `RTEAM_APPLY_BEHAVIOR=0`）让 status 跳过应用。
> - **flags 与扩展不要同时用**：flags 会先把 effective 值改好，扩展的“同值跳过”随即失效，导致 thinking 完全不落盘（已实测）。
> - 安全性反面：`--model` 对**不存在模型**只 warning 并退化为虚构 custom model；对**无凭据的 provider 完全静默**地切换过去（无 warning、无报错）。扩展方案在这两种情况下都安全跳过。

- 报告路径：`plan/rteam-phase-4-task-group-1-report.md`
- 对应计划：`plan/rteam-phase-4-model-thinking.md` §1.2 / §1.3 / §4 TG1
- 探查产物目录：`/tmp/rteam-phase4-probe/`（未写入 `.rteam/`、未改 `src/**`、`test/**`、`dist/**`、未 commit）

---

## 1. 环境与方法

| 项 | 值 |
| --- | --- |
| OS | Linux 6.18.58.1-microsoft-standard-WSL2 (x86_64) |
| Node | v24.16.0（npm 11.13.0） |
| pi | `pi --version` → **1.7.0**（`/home/robineatcorn/.local/bin/pi`，rteam 通过 shell 调用，非 node_modules 依赖） |
| rteam | 仓库 `package.json` version 0.1.0（本报告只做探查，未改动） |
| 临时 agentDir | `/tmp/rteam-phase4-probe/agent/`：`auth.json`、`models.json` 为 symlink 到 `~/.pi/agent/`，`settings.json` 为副本 |
| 临时 session | `/tmp/rteam-phase4-probe/sessions/*.jsonl`（全部为副本） |
| 工作目录 | `/tmp/rteam-phase4-probe/work/`，`PI_CODING_AGENT_DIR=/tmp/rteam-phase4-probe/agent` |
| 模型/凭据 | 唯一已认证 provider：`deepseek`。可用模型见 §2 |

### 1.1 探查夹具（fixtures）

| 文件 | 内容 | sha256 前缀 | branch 末尾 selection |
| --- | --- | --- | --- |
| `sessions/gen-0001.base.jsonl` | 真实员工 `gen-0001.jsonl` 的 50 条快照（9 条 message 链 + 2 组 model/thinking 记录），**基准** | `d5706ff86990dd60` | `deepseek/deepseek-flash` / `high` |
| `sessions/gen-0001.pristine.jsonl` | 上述快照再经扩展用例（K）覆盖后：52 条 | `9537b047e751700d` | `deepseek/deepseek-v4-pro` / `low` |
| `sessions/gen-0002/0003.jsonl` | 自 base 手工构造：**有消息、但无任何 `thinking_level_change`** 的“旧 session” | `9a5d80a44ac2ceb7` | `deepseek/deepseek-flash` / — |
| `sessions/gen-0006/0007.jsonl` | 自 base 构造：**有消息、既无 `model_change` 也无 `thinking_level_change`** | `34851da29f478558` | — / — |

> 说明：`gen-0001.jsonl` 是**当前 engineer 的活跃 session**，探查期间它自身也在增长；因此所有用例都在副本上跑，且 `gen-0001.base.jsonl` 的 sha 与首次拷贝完全一致（可复现）。

### 1.2 探针

- `probe.mjs`：以 `pi --mode rpc -na --agent-dir <tmp> --session <copy> --tools read [extra flags…]` 启动，**只发 `get_state` / `get_session_stats`，不 `prompt`**，随后关闭 stdin 退出。全程 `timeout 30s/60s` 包裹，无 TUI、无真实模型请求。
- `case.py`：对 session 副本做前后 sha256 + 条目级 diff + branch 末尾 selection 对比 + effective state 记录。
- 扩展原型 `ext/behavior.ts`：`pi.on("session_start")` 里读 `PROBE_MODEL` / `PROBE_THINKING`，用 `ctx.modelRegistry.find(provider, id)` + `ctx.modelRegistry.getAvailable()` 解析，`pi.setModel()` / `pi.setThinkingLevel()` 应用；`PROBE_FORCE=1` 时不做“同值跳过”。

### 1.3 代码依据（`../pi` 源码）

| 位置 | 关键事实 |
| --- | --- |
| `cli/args.ts:211-221` | `--thinking` 非法值 → push **warning**（不是 error），`result.thinking` 保持 undefined |
| `cli/args.ts:161-162` | `--model` 原样接收字符串，无语法校验 |
| `main.ts:524-568` | `resolveCliModel()` → `options.model`；`--thinking` 覆盖一切（含 `model:level` 简写）；警告/错误走 diagnostics |
| `main.ts:925-939` | 所有 mode（text/json/rpc/interactive）共用同一 `createRuntime`/`buildSessionOptions`，`interactive`/`rpc` 只在之后的 dispatch 分叉 |
| `core/sdk.ts:210-278` | 已有 session：`options.model` 优先于 session 记录；`options.thinkingLevel` 优先于 `thinking_level_change`；最后 `clampThinkingLevel(model, level)` |
| `core/sdk.ts:441-453` | **持久化只发生在**：① 已有 session 且**缺** `thinking_level_change` → 补写一条（用 effective level）；② 新 session → 写 `model_change` + `thinking_level_change`。**已有 session 的 `--model` 永不写 `model_change`** |
| `core/agent-session.ts:2659-2685` | `session.setModel()`：校验 auth（失败 throw/返回 false）→ **总是** `appendModelChange()` → 再 `setThinkingLevel()` |
| `core/agent-session.ts:2786-2809` | `setThinkingLevel()`：clamp 后**仅当值变化**才 `appendThinkingLevelChange()` |
| `core/model-resolver.ts:438-523` | `resolveCliModel`：fuzzy 命中失败 → 用 `buildFallbackModel` 造 custom model + `warning`（不报错）；跨 provider 歧义 → **error**；provider 未知 → **error** |
| `modes/rpc/rpc-mode.ts:326-345` + `core/agent-session.ts:3428-3453` | RPC 启动时 `await session.bindExtensions(...)`，其中 `await emit(session_start)`，**之后**才进入命令循环 → 扩展的写入在第一个 `get_state` 之前完成，无竞态 |

### 1.4 本机模型能力（实测 `get_state` / `models.json`）

| 模型 | reasoning | thinkingLevelMap | 实际支持级别（`getSupportedThinkingLevels`） |
| --- | --- | --- | --- |
| `deepseek/deepseek-flash` | true | `{minimal:null, low:"low", medium:null, high:"high", max:"max"}` | `off, low, high, max` |
| `deepseek/deepseek-v4-pro` | true | `null` | `off, minimal, low, medium, high` |

> 只有 `deepseek` 一个已认证 provider；`models.json` 内自定义模型只有 `deepseek-v4-pro` / `deepseek-v4-flash`，`deepseek-flash` 来自内置 catalog。**没有第二个 provider 可用于“跨 provider 歧义”实测**（见 §6 未实测项）。

---

## 2. 用例矩阵（真实 pi 1.7.0，已有 session）

`effective` = RPC `get_state.model / thinkingLevel`；`JSONL` = 该次运行前后 session 文件的条目级差异；`重开` = 去掉所有 flags 再启动后的值。

### 2.1 A–J：基准夹具（leaf = `deepseek-flash` / `high`）

| # | 命令（额外 flags） | effective | JSONL 新增 | sha 变化 | 去掉 flags 重开 |
| --- | --- | --- | --- | --- | --- |
| A | `--model deepseek/deepseek-v4-pro` | `deepseek-v4-pro` / `high` | **无** | 不变 | `deepseek-flash` / `high`（旧值） |
| B | `--thinking low` | `deepseek-flash` / `low` | **无** | 不变 | `deepseek-flash` / `high`（旧值） |
| C | `--model deepseek/deepseek-v4-pro --thinking low` | `deepseek-v4-pro` / `low` | **无** | 不变 | `deepseek-flash` / `high`（旧值） |
| D | 无 flags（模拟 status） | `deepseek-flash` / `high` | **无** | **不变** | 同左 |
| E | `--thinking banana` | `deepseek-flash` / `high`（忽略） | 无 | 不变 | `deepseek-flash` / `high` |
| F | `--thinking medium`（flash 不支持 medium） | `deepseek-flash` / `high`（clamp） | 无 | 不变 | 同左 |
| F2 | `--thinking xhigh`（flash 不支持 xhigh） | `deepseek-flash` / **`max`**（clamp） | 无 | 不变 | 同左 |
| G | `--model deepseek/does-not-exist` | **`deepseek/does-not-exist`**（虚构 custom model）/ `high` | 无 | 不变 | `deepseek-flash` / `high` |
| H | `--model anthropic/claude-sonnet-4-5`（无凭据） | **`anthropic/claude-sonnet-4-5`** / `high`，**无任何 warning** | 无 | 不变 | `deepseek-flash` / `high` |
| I | `--model deepseek-v4-pro`（bare id，自定义模型） | `deepseek-v4-pro` / `high` | 无 | 不变 | `deepseek-flash` / `high` |
| J | `--model deepseek-flash`（bare id，catalog） | `deepseek-flash` / `high` | 无 | 不变 | 同左 |
| W | `--model deepseek/deepseek-v4-pro --thinking low`（在重建的 `base` 上复跑 A+C） | `deepseek-v4-pro` / `low` | 无 | 不变（`d5706ff8…` → `d5706ff8…`） | — |

**关键点**：A/B/C/W 的 stderr 全程为空 —— flags 覆盖既不报错也**不留痕**；`get_state` 只看得到运行值，`session` 文件与 `messageCount`（45）完全没变。

### 2.2 旧 session 缺 `thinking_level_change`（pi 的元数据补写路径）

| # | 夹具 | 命令 | effective | JSONL 新增 | 说明 |
| --- | --- | --- | --- | --- | --- |
| P | `gen-0002`（有消息、无 thinking 记录） | 无 flags（= status 只读） | `deepseek-flash` / `high` | **`thinking_level_change(high)` +1** | **只读启动也会写一条**，pi 既有行为 |
| Q | `gen-0003`（同上，干净副本） | `--thinking low` | `deepseek-flash` / `low` | **`thinking_level_change(low)` +1** | flags 在这一路径下**会落盘** |
| U1 | `gen-0006`（无 model 记录、无 thinking 记录） | 无 flags | `deepseek-flash` / `high` | `thinking_level_change(high)` +1 | 仍**不补** `model_change` |
| U2 | `gen-0007`（同上） | `--model deepseek/deepseek-v4-pro --thinking low` | `deepseek-v4-pro` / `low` | 仅 `thinking_level_change(low)` +1 | model 依旧不落盘 |
| U3 | 续 U2 | 无 flags 重开 | **`deepseek-flash` / `low`** | 无 | 出现“模型回到旧值、思考级别保留新值”的**不一致状态** |

### 2.3 扩展方案（`session_start` → `pi.setModel` / `pi.setThinkingLevel`）

| # | 夹具 / 值 | 加载方式 | effective | JSONL 新增 | 去掉扩展/flags 重开 |
| --- | --- | --- | --- | --- | --- |
| K | `gen-0001`（flash/high）→ v4-pro/low | `--extension /tmp/…/ext/behavior.ts` | `deepseek-v4-pro` / `low` | **`model_change(v4-pro)` + `thinking_level_change(low)`** | — |
| L1 | 续 K，无 flags 无扩展 | — | `deepseek-v4-pro` / `low` | 无 | **`deepseek-v4-pro` / `low` ← 持久化生效** |
| M | 续 K，扩展要求同值 | `--extension` | 同左 | **无（同值跳过，幂等）** | — |
| N | `--model deepseek/deepseek-flash --thinking high` + 扩展要求同值 | flags + `--extension` | `deepseek-flash` / `high` | **无**（`setModel: skipped (same)` / `setThinkingLevel: skipped (same high)`） | 仍回到 `v4-pro` / `low` ← **flags+扩展 不落盘** |
| R1 | 同上但 `PROBE_FORCE=1`（强制 setModel/setThinkingLevel） | flags + `--extension` | `deepseek-v4-pro` / `low` | **仅 `model_change` +1**，`thinking_level_change` **没有** | thinking 仍不落盘（`setThinkingLevel` 同值 no-op） |
| S1 | 扩展要求 `deepseek/nope-model` | `--extension` | 保持 `v4-pro` / `low` | 无 | `ctx.modelRegistry.find()` → undefined，**安全跳过**，只打日志 |
| S2 | 扩展要求 `anthropic/claude-sonnet-4-5`（无凭据） | `--extension` | 保持 `v4-pro` / `low` | 无 | `pi.setModel()` → **`false`**，**安全跳过**，session 不被污染 |
| T | `gen-0005` → 同值 | **agentDir `extensions/` 自动加载**（无 `--extension`） | 同值 | 无 | 证明 `agentDir/extensions/*.ts` 在 **RPC 模式**会被加载 |
| T2 | `gen-0005`（v4-pro/low）→ flash/high | agentDir `extensions/` 自动加载 | `deepseek-flash` / `high` | **`model_change` + `thinking_level_change`** | 重开后为 `flash`/`high` |

**N / R1 是本次最重要的负面发现**：只要同时传 `--model` / `--thinking`，扩展看到的 `ctx.model` / `pi.getThinkingLevel()` 已经是 flag 值，于是“同值跳过”导致不写入；即使强制 `setModel`（总写），`setThinkingLevel` 也会因“值未变化”而不写。**采用扩展方案时不能再传 flags。**

### 2.4 `status` 只读语义（`get_state` + `get_session_stats`，与 `src/runtime.ts:782-783` 同形）

| 场景 | 是否新增条目 |
| --- | --- |
| 完整 session（含 `model_change` + `thinking_level_change`），无 flags、无扩展应用 | **不写**（D 用例 sha 不变，`messageCount` 不变） |
| 同上，但 agentDir 里装了会应用的扩展 | **会写**（T2 用例本身就是“无 flags 的只读启动 + 扩展” → 追加 2 条） |
| 旧 session 缺 `thinking_level_change` | **会写 1 条**（P 用例，pi 既有元数据补写，与本次新增 flags 无关） |

---

## 3. 回退 / 告警矩阵

| 输入 | 退出码 | stderr | effective model | effective thinking | JSONL | 评价 |
| --- | --- | --- | --- | --- | --- | --- |
| `--thinking banana` | 0 | `Warning: Invalid thinking level "banana". Valid values: off, minimal, low, medium, high, xhigh, max` | 不变 | 沿用 session 值 | 无 | 可接受：warning + 忽略 |
| `--thinking medium`（模型只支持 off/low/high/max） | 0 | 空 | 不变 | **clamp → `high`** | 无 | 静默 clamp，用户不知道被改 |
| `--thinking xhigh`（同上） | 0 | 空 | 不变 | **clamp → `max`** | 无 | 同上 |
| `--thinking max`（v4-pro：off/minimal/low/medium/high） | 0 | 空 | v4-pro | **clamp → `high`** | 无 | 同上 |
| `--model deepseek/does-not-exist` | 0 | `Warning: Model "does-not-exist" not found for provider "deepseek". Using custom model id.` | **虚构 model**（provider 对、id 不存在） | 沿用 | 无 | 危险：能起、能 get_state，真正 `prompt` 时才炸 |
| `--model anthropic/claude-sonnet-4-5`（无凭据） | 0 | **空（完全静默）** | 该模型 | 沿用 | 无 | **最危险**：无告警、无回退 |
| `--provider unknown --model x` | 非 0（diagnostics error） | `Unknown provider …` | — | — | — | 只有未知 provider 才硬失败（代码核对，未实测退出码） |
| `--model` 跨多个已认证 provider 的裸 id | — | `Model "…" is ambiguous across providers …` | — | — | — | 代码核对；本机只有一个 provider，**未实测** |
| 扩展：目标模型不存在 | 0 | 扩展日志 | 不变 | 不变 | 无 | 安全 |
| 扩展：目标模型无凭据 | 0 | 扩展日志（`setModel: false`） | 不变 | 不变 | 无 | 安全 |

---

## 4. flags vs 扩展：对比表

| 维度 | `--model` / `--thinking` flags | rteam-agent 扩展（`session_start` → `setModel`/`setThinkingLevel`） |
| --- | --- | --- |
| 本次运行的实际模型/级别 | ✅ 生效（`get_state` 可见） | ✅ 生效（且首个 `get_state` 之前已完成） |
| 已有 session 追加 `model_change` | ❌ 永不 | ✅ 总是（同值跳过时除外） |
| 已有 session 追加 `thinking_level_change` | ⚠️ 仅当 session 原本**没有**该条目（一次性） | ✅ 值变化时 |
| 去掉 flags 重开 / `resume` | ❌ 回落到 session 旧值 | ✅ 回到新值 |
| `rteam status`（只读 RPC）看到的 | 旧值（status 不传 flags） | 新值（若扩展在 status 也应用） |
| status 只读性 | ✅ 不写 | ⚠️ 默认会写，**必须 gate**（如 `RTEAM_APPLY_BEHAVIOR=0`） |
| 不存在模型 | ⚠️ 静默/半静默退化为虚构 custom model | ✅ `find()` undefined → 跳过 + 可自定义告警 |
| 无凭据 provider | ❌ **完全静默切换** | ✅ `setModel()` 返回 `false` → 跳过 |
| 非法 thinking level | ⚠️ warning 后忽略（rteam 侧应自己先校验） | ⚠️ `setThinkingLevel` 会 clamp；rteam 侧同样应校验 |
| 与 flags 组合 | — | ❌ **会互相破坏**：flags 先改 effective → 扩展同值跳过 → 不落盘 |
| 需要的 pi 能力 | 1.7.0 已发布 | 1.7.0 已发布（`setModel`/`setThinkingLevel`/`session_start`/`ctx.modelRegistry`） |
| 额外副作用 | 无 | 每次启动可能写 1–2 条 session 条目 |
| 实现位置 | `src/rpc.ts` / `src/chat.ts` 组参数 | `src/agent-extension.ts`（已存在且 chat/RPC 都加载） |

---

## 5. Go / No-Go

### 5.1 Q1=A（已有 session 上员工配置为权威）→ **flags 单独：NO-GO**

证据链：A/B/C/W（flags 生效但不写）、D/L1（重开回落旧值）、U2/U3（只补 thinking、不补 model → model 与 thinking 不一致）。

即使 rteam 每次都传 flags，也会留下：
1. `resume` 手工会话 → 旧模型（计划 §6 已预判的风险，实测确认）；
2. `status` 显示 session 旧值（Q2 的“status 只读显示实际值”变成“显示过期值”）；
3. session JSONL 里没有权威记录，事后审计无法知道当时用的是哪个模型。

→ **flags 不足以支撑 Q1=A。** 需要“扩展写入 + 无 flags”或“rteam 直接改写 session 文件”（计划 §1.5 非目标，不推荐）。

### 5.2 Q2=A（覆盖 chat/delegate/consult/compact，status 只读）→ **扩展：GO，但必须 gate status**

- 扩展在 `agentDir/extensions/` 自动加载，**RPC 与 TUI 共用同一 resourceLoader**（T 用例实测 RPC 下自动加载；TUI 未实测但同一代码路径）。
- `status` 会走同一个 RPC 启动 → 会加载扩展 → 会写 session。必须提供“跳过应用”的开关，由 rteam 在 status 场景注入（建议复用已有的 `RTEAM_*` 环境变量注入点，`src/rpc.ts` 已有 env 透传）。
- `consult` 在临时副本上跑，扩展写入只影响副本 → 符合预期。

### 5.3 推荐方案（给 TG2）

**推荐：扩展为唯一权威应用器，flags 不再传。**

1. `src/agent-extension.ts`：在 `session_start`（`reason` 为 `startup` / `resume` / `new` / `fork` 全部）读取员工 `settings.json` 的 `defaultProvider/defaultModel/defaultThinkingLevel`，与 `ctx.model` / `pi.getThinkingLevel()` 比较，**不同才** `await pi.setModel(...)` / `pi.setThinkingLevel(...)`。
2. 目标模型解析失败（`find()` undefined）→ 记一条 warning（stderr / `ctx.ui.notify`），**保持当前模型**，不要走 flags 的 custom-model 退化路径。
3. `pi.setModel()` 返回 `false`（无凭据）→ warning + 保持当前模型。
4. `RTEAM_APPLY_BEHAVIOR=0`（或等价开关）时整体跳过；`status` 的 `RpcProcess` 注入该 env。
5. **不要**同时传 `--model` / `--thinking`（实测会破坏持久化）。
6. `--thinking` 的合法值仍在 rteam 侧校验（pi 对非法值只 warning，且 clamp 是静默的）。

**备选（若规划 AI 不接受扩展写 session）**：只传 flags，并把 `status` / `show` 明确定义为“configured 值”，文档承认 resume 不一致 → 这会**放弃验收标准 1 中“已有 session 生效”的语义强度**，需要在计划里改 Q1 的表述。

### 5.4 需要规划 AI 明确批准的一点

扩展方案的本质是：**每次 chat/RPC 启动，当员工配置与 session 记录不一致时，往 session 追加 `model_change` / `thinking_level_change`**。这与计划 §1.5「不在 `rteam update` 时直接改写当前 session 文件」不冲突（不是 update 时改写，而是启动时通过 pi 官方 API 记录一次真实发生的模型切换），但它确实**会改变 session 内容**（每位员工第一次带新配置启动时 +1~2 条）。请确认这是可接受的语义；否则只能退回 flags 备选。

---

## 6. 未实测项与风险

### 6.1 未实测（含原因）

| 项 | 原因 |
| --- | --- |
| 真实 TUI（interactive）下 `--model` / `--thinking` 的观感与 `/model`、`/thinking` 交互 | 不能安全启动裸交互 TUI（任务硬性约束）。已用代码核对：`main.ts` 的 `createRuntime`（含 `buildSessionOptions`、`cliThinkingOverride` 处理）在 mode 分叉之前，interactive 与 rpc 共用；两者差异只在之后的 dispatch |
| TUI 下扩展 `session_start` 的写入行为 | 同上。`bindExtensions` 由 `AgentSession` 提供，两种 mode 都调用 |
| 跨 provider 裸 id 歧义报错 | 本机只有一个已认证 provider（`deepseek`），无法构造歧义 |
| 非 reasoning 模型传 `--thinking` | 本机所有可用模型都是 reasoning。代码：`sdk.ts:274-277` 无 model → `off`；`agent-session.ts` clamp 到 `["off"]` |
| 真实 `prompt` 请求验证“实际发送给 provider 的 model 字段” | 任务禁止发起真实模型请求（成本）。间接证据：`get_state.model` 与 `streamSimple` 用的就是 `agent.state.model`（`sdk.ts:395-414`） |
| `compact` 使用哪个模型/级别 | 需要真实 compaction（会产生请求）。代码线索：compaction 走 `session` 的 model 路由；若采用扩展方案，compact 前的 restart 会重新应用员工配置，语义一致 |
| `--provider <x> --model <y>` 组合 | 与 `provider/y` 精确形式等价（同一 `resolveCliModel`），只做了代码核对；`provider/model` 精确形式已实测（A/W） |
| TUI `--thinking` 与 RPC 的解析是否完全同一路径 | flags 解析（`cli/args.ts`）100% 共用；应用到 session 也是 `createRuntime` 共用。但未见真实 TUI 运行 |

### 6.2 风险

1. **status 副作用扩大**：如果扩展不加开关，`rteam status` 会写 session（T2 已实测）。这直接违反验收标准 5，必须在实现时用 env gate 并加集成测试（fake-pi 无法覆盖 → 建议加真实 pi 副本 hash 回归，见 TG3）。
2. **旧 session 元数据补写**：pi 对缺 `thinking_level_change` 的 session，任何启动（含 status）都会补写一条。验收标准 5 的措辞“除非 pi 既有兼容行为”正是为此，需在文档与测试基线上明确（测试夹具应使用“已含 thinking 记录”的 session，否则会误判为回归）。
3. **扩展与 flags 双写破坏持久化**（N/R1）：TG2B 若保留 flags 作“兜底”，必须做到“扩展可用时不传 flags”，否则静默失效。
4. **`--model` 的静默危险回退**（G/H）：如果最终仍保留 flags 路径（例如扩展被员工自定义覆盖、`skippedCustom` 分支），必须由 rteam 自己先用 model 目录校验，否则会静默跑到虚构模型或无凭据 provider。注意 `src/chat.ts` 已有 `extension.skippedCustom` 分支（用户自定义扩展时不覆盖），这条路径下扩展应用逻辑可能不存在 → 需要显式的降级策略与提示。
5. **每次启动写 session 的噪音**：员工配置不变时扩展同值跳过（M 用例），不会重复写；但 `chat` 内 `/model` 临时改动后退出，下次启动会再写回员工配置（1 条 `model_change`）。这是 Q1=A 的预期代价，需在文档说明。
6. **`thinking` clamp 静默**：`--thinking`（以及 `setThinkingLevel`）对不支持级别静默 clamp（F/F2/V1）。rteam 展示 configured 与 actual 时必须区分（`show` = configured，`status` = actual），否则用户看到的 configured 与实际不符。
7. **fixture 的活跃性**：`gen-0001.jsonl` 是活跃 session，探查期间持续增长；任何复现都应从 `gen-0001.base.jsonl`（sha `d5706ff8…`）开始。

---

## 7. 复现命令（全部在 `/tmp/rteam-phase4-probe/`）

```bash
# 0) 准备 agentDir + session 副本（auth/models 用 symlink，settings 用副本）
mkdir -p /tmp/rteam-phase4-probe/{agent,sessions,work,ext}
ln -sfn ~/.pi/agent/auth.json   /tmp/rteam-phase4-probe/agent/auth.json
ln -sfn ~/.pi/agent/models.json /tmp/rteam-phase4-probe/agent/models.json
cp <employee>/settings.json /tmp/rteam-phase4-probe/agent/settings.json
cp <employee>/sessions/gen-0001.jsonl /tmp/rteam-phase4-probe/sessions/gen-0001.base.jsonl

# 1) 单例（probe.mjs 只发 get_state / get_session_stats）
PROBE_SESSION=/tmp/rteam-phase4-probe/sessions/gen-0001.base.jsonl \
  timeout 60s python3 case.py A-model-only --model deepseek/deepseek-v4-pro

# 2) flags 组合 / 非法 / clamp / 不存在 / 无凭据
... B-thinking-only --thinking low
... C-both --model deepseek/deepseek-v4-pro --thinking low
... E-invalid-thinking --thinking banana
... F-unsupported-medium --thinking medium
... G-unknown-model --model deepseek/does-not-exist
... H-unauth-provider --model anthropic/claude-sonnet-4-5

# 3) 扩展方案（flags 必须为空）
PROBE_MODEL=deepseek/deepseek-v4-pro PROBE_THINKING=low \
  timeout 60s python3 case.py K-extension --extension /tmp/rteam-phase4-probe/ext/behavior.ts
# 去掉 flags/扩展重开 → 应看到新值（L1）

# 4) 反例：flags + 扩展 → 不落盘
PROBE_FORCE=1 PROBE_MODEL=… PROBE_THINKING=… timeout 60s python3 case.py R1 ... \
  --model … --thinking … --extension /tmp/rteam-phase4-probe/ext/behavior.ts
```

探针主体（等价于 `src/runtime.ts` 的 status 读取）：

```bash
timeout 30s pi --mode rpc -na \
  --agent-dir /tmp/rteam-phase4-probe/agent \
  --session   /tmp/rteam-phase4-probe/sessions/gen-0001.base.jsonl \
  --tools read [--model …] [--thinking …]
# stdin: {"type":"get_state","id":"p1"}\n{"type":"get_session_stats","id":"p2"}\n
```

---

## 8. 交付自检

- [x] 未调用任何 rteam 工具（delegate/consult/compact/list/show/history 均未使用）
- [x] 未改 `src/**`、`test/**`、`dist/**`；未写 `.rteam/`；未改员工 profile / 全局配置
- [x] 未 commit（`git status --porcelain` 仅 `?? plan/rteam-phase-4-model-thinking.md`，本报告为新增未跟踪文件）
- [x] 所有 `pi` 调用均 `-na --mode rpc` + `timeout`；无裸 TUI；全部只读 RPC（`get_state` / `get_session_stats`），无 `prompt`
- [x] 未进入 TG2
