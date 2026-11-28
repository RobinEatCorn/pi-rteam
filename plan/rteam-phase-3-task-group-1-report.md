# rteam Phase 3 — 任务组 1 探查报告（shadow `agentDir` 可行性）

> 计划：`plan/rteam-phase-3-chat-presentation.md`【任务组 1】
> 结论：**GO（可进入 TG2）**，但必须遵守本报告第 8 节的资源路径与 overlay 生命周期约束。
> 未修改任何生产代码、员工 profile、`~/.pi/agent`。所有探查产物在 `/tmp/rteam-phase3-probe/`（可整目录删除）。
> 上一次委派因无超时的 PTY 会话挂起被 abort；本次所有 `pi` 调用均由 `timeout` 包裹（最长 25s），未发生挂起。

---

## 1. 环境

| 项 | 值 |
| --- | --- |
| 日期 | 2026-11-28（本地） |
| OS/FS | Linux（WSL2，DrvFs/`/mnt/d`），Node `v24.16.0` |
| pi | `pi 1.7.0`，`/home/robineatcorn/.local/bin/pi` → `~/.pi/agent/bin/pi` → `~/.pi/agent/install/releases/1.7.0` |
| 安装版源码 | `~/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent/dist`（与 `../pi` 1.7.0 一致） |
| rteam | 工作区 `/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam`，`dist/` 已编译 |
| 只读员工源 | `.rteam/employees/investigator`（另参考 `planner`） |
| 探查根目录 | `/tmp/rteam-phase3-probe/` |
| PTY | 本次**未**运行交互式 TUI（见 §5 未验证项） |

探查脚本（全部在 `/tmp`，可复现）：

```text
/tmp/rteam-phase3-probe/01-build-overlay.mjs        构造 operator 全局源 + shadow overlay
/tmp/rteam-phase3-probe/02-verify-modules.mjs       pi 模块级：settings/keybindings/themes/写入落点/resume 文本
/tmp/rteam-phase3-probe/03-verify-rpc-resume.mjs    真实 pi RPC：get_state + resume 文本 + overlay 删除
/tmp/rteam-phase3-probe/03b-verify-resume-tools.mjs resume（workspace cwd）/overlay 删除/工具参数
/tmp/rteam-phase3-probe/04-verify-skills-paths.mjs  相对路径资源 + skill `<location>` 对比 + 显式 flag
/tmp/rteam-phase3-probe/05-source-fallback.mjs      来源解析 + 全局 settings 缺失/损坏 fallback
/tmp/rteam-phase3-probe/06-p1-oracle.mjs            TUI 写入落点、session 写入、generation2、重建语义、link 行为
/tmp/rteam-phase3-probe/07b-env.mjs                 子进程 `PI_CODING_AGENT_DIR` 传播 + session 写入
/tmp/rteam-phase3-probe/08-leak.mjs                 D1 边界：全局 extension/skill/prompt/AGENTS 不泄漏
```

各脚本结果 JSON 在 `/tmp/rteam-phase3-probe/results-0*.json`。

---

## 2. 构造的 shadow `agentDir`

```text
/tmp/rteam-phase3-probe/global-agent/            # 模拟操作者全局源（不是 ~/.pi/agent）
  settings.json                                  # tuiMode=regular, theme=probe-theme, hideThinkingBlock ...
  keybindings.json                               # {"app.exit":"ctrl+e"}（pi 默认 ctrl+d）
  themes/probe-theme.json                        # 由 pi 内置 dark.json 改名 + 特征色 accent
  extensions/global-ext.ts, skills/global-skill, prompts/gp.md, AGENTS.md   # 泄漏探测用

/tmp/rteam-phase3-probe/overlay/investigator/v1-5ed8ff34/
  AGENTS.md        -> employee/AGENTS.md          (file symlink)
  employee.json    -> employee/employee.json
  auth.json        -> ...                          models.json -> ...      models-store.json -> ...
  extensions       -> employee/extensions          (dir symlink)
  skills           -> employee/skills
  sessions         -> employee/sessions
  bin              -> employee/bin
  settings.json    # 生成：仅 D1 展示键（全局）+ 员工 settings 覆盖
  keybindings.json # 生成
  themes/          # 真实目录（非 symlink）：生成 probe-theme.json + 员工主题文件 symlink
  meta.json        # sourceAgentDir/employeeDir/createdAt/updatedAt
```

合并规则（与计划 §1.2 一致）：白名单展示键取自全局 → 员工 `settings.json` 覆盖 → 全局行为键**不**进入。

实测合并结果（overlay/settings.json）：

```json
{
  "theme": "probe-theme", "tuiMode": "regular", "hideThinkingBlock": true,
  "editorPaddingX": 6, "externalEditor": "nvim", "doubleEscapeAction": "tree",
  "steeringMode": "one-at-a-time", "followUpMode": "all", "terminal": {"trueColor": true},
  "defaultTools": ["read","bash","edit","write"], "compaction": {"enabled": false},
  "defaultProvider": "deepseek", "defaultModel": "deepseek-flash"
}
```

> 全局源里故意放了 `defaultProvider=GLOBAL-PROVIDER`、`defaultModel=GLOBAL-MODEL`、`defaultThinkingLevel=max`、`defaultTools=["+codemode"]`、`sessionDir=/tmp/should-not-be-inherited`、`packages/extensions/skills:[]`，**全部未出现在 overlay**（PASS）。

---

## 3. P0 结果

| # | 项 | 结果 | 证据 |
| --- | --- | --- | --- |
| P0-1 | 构造 shadow（symlink 资源 + 合并 settings/keybindings/themes） | **通过** | §2；`01-build-overlay.mjs`；symlink 目标/类型逐项 `readlink` 核对 |
| P0-2a | pi 实际读取 `tuiMode` / `theme` / 展示键 | **通过** | `SettingsManager.create(cwd, overlay, {projectTrusted:false})` → `getTuiMode()="regular"`、`getThemeSetting()="probe-theme"`、`hideThinkingBlock=true`、`editorPaddingX=6`、`externalEditor="nvim"`、`doubleEscapeAction="tree"` |
| P0-2b | pi 实际读取 `keybindings.json` | **通过** | `KeybindingsManager.create(overlay)` → `app.exit=["ctrl+e"]`（默认 ctrl+d） |
| P0-2c | pi 实际读取 `themes/` | **通过**（目录内 `*.json`，生成 + symlink 均可） | `DefaultResourceLoader.reload()` → `probe-theme@<overlay>/themes/probe-theme.json` |
| P0-2d | 行为键保持员工值、全局行为键不继承 | **通过** | `defaultTools=["read","bash","edit","write"]`、`compaction.enabled=false`、`defaultProvider/Model=deepseek/*`；`defaultThinkingLevel=undefined`、`sessionDir=undefined` |
| P0-3a | 真实 `pi --mode rpc --agent-dir <overlay> --session <员工 generation>` `get_state` | **通过** | `sessionFile=<employee>/sessions/gen-0001.jsonl`、`sessionId=92a98b6a-...`（与原文件头一致）、exit 0 |
| P0-3b | rteam 扩展加载 / identity | **通过**（模块级 + 真实进程无错误） | ResourceLoader：`extensions=[<overlay>/extensions/rteam-agent.ts] tools=[rteam] errors=[]`；真实 RPC stderr 无 extension 报错。生成文件 identity 为静态 `employeeDir=<真实员工目录>`，不依赖 `PI_CODING_AGENT_DIR` |
| P0-3c | session 仍写入员工 `sessions/` | **通过** | `overlay/sessions` 为 dir symlink；`overlay/sessions/gen-0001.jsonl` 与员工文件同 inode；真实 RPC 的 `bash` 命令执行后员工 session 文件增长 |
| P0-3d | handoff / compact-request 路径不变 | **通过**（源码 + 静态 identity） | `handoffPath(employeeDir)=<employee>/sessions/handoff.json`、`compactRequestPath=<employee>/sessions/compact-request.json`，二者由 **identity.employeeDir** 推导；`RTEAM_HANDOFF_PATH` 仅作 `managedHandoff()` 开关，`src/chat.ts` 仍按 `handoffPath(employee.employeeDir)` 设置；overlay 不改变 `RTEAM_*` |
| P0-4 | 来源解析 | **通过** | `--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`；`PI_CODING_AGENT_DIR` 单独存在时**被忽略**；显式传员工目录被拒绝；`dist/scaffold.js#defaultGlobalAgentDir` 行为一致 |
| P0-4b | 全局 settings 缺失/损坏 fallback | **通过** | 缺失：overlay 用 pi 默认（`tuiMode=fullscreen`、theme 未设），不抛错；损坏：`SettingsManager` 不抛错，真实 pi 打印 `Warning: Invalid settings file ...` 并正常启动 RPC（`get_state` 有响应） |
| P0-5 | 员工 vs overlay 的 skill 路径 / `<location>` | **通过（结论见 §7）** | 相对 `skills/rel-skill` 在两种模式都能加载；skill 名一致；`<location>` 由员工路径变为 **overlay 路径**；显式 `--skill <员工目录>` 可恢复员工路径 |
| P0-6 | 相对资源路径（skill/extension/theme）在 overlay 下 | **通过** | `settings.skills/extensions/themes` 相对项在 overlay 下解析为 overlay 路径并成功加载（`rel_probe` 工具、`rel-theme`）；无需改写即可工作 |

---

## 4. P1 结果

| # | 项 | 结果 | 证据 |
| --- | --- | --- | --- |
| P1-1 | resume 命令文本 | **通过**（非 PTY，用 pi 自己的 `formatResumeCommand`） | `pi --agent-dir /tmp/.../overlay/investigator/v1-5ed8ff34 --session-dir /tmp/.../overlay/investigator/v1-5ed8ff34/sessions --session 92a98b6a-86ad-481a-bd9d-3fc959700163`；含 `--agent-dir`/`--session-dir`/`--session` |
| P1-2 | resume 命令可执行并打开同一 session | **通过**（真实 pi RPC 用命令中的参数） | 在 workspace cwd 执行 → `sessionId=92a98b6a-...`（同一 session），exit 0 |
| P1-3 | overlay 必须是稳定目录 | **通过（强证据）** | 删除 overlay 后执行同一条 resume 命令 → `exit=1`，`No session found matching '92a98b6a-...'` |
| P1-4 | TUI 内展示键写入落点 | **通过**（模块级，等价代码路径） | `settingsManager.setTuiMode("fullscreen")` → 仅 overlay `settings.json` 变化；员工 `settings.json`、全局 `settings.json` 哈希不变 |
| P1-5 | TUI 内行为键写入落点 | **通过**（模块级） | `setDefaultModelAndProvider`/`setDefaultThinkingLevel` → overlay `settings.json`；同一次 model 变更还会 `appendModelChange` 写入 **session 文件**（员工 inode）。员工/全局 settings 未变 |
| P1-6 | 下一次重新生成 overlay 的行为 | **通过** | 重建 overlay 后 `defaultModel` 回到员工值 `deepseek-flash`、`tuiMode=regular`、`theme=probe-theme`（全局真源；TUI 临时改动被覆盖） |
| P1-7 | compaction restart 后的 generation 文件 | **通过**（等价验证） | 在 overlay/sessions 下放置 `gen-0002.jsonl`，`SessionManager.open(overlay/sessions/gen-0002.jsonl)` → `id=gen2-probe`，即员工 sessions 的新 generation 通过 symlink 可见 |
| P1-8 | 子进程 `PI_CODING_AGENT_DIR` 传播 | **通过（需写入文档）** | 真实 pi 的 `bash` 工具输出 `CTX=<overlay>`：chat 内启动的嵌套 `pi` 会看到 overlay（展示层 + 员工资源 symlink），不是员工目录 |
| P1-9 | D1 泄漏检查 | **通过** | 全局 `extensions/global-ext.ts`、`skills/global-skill`、`AGENTS.md`、`prompts/gp.md` 均**未**加载；仅全局 theme 被合并进 overlay |
| P1-10 | Windows link 行为 | **未在 Windows 实机验证** | 仅在本机 FS 验证：file symlink / dir symlink / file hardlink 均可用；Node 在 Linux 上接受 `"junction"` 类型（退化为 dir symlink），**不代表 Windows junction 语义** |
| P1-11 | 真实 TUI 渲染（tuiMode/theme/keybinding 视觉生效、退出时 resume banner） | **未实测（有意跳过）** | 见 §5 |

---

## 5. 未验证项（明确标注）

1. **真实 TUI/PTY**：未运行交互式 TUI（上次 PTY 挂起 858s 被 abort；本次时间盒禁止）。因此以下未做视觉实测：`regular`/`fullscreen` 实际渲染、theme 颜色、keybinding 按键响应、退出时打印的 resume 文本。
   - 缓解：这些路径读取的正是本次验证的同一批 API —— `InteractiveMode` 用 `options.tuiMode ?? settingsManager.getTuiMode()`、`KeybindingsManager.create()`（读 `getAgentDir()`，即 `PI_CODING_AGENT_DIR`=overlay）、`setRegisteredThemes(resourceLoader.getThemes().themes)`；resume 文本用 pi 自身 `formatResumeCommand` 生成并已执行验证。
   - **TG3 手工验收必须补做**（两个不同全局配置 + 一次 resume）。
2. **Windows 实机**：symlink/junction/hardlink 权限与回退未在 Windows 测试。
3. **真实模型调用**：未发任何 prompt（避免费用/挂起）；模型、thinking 的“实际行为”仅按 `get_state` 与 settings 读取验证。
4. **`/reload`、session 切换、fork**在 overlay 下的行为未单独验证（推断与普通 agentDir 相同，因为代码路径只用单 agentDir）。

---

## 6. 与计划的偏差

1. 计划建议探查目录 `.rteam/runtime/chat/probe/...`；本次因 `.rteam` 写保护与“不改员工/公司目录”，改用 `/tmp/rteam-phase3-probe/overlay/...`。**结论等价**（pi 只看 `agentDir` 路径，不要求位于 `.rteam`）；TG2 仍应放 `.rteam/runtime/chat/<employee>/v1-<hash8>/`。
2. `themes/` 不能对员工目录整个 symlink：overlay 需要写入生成主题（全局主题）。**必须**是真实目录 + 逐文件 symlink/生成（实测通过）。若整目录 symlink，生成主题会写进员工 profile（违反 D1/D3）。
3. `--tools rteam` 不会因未知工具名报警（pi 静默接受未知 allowlist 条目），所以“工具是否注册”无法用 CLI 参数探测；改以 `DefaultResourceLoader` 的 `tools=[rteam]` + 真实 RPC 无 extension 错误作为证据。
4. resume 命令实际包含 `--session-dir <overlay>/sessions`（因为该 sessionDir 不是 pi 默认目录），计划文本只提到 `--agent-dir`/`--session`。**这是新增的 overlay 依赖点**：删 overlay 会同时丢失 `--session-dir`（实测 resume 失败）。
5. 计划称“TUI 内修改展示键只写 overlay” —— 实测补充：**行为键（model/thinking）也会写 overlay `settings.json`**（`SettingsManager.setDefaultModelAndProvider` → 该 agentDir 的 `settings.json`），同时写 session entry。符合 D3=A，但文档需说明“行为键也会被写进 overlay，下次重建被重置”。
6. `get_state` 的 `sessionFile` 指向 **员工真实路径**（不是 overlay 路径串），因 `--session` 传的是员工绝对路径（`chat.ts` 现状）；而 resume 命令用 `--session <id>` + `--session-dir <overlay>/sessions`，此时 pi 打印的 `sessionFile` 是 **overlay 路径**（symlink 指向同一 inode）。两者是同一文件，验收时不要用字符串比对。

---

## 7. 关键结论：symlink 资源 vs 显式资源 flags

**实测差异只出现在 system prompt 的 skill `<location>`：**

```text
员工 agentDir : <location>/…/fake-employee/skills/rel-skill/SKILL.md</location>
overlay(symlink): <location>/…/overlay/fake-employee/v1-<hash>/skills/rel-skill/SKILL.md</location>
opt 显式 --skill <员工目录> : <location>/…/fake-employee/skills/rel-skill/SKILL.md</location>   ← 与员工一致
```

影响面：

- **只有 skills** 会把路径写进 system prompt（`formatSkillsForPrompt`）。`AGENTS.md` 只注入内容不注入路径；extensions 注入的是工具名/描述（不含路径）；prompts/themes/keybindings 不进 prompt。
- 因此 symlink 方案会让 **chat 与 RPC 的 system prompt 前缀在“员工有 skill”时不同**，可能导致 prompt cache 首次 miss（chat 与 RPC 各自稳定，不会反复 miss）。
- 显式 `--skill`/`--prompt-template`/`--extension` 指向员工目录可让 chat 与 RPC **完全一致**（已实测 `<location>` 回到员工路径）。
- 但显式 flags 与「员工 settings 里的相对条目」会重复加载，pi 按真实路径去重后**保留 overlay 路径**（实测：`settings.skills` 与 `--skill` 同时存在时只剩 overlay 路径）。所以显式 flags 方案必须同时从 overlay `settings.json` 中**移除或改写** `skills/extensions/prompts/themes` 条目。

**建议（TG2 采用混合策略）：**

1. `sessions/`、`auth.json`、`models.json`、`models-store.json`、`bin/`、`employee.json`、`AGENTS.md`：**symlink**（无需重写，路径不进入 prompt）。
2. `themes/`：**真实目录** + 逐文件 symlink（员工主题）+ 生成全局主题文件。
3. `skills/`、`extensions/`、`prompts/`：
   - **首选**：overlay 不 symlink `skills/`，把员工 settings 里的 `skills` 条目（相对/绝对/`~/`/`+−!` 前缀）重写为**员工目录的绝对路径**，或用 CLI `--skill <员工目录>` 显式传入；`extensions`/`prompts` 同理（它们不影响 prompt 文本，可用 symlink 降低复杂度）。
   - **最低成本**：全部 symlink + 不改 settings（本次已验证可工作），并把“chat 的 skill `<location>` 为 overlay 路径”作为 chat-only 已知差异写入文档。
   - **不要**在 overlay `settings.json` 里同时保留相对 skills 条目又追加 `--skill`（会去重成 overlay 路径，等于没改）。
4. 只要员工 `skills/` 为空（本仓库当前 investigator/planner 均无实际 skill 文件），差异为零；建议 TG2 默认“symlink + 文档说明”，并在 `--json` 摘要里暴露 `presentation.resourceMode` 便于诊断。

---

## 8. 风险与 TG2 实施约束

### 风险

| 风险 | 级别 | 说明/缓解 |
| --- | --- | --- |
| resume 命令依赖稳定 overlay | **高** | 删除 overlay → `No session found matching <id>`（exit 1，已实测）。`fire --purge` 会删；普通 `fire` 与 chat 退出**不得删**；README 必须写明 |
| resume 提示不含 rteam 限制 | **中** | 打印的命令只有 `--agent-dir/--session-dir/--session`，不含 rteam 的 `--tools` allowlist 与 `RTEAM_*` env。用户照抄后：工具白名单失效、`managedHandoff()` 关闭（compaction 不再写 handoff）。**属既有行为**，但 overlay 让用户更可能用这条命令；需在文档/TG3 验收中明确“恢复的是 session，不是 rteam 会话策略” |
| chat 内嵌套 `pi` 继承 overlay | **中** | 实测 `bash` 子进程 `PI_CODING_AGENT_DIR=<overlay>`。影响：员工在 chat 里起的子 pi 用 overlay（展示层 + 员工资源 symlink，auth/models 已 symlink 所以可用）。需写入文档；不要为此改 `chat.ts` 的 env |
| skill `<location>` 变化 | **低-中** | 见 §7；只影响员工有 skill 时的 prompt 前缀与 cache，不影响功能 |
| TUI 行为键写入 overlay 后被重建重置 | **低** | D3=A 设计结果；文档说明“chat 内改 model/thinking 不持久” |
| `themes/` 若整目录 symlink 会写穿员工 profile | **高（实现陷阱）** | TG2 必须真实目录 + 逐文件链；单测覆盖“生成主题后员工主题目录 mtime/内容不变” |
| Windows | **中** | 未实机验证。回退策略：dir → junction → copy；file → symlink → hardlink → copy；copy 凭据文件必须 warning（沿用 `scaffold.ts` 语义） |
| 全局 settings 损坏 | **低** | pi 自身会 warning 并继续；TG2 解析时也应 catch + warning，不能让 chat 失败 |
| overlay 权限 | **低** | settings/keybindings/meta 用 0600；含 symlink 的目录 0700 |

### TG2 实施约束（可执行清单）

1. overlay 路径 `.rteam/runtime/chat/<employee>/v1-<sha256(sourceAgentDir)[:8]>/`，**稳定不删**；原地更新（临时文件 + rename），只清理“本次未生成”的旧 symlink/主题文件，不 rm 整个目录树。
2. 全局展示键白名单常量集中在一处；**任何测试都要能证明** `defaultProvider/defaultModel/defaultThinkingLevel/defaultTools/compaction/sessionDir/packages/extensions/skills/prompts` 不来自全局。
3. `themes/` 必须是真实目录；员工主题文件 symlink，全局主题文件生成（员工同名覆盖全局，按计划优先级）。
4. 顶层 symlink 清单：`AGENTS.md, employee.json, auth.json, models.json, models-store.json, bin/, sessions/, extensions/, skills/`（`prompts/` 与 `trust.json` 存在才链）。symlink 失败按 目录 junction → copy、文件 hardlink → copy 回退，copy 凭据 warning。
5. `chat.ts`：在拿锁后、restart 循环**之前**构建一次 overlay；`runTui` 接收 `agentDir`；`--agent-dir` 与 `PI_CODING_AGENT_DIR` 都指向 overlay；`--session` 仍为 `employee.currentGenerationPath`（员工绝对路径）；`--tools`/`RTEAM_*`/cwd 不变；restart 复用同一 overlay。
6. `RPC` 路径（`src/rpc.ts`）**一行不改**：已确认它显式 `--agent-dir employeeDir` + `PI_CODING_AGENT_DIR=employeeDir`。
7. overlay 构建失败：warning + 回退员工目录 + 尽量透传 `--tui-mode`/`--use-theme`，不 fail chat。
8. `--no-user-settings`：不建 overlay，直接用员工目录（今天行为）。
9. `fire --purge` 删 overlay；普通 `fire`、chat 退出、`compact restart` 都不删。
10. 单测必须断言：员工/全局 `settings.json` 哈希不变；`themes/` 生成后员工主题目录不变；overlay 重建后 TUI 临时值被全局/员工值覆盖；删除 overlay 后 resume 命令不可用的行为（作为文档化测试，可只测试目录存在性）。
11. 文档必须写：resume 命令省略 `--tools`/`RTEAM_*`；chat 内嵌套 pi 继承 overlay；chat 内改展示键/行为键不持久；`.rteam/runtime/chat/...` 删除会使旧 resume 命令失效。

---

## 9. Go / No-Go

**GO**（进入 TG2），理由：

- shadow `agentDir` 在 pi 1.7.0 下完整保留员工资源、session 写入、静态 rteam identity、handoff/compact-request 路径与 generation 语义；
- 展示层（tuiMode/theme/keybindings/themes/editor 等）真实被 pi 读取；
- 行为层未被全局覆盖；
- resume 命令可执行并打开同一 session（前提：overlay 稳定存在）；
- 无需修改 pi、无需修改员工 profile、RPC 路径不受影响。

**无阻塞项**：未发现“必须改 pi / 必须改员工 profile / RPC 受影响”。

**必须随 TG2/TG3 落实的三个前提**：① overlay 稳定不删（resume 依赖，实测删除即失败）；② `themes/` 用真实目录而非整目录 symlink；③ 明确 skill `<location>` 策略（默认 symlink + 文档，或重写为员工绝对路径）。
