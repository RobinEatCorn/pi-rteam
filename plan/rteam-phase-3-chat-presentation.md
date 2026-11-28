# 🚀 阶段性实施计划：rteam Phase 3 — chat 操作者展示层适配

> 计划文件：`plan/rteam-phase-3-chat-presentation.md`
> 触发问题：`rteam chat` 使用员工的 `agentDir` 启动 pi TUI，操作者 `~/.pi/agent/settings.json` 里的展示偏好（tuiMode、theme、keybindings、terminal/editor 等）不生效。不同操作者的配置不同，不能按单个 `tuiMode` 做特判。
> 宏观决策：**D1 = A（只继承展示/交互层）；D2 = A（rteam 侧稳定 shadow `agentDir`）；D3 = A（仅 chat、全局为真源、不回写）**。
> 依据：`../pi` 源码，`@earendil-works/pi-coding-agent` 1.7.0，与当前安装版一致。
> 状态：TG1/TG2A/TG2B/TG3 自动化完成（121/121 测试，check-dist/release:check/acceptance 通过）；真实 TUI 与 Windows 实机为待操作者验收（`docs/acceptance.md` §8.2，全部 ⏳ pending）。

---

## 1. 当前阶段目标与宏观共识 (Phase Objective & Consensus)

### 1.1 阶段目标

让 `rteam chat` 在**不修改员工 profile、不修改 pi、不改变 RPC 行为**的前提下，按当前操作者的全局 pi 配置呈现 TUI：

- 不同操作者的 `tuiMode`、theme、keybindings、terminal/display/editor 偏好各自生效；
- 员工自己的 `settings.json` 显式值优先，可用于 per-employee 覆盖；
- `delegate` / `consult` / `compact` / `status` 仍使用员工配置，保持可复现；
- 所有实现兼容已发布的 pi 1.7.0，不依赖未发布的 pi 改动。

### 1.2 已确认的宏观决策

**D1 = A：只继承“操作者展示/交互层”，行为层完全隔离。**

继承的 settings 键（顶层）：

```text
theme, tuiMode,
fullscreenExitOutput, fullscreenScrollbar, fullscreenCopyOnSelect, fullscreenWheelScrollLines,
quietStartup, collapseChangelog,
editorPaddingX, outputPad, autocompleteMaxVisible, showHardwareCursor,
externalEditor, doubleEscapeAction, treeFilterMode,
steeringMode, followUpMode, hideThinkingBlock, enableSkillCommands,
sessionShareDestination,
terminal, images, markdown, warnings, notices
```

继承的文件/资源：

```text
<global-agent-dir>/keybindings.json
<global-agent-dir>/themes/          （只合并 *.json 展示主题）
settings.themes                      （路径列表，按全局 agentDir 解析后并入）
```

不继承（保持员工 profile 所有）：

```text
defaultProvider, defaultModel, defaultThinkingLevel, modelThinkingLevels, thinkingBudgets, enabledModels,
defaultTools, codemode,
compaction, branchSummary, retry, transport, httpProxy, httpIdleTimeoutMs,
websocketConnectTimeoutMs, cacheWarming,
shellPath, shellCommandPrefix, npmCommand, selfUpdateCommand,
sessionDir, defaultProjectTrust,
packages, extensions, skills, prompts,
lastChangelogVersion, extensionChangelogVersions, enableAnalytics, trackingId, deviceId,
queueMode / websockets / showCacheMissNotices（已废弃键）, $schema
```

不继承的文件/目录：

```text
<mcp.json>, <AGENTS.md / AGENTS.override.md / SYSTEM.md / APPEND_SYSTEM.md>,
<auth.json / models.json / models-store.json>（仍由员工 profile 的资源策略处理）
```

**边界说明**：网络/代理（`httpProxy`、`transport`、`retry`、`websocket*`）、shell（`shellPath`、`shellCommandPrefix`）、`npmCommand`、`selfUpdateCommand`、`sessionDir` 也不在展示层。若 chat 依赖这些才能运行（例如必须走全局代理），应写进员工/公司配置，而不是扩大个人聊天继承范围；否则同一员工在不同操作者下的行为/网络路径会不可复现。

**合并优先级（从低到高）：**

1. pi 内置默认值；
2. 操作者全局展示层；
3. 员工 `settings.json` 显式值（包括展示键）；
4. 本次 chat 内用户在 TUI 里的临时修改（只写 overlay，不作为真源）。

**D2 = A：rteam 侧“每个操作者一个稳定 shadow `agentDir`”。**

- 启动 `rteam chat` 时，以员工 profile 为底，叠加全局展示层，生成：

  ```text
  .rteam/runtime/chat/<employee>/v1-<source-hash8>/
  ```

- 该目录是完整的 pi `agentDir`：员工资源通过 symlink/junction/hardlink 指回员工目录；`settings.json`、`keybindings.json`、`themes/` 是合并后的生成物。
- 稳定目录**不在 chat 退出时删除**，因为 pi 退出时会打印：

  ```text
  pi --agent-dir <overlay> --session <id>
  ```

  删除 overlay 会让这条 resume 命令失效。overlay 中的 `sessions` 指回员工 `sessions/`，所以 resume 仍能打开原 session。
- 每次 `rteam chat` 启动时重新生成内容（以全局为真源），但保留目录路径。
- 不改员工 `settings.json`；不把个人偏好写回员工 profile。
- overlay 失败时回退：继续用员工 `agentDir`，尽量透传 `--tui-mode` / `--use-theme`，并给出 warning。
- 不选一次性复制（B）：换用户/改全局不跟随；不选改 pi（C）：需要 pi 发版，不能单独交付；不选只透传 flag（D）：覆盖不了 keybindings/terminal/editor。

**D3 = A：仅 chat TUI；全局是唯一真源；不写回。**

- `rteam chat` 内的展示键修改只写 overlay 的 `settings.json`；下次 chat 重新生成时以全局配置覆盖。
- 不回写 `~/.pi/agent/settings.json`，不持久化到员工 `settings.json`。
- RPC（`delegate` / `consult` / `compact` / `status`）完全不使用 overlay。
- 若用户希望“在 chat 里改主题也同步到普通 pi”，属于后续独立决策（D3=B），本期不做。

### 1.3 关键事实与约束（已核对 `../pi` 源码）

1. `--agent-dir` 会把 `PI_CODING_AGENT_DIR` 设为该目录；settings、keybindings、themes、extensions、skills、sessions 都只从这一个目录读。
   - `packages/coding-agent/src/cli/agent-dir-arg.ts`
   - `packages/coding-agent/src/config.ts`
   - `packages/coding-agent/src/core/resource-loader.ts`
2. settings 只有 global（`agentDir/settings.json`）和 project（`cwd/.pi/settings.json`）两层，没有 include/overlay；`rteam chat` 的 `-na` 关闭 project 层。
   - `packages/coding-agent/src/core/settings-manager.ts`
   - `packages/coding-agent/src/main.ts`
3. pi 退出时打印的 resume 命令包含 `--agent-dir <当前 agentDir>`；因此 shadow `agentDir` 必须稳定存在。
   - `packages/coding-agent/src/modes/interactive/interactive-mode.ts`
4. `rteam` 从 pi 内部被调用时，`PI_CODING_AGENT_DIR` 可能指向员工目录。**不能把它当作操作者全局目录来源**；应使用 `--global-agent-dir`、`RTEAM_GLOBAL_AGENT_DIR`，默认 `~/.pi/agent`。
   - 复用 `src/scaffold.ts` 的 `defaultGlobalAgentDir()`，它已按这个优先级实现。
5. overlay 放在 `.rteam/runtime/` 下，受现有 `.rteam` 写保护约束，且 `.rteam/` 已被 `.gitignore` 忽略。
6. 员工生成的 `rteam-agent.ts` 使用静态 identity（workspace/company/employee），不依赖 `PI_CODING_AGENT_DIR`；overlay 不应改变 `RTEAM_*` env 与 handoff/compact-request 路径。

### 1.4 非目标（本期明确不做）

- 不修改 `../pi` 源码，不要求 pi > 1.7.0。
- 不把全局 `extensions` / `packages` / `skills` / `prompts` / `mcp.json` / `AGENTS.md` 载入员工。
- 不继承 model、thinking、tools、compaction、retry、session 等行为键。
- 不改变 `delegate` / `consult` / `compact` / `status` 的 RPC 启动参数。
- 不把 chat 内修改回写全局或员工 settings。
- 不为每个员工复制一份个人配置；个人展示层只存在于 per-operator overlay。
- 不引入后台服务或清理 daemon。

### 1.5 TG1 探查结论（已完成，GO）

报告：`plan/rteam-phase-3-task-group-1-report.md`（investigator，2026-11-28）。结论 **GO**：shadow `agentDir` 在 pi 1.7.0 下完整保留员工资源、session、静态 rteam identity、handoff/compact-request 路径与 generation 语义；展示层真实被 pi 读取；行为层未被全局覆盖；无需改 pi、员工 profile 或 RPC。

关键实测结论与对计划的修订：

1. **overlay 必须稳定不删**。resume 命令实际为：

   ```text
   pi --agent-dir <overlay> --session-dir <overlay>/sessions --session <id>
   ```

   删除 overlay 后实测 resume 失败（`No session found matching ...`）。`--session-dir` 也是 overlay 依赖点。
2. **`themes/` 必须是真实目录 + 逐文件 symlink/生成**；不能整目录 symlink，否则生成的全局主题会写进员工 profile。
3. **资源策略采用 TG1 建议的默认值：symlink 员工资源目录 + 文档说明**。员工 settings 的相对 `skills`/`extensions`/`themes` 条目在 overlay 下可直接加载，无需重写（TG1 PASS）。代价：员工有 skill 时，system prompt 的 skill `<location>` 变为 overlay 路径；显式 `--skill <员工目录>` 可恢复，但与 settings 条目并用会被 pi 去重成 overlay 路径（需同时移除/改写 settings 条目）。本期不实现显式资源 flags，作为未来选项。
4. **TUI 内行为键也会写 overlay**：`model`/`thinking` 等 `SettingsManager.set*` 会写 overlay `settings.json`，同时写 session entry；下次重建 overlay 时以员工值重置（符合 D3=A，但文档必须说明）。
5. **`PI_CODING_AGENT_DIR` 会传播给 chat 内的子进程**：嵌套 `pi` 会看到 overlay（展示层 + 员工资源 symlink）；RPC 路径仍显式重置为员工目录。
6. **resume 文本不含 rteam 限制**：只有 `--agent-dir`/`--session-dir`/`--session`，不含 rteam 的 `--tools` allowlist 与 `RTEAM_*`；这是既有行为，文档/验收只保证 session 可恢复。
7. **TG1 未实测**：真实 TUI 渲染、Windows 实机、`/reload`/fork；TG3 手工验收补做。`chat` 的 `--session` 仍为员工绝对路径；验收时不要用 `sessionFile` 字符串比对 overlay/员工路径。

TG2 实施以报告 §8 的“TG2 实施约束”为准；本计划下面的任务组已按上述结论修订。

---

## 2. 微观决策授权范围 (Micro-Decision Authority)

执行 AI 可以自行决定：

- overlay 的目录结构、文件命名、`meta.json` 字段；稳定路径中的 hash 生成方式。
- symlink / junction / hardlink / copy 的具体优先级与 Windows 回退策略。
- 原地更新 overlay 的原子写法（临时文件 + rename、symlink 同步、过期项清理）。
- 模块拆分（建议 `src/chat-presentation.ts`，也可拆成多个文件）。
- 展示键常量的代码组织；在 D1 边界内维护具体键列表。
- `keybindings.json` 合并、global `settings.themes` 路径绝对化、`themes/` 逐文件链的具体实现。
- 资源策略按 TG1 结论固定为 symlink + 文档；显式资源 flags 不在本期实现。
- warning 文案、`--json` 输出中 presentation 摘要的字段形状。
- 测试 fixture、fake-pi 扩展、Windows 回退的模拟方式。
- README/验收文档的排版与措辞。

以下不得自行变更：

- 不把任何行为键加入展示层（尤其 model/thinking/tools/compaction/session/resources）。
- 不加载全局 extensions/packages/skills/prompts/MCP/AGENTS。
- 不修改员工 `settings.json` 或全局 `settings.json`。
- 不在正常 chat 退出时删除稳定 overlay（会破坏 resume 命令）。
- 不改变 RPC 的 `--agent-dir` / `PI_CODING_AGENT_DIR`。
- 不提高 pi 最低版本，不修改 pi 源码。
- 不削弱 `.rteam` 写保护。
- 不把 `PI_CODING_AGENT_DIR` 作为全局展示层来源。

---

## 3. 异常与变动汇报机制 (Exception Handling)

执行 AI 在以下情况必须**停止后续实施**并汇报，不得静默绕过：

- pi 1.7.0 下 shadow `agentDir` 不能正确加载 settings/keybindings/themes，或 symlink 被解析到别处。
- chat 退出后打印的 resume 命令不能打开原 session，或 overlay/sessions 解析异常。
- `rteam-agent` 身份、`delegate`/`consult`、compaction handoff、generation restart 任一行为发生变化。
- 员工资源（extensions/skills/prompts/sessions/auth/models）在 overlay 下路径失效，且无法在不改 profile 的前提下修复。
- Windows 下 junction/hardlink 不可用，且 fallback 无法保留 keybindings/themes/terminal 等基本展示能力。
- 需要修改 pi 源码、提高 pi 最低版本、或修改员工 profile 才能继续。
- 测试或实测发现 RPC 行为、权限、锁、session 写入发生任何变化。

汇报文件：

```text
plan/rteam-phase-3-task-group-1-report.md   （探查报告，TG1 完成后必须写）
plan/rteam-phase-3-task-group-2a-report.md  （TG2A 实施报告）
plan/rteam-phase-3-task-group-2b-report.md  （TG2B 实施报告）
plan/rteam-phase-3-report.md                （最终验收报告，TG3 完成后写）
```

报告需包含：执行命令、环境、实际路径、观察结果、与计划的偏差、风险、go/no-go 建议。TG1 报告未确认前，TG2 不得开始。

---

## 4. 任务分组与难度评级 (Task Groups)

### 🔍 任务组 1：shadow `agentDir` 可行性探查（必须优先执行）

- **难度评级**：⭐⭐ [中等]
- **状态**：待执行。
- **目标**：在不动生产代码的前提下，用真实 pi 1.7.0 验证 D2=A 的关键假设，尤其是 resume 命令、身份、session/handoff、keybindings/themes、Windows 回退。
- **建议探查目录**：

  ```text
  .rteam/runtime/chat/probe/v1-<hash>/
  ```

  或临时工作区中的等价目录；探查结束后清理，不写入真实员工 profile。

- **行动项**：
  - [ ] 用真实员工（或临时测试员工）构造 shadow `agentDir`：
    - symlink 员工 `AGENTS.md`、`employee.json`、`extensions/`、`skills/`、`prompts/`、`sessions/`、`bin/`、`auth.json`、`models.json`、`models-store.json` 等顶层项；
    - 生成合并后的 `settings.json`（至少包含 `tuiMode: "regular"`、一个自定义 `theme`、`hideThinkingBlock` 等展示键，同时保留员工的 `defaultTools`、`compaction`、model 键）；
    - 生成合并后的 `keybindings.json`；
    - 生成合并后的 `themes/`。
  - [ ] 在 PTY 中分别以 `regular` / `fullscreen` 启动：

    ```bash
    pi --agent-dir <shadow> --session <employee current generation> --tools <allowlist>
    ```

    确认 TUI mode、theme、keybindings 实际生效；确认启动诊断没有资源路径错误。
  - [ ] 以 RPC 模式启动同一 shadow `agentDir`，确认：
    - `get_state` 正常；
    - `rteam` 扩展加载、身份常量正确；
    - 员工 session 文件仍写在员工 `sessions/`，不是 overlay 的新文件；
    - `RTEAM_HANDOFF_PATH` / compact-request 仍指向员工目录。
  - [ ] 退出 TUI，记录 pi 打印的 resume 命令；确认命令包含 `--agent-dir <shadow> --session <id>`，并且**在 chat 退出后仍能执行**、打开同一 session。
  - [ ] 在 TUI 中修改一个展示设置（如 theme/tuiMode），确认写入 overlay `settings.json`，员工/全局 settings 未被修改；再次生成 overlay 时确认以全局为准。
  - [ ] 在 TUI 中修改一个行为键（如 model/thinking），确认写入位置（overlay settings 或 session entry）、员工/全局 settings 未被修改，并记录下一次 `rteam chat` 的生效结果。
  - [ ] 在员工 settings 中加入一个相对路径的临时 skill/extension/theme，确认 overlay 下仍能加载（验证路径重写或 symlink 策略）。
  - [ ] 对比直接使用员工 `agentDir` 与 overlay 时的 system prompt / resource listing：检查 skill `<location>` 是否变成 overlay 路径、是否影响 prompt cache 或 RPC/chat 一致性。若差异不可接受，探查“symlink 资源目录”与“显式 `--skill` / `--prompt-template` / `--extension` 指向员工目录”两种策略，给出建议。
  - [ ] 验证来源解析：
    - `PI_CODING_AGENT_DIR` 指向员工目录时不被当作全局来源；
    - `--global-agent-dir` 与 `RTEAM_GLOBAL_AGENT_DIR` 生效；
    - 全局 `settings.json` 缺失/损坏时的行为。
  - [ ] Windows（如环境可用）验证目录 junction、文件 hardlink / symlink / copy；不可用时记录并验证 fallback 逻辑。
  - [ ] 验证 `--no-user-settings` 等价路径：直接使用员工 `agentDir`，行为与当前版本一致。

- **探查结论必须回答**：
  1. shadow `agentDir` 是否完整保留员工资源、session、handoff、身份和 compaction restart？
  2. resume 命令是否可用？overlay 是否必须稳定保留？
  3. keybindings/themes/展示 settings 是否真实生效？
  4. TUI 内的设置写入落在哪里？是否符合 D3=A？
  5. 相对资源路径与 Windows 回退是否可控？需要哪些实现约束？
  6. 是否出现必须改 pi / 改员工 profile 的阻塞？若有，停止并汇报。

- **⚠️ 探查汇报**：完成本任务组后，立即输出结论给用户，并写 `plan/rteam-phase-3-task-group-1-report.md`。**TG2 在用户/规划 AI 确认探查结论后再开始。**

---

### 📦 任务组 2：展示层 overlay 与 chat 集成（TG1 GO；分 2A/2B 执行）

- **难度评级**：⭐⭐⭐ [困难]
- **状态**：TG2A 待执行；TG1 报告 §8 为实施清单。
- **执行方式**：拆成两批，分别汇报，避免单次 RPC 超时：
  - **TG2A**：`src/chat-presentation.ts` + 单元测试（合并、来源、overlay 构造/重建、权限、themes 真目录）。
  - **TG2B**：`src/chat.ts` / `src/cli.ts` / `src/operations.ts` 集成 + 运行时/CLI/purge 测试。
- **目标**：实现稳定 shadow `agentDir`、展示层合并、CLI flags、fallback 和 purge 清理；不改变员工 profile 与 RPC。
- **建议实现**：

  1. **新模块** `src/chat-presentation.ts`（名称可微调）：
     - `PRESENTATION_SETTING_KEYS`：D1 的顶层展示键常量；
     - `resolvePresentationSource(employee, options)`：`--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`；拒绝 employeeDir 作为来源；不要读 `PI_CODING_AGENT_DIR`；
     - `loadGlobalPresentation(sourceDir)`：读取 `settings.json` / `keybindings.json` / `themes`；缺失/损坏返回 warnings；
     - `mergePresentationSettings({ global, employee, globalAgentDir, employeeDir })`：全局展示层为底，员工 settings 覆盖；保留员工行为键；
     - `mergeKeybindings(global, employee)`：对象浅合并，员工 action 优先；无效 JSON 跳过并 warning；
     - `buildPresentationOverlay(employee, source, options)`：生成/更新稳定目录，返回 `{ agentDir, mode, warnings }`；
     - `overlayPathFor(employee, source)`：`.rteam/runtime/chat/<employee>/v1-<hash8>/`；
     - `removePresentationOverlay(employee)`：供 `fire --purge` 使用；
     - `rewriteResourceEntries(...)`：本期只用于 global `settings.themes` 的路径绝对化（以及本地 `packages` 的可选处理）；employee 相对 `skills`/`extensions`/`themes` 在 symlink 模式下已验证可直接工作，不需要重写。保留 `+`/`-`/`!` 前缀。
     - `presentation.resourceMode`：固定为 `"symlink"`，供 `--json` 与诊断使用。
  2. **overlay 内容**：
     - 员工顶层项：symlink（Unix）/ junction（Windows 目录）/ hardlink 或 symlink（文件）；失败时 copy；copy 凭据文件时 warning。链 `AGENTS.md`、`employee.json`、`auth.json`、`models.json`、`models-store.json`、`bin/`、`sessions/`、`extensions/`、`skills/`；`prompts/`、`trust.json` 存在才链。**目录不 copy**（尤其 `sessions/`）：目录链接失败就 abort overlay 并走 fallback；只有普通文件允许 hardlink/copy 回退。
     - 生成文件：`settings.json`（0600）、`keybindings.json`（0600，若有）、`themes/`（**真实目录**；全局 `.json` 生成/链入，员工同名主题 symlink 覆盖，**不能整目录 symlink**）、`meta.json`（0600）。
     - 保留路径稳定；原地更新，使用临时文件 + rename；不整体删除稳定目录。
     - 过期 symlink/theme 文件清理；`meta.json` 记录 `sourceAgentDir`、`employeeDir`、`createdAt`、`updatedAt`、rteam version。
     - 资源策略：**symlink 员工资源目录 + 文档**（TG1 结论）；不实现显式 `--skill`/`--prompt-template`/`--extension`；`themes` 例外为真实目录 + 逐文件链。
  3. **chat 集成** `src/chat.ts`：
     - `ChatOptions` 增加 `globalAgentDir?: string`、`inheritUserSettings?: boolean`（默认 true）；
     - 获取员工锁后、进入 restart 循环前构建一次 overlay；
     - `runTui` 增加 `agentDir` 参数；`--agent-dir` 与 `PI_CODING_AGENT_DIR` 都指向 overlay；
     - `--session` 仍为员工 `currentGenerationPath` 绝对路径；**不要覆盖 `--session-dir`**，session 目录保持 overlay 默认（overlay/sessions symlink），resume 命令会带 `--session-dir <overlay>/sessions`；
     - `RTEAM_*`、cwd、`--tools`、handoff/compact 路径保持不变；
     - compaction restart 复用同一 overlay，不重新生成；
     - `inheritUserSettings === false` 时使用员工目录，不创建 overlay；
     - overlay 构建失败时：warning + 员工目录 + 尽力透传 `--tui-mode`/`--use-theme`；不要失败退出。
  4. **CLI** `src/cli.ts`：
     - `rteam chat` 增加 `--global-agent-dir <dir>`、`--no-user-settings`；
     - `CHAT_USAGE` / README / `rteam chat --help` 更新；
     - 复用 `defaultGlobalAgentDir()` 的 `RTEAM_GLOBAL_AGENT_DIR` 语义。
  5. **purge** `src/operations.ts`：
     - `fireEmployee({ purge: true, confirmPurge: true })` 删除 `.rteam/runtime/chat/<employee>/`（best-effort，不影响员工删除）；
     - 非 purge 的 `fire` 保留 overlay，保证 resume 命令仍可用。
  6. **`--json` 摘要**：
     - `ChatResult` 增加 `presentation: { mode: "overlay" | "fallback" | "off"; agentDir: string; resourceMode: "symlink" }`；
     - 默认 TUI 输出不变，只在 `--json` 中可见。

- **实现约束**：
  - 不修改员工 `settings.json` / `employee.json` / `AGENTS.md`。
  - 不修改全局 `settings.json` / `keybindings.json` / `themes/`。
  - 不加载全局 extensions/packages/skills/prompts/MCP/AGENTS。
  - 不改变 RPC 的 `runRpc` 参数。
  - 不新增运行时依赖（优先 Node 内置 `fs`/`crypto`/`path`）。
  - overlay 目录必须位于 `.rteam/runtime/` 下，受现有 guard 保护。

---

### ✅ 任务组 3：测试、文档与验收

- **难度评级**：⭐⭐ [中等]
- **状态**：待 TG2B 完成。
- **目标**：覆盖展示层合并、overlay 生命周期、resume 稳定性、fallback、purge 和 RPC 不变；更新用户文档。
- **行动项**：
  - [ ] 新增 `test/chat-presentation.test.ts`：
    - 合并：展示键继承、行为键不继承、员工覆盖、嵌套对象、数组替换、`themes` 合并；
    - `keybindings` 合并与无效 JSON；
    - 来源解析：flag / env / 默认 / `PI_CODING_AGENT_DIR` 忽略 / 员工目录拒绝；
    - overlay：symlink/junction/copy、生成文件权限、幂等重建、过期项清理、员工/全局文件不变；
    - `themes/` 必须是真实目录（生成全局主题 + 员工主题 symlink），不能整目录 symlink；断言员工主题目录不被写入；
    - 资源路径：global `settings.themes` 绝对化；employee 相对 skills/extensions/themes 在 symlink 下可加载；`+`/`-`/`!` 前缀；
    - `presentation.resourceMode === "symlink"`；
    - `fire --purge` 清理 overlay。
  - [ ] 扩展 `test/runtime.test.ts`：
    - 临时 global settings（tuiMode/theme/keybindings）下 chat 启动参数指向 overlay；
    - overlay settings 包含展示键，员工行为键保持；
    - 员工/全局 settings 未被修改；
    - `--session` 仍为员工 generation 文件，handoff env 仍为员工路径；
    - overlay 的 `sessions` 指向员工 sessions；resume 文本含 `--session-dir <overlay>/sessions`；
    - overlay 在 chat 退出后仍存在；
    - `inheritUserSettings: false` 指向员工目录；
    - 全局 settings 缺失/损坏时 fallback 不失败；
    - compaction restart 两次 TUI 使用同一 overlay；
    - RPC delegate/consult 仍使用员工目录。
  - [ ] 扩展 `test/cli.test.ts`：`chat --help`、`--global-agent-dir`、`--no-user-settings` 透传。
  - [ ] 扩展 `test/fixtures/fake-pi.mjs`：记录 `agentDir`、`PI_CODING_AGENT_DIR`、`RTEAM_HANDOFF_PATH`，便于断言。
  - [ ] 测试隔离：所有 chat 测试必须显式传 `globalAgentDir` 或 `RTEAM_GLOBAL_AGENT_DIR`，不得读取开发者真实 `~/.pi/agent`。
  - [ ] 手工验收（Linux，真实 TUI）：
    - 两个不同的全局配置（regular/fullscreen、不同 theme、不同 keybinding）分别启动 chat，确认界面不同；
    - 退出后复制 resume 命令，确认可恢复同一 session；
    - `rteam chat --no-user-settings` 恢复当前行为；
    - `rteam delegate` / `consult` 输出不受影响。
  - [ ] Windows（如可用）：junction/hardlink/copy 回退；否则在报告中标注未覆盖的环境与原因。
  - [ ] 文档：
    - README “Isolation and context” 增加/更新 chat 展示层说明；
    - 明确继承/不继承表、`--global-agent-dir`、`--no-user-settings`、`RTEAM_GLOBAL_AGENT_DIR`；
    - 说明 `.rteam/runtime/chat/...` 是稳定目录，删除会导致 resume 命令失效（含 `--session-dir`）；
    - 说明不加载全局 extensions/packages/skills/prompts/MCP/AGENTS；
    - 说明 chat 内改动不回写、全局是真源；chat 内 model/thinking 改动也会写 overlay 并在下次重建时重置；
    - 说明 `PI_CODING_AGENT_DIR` 会传播给 chat 内的子进程；
    - 说明 resume 文本不含 rteam `--tools`/`RTEAM_*`，只保证 session 可恢复；
    - 说明 Windows symlink 回退与 fallback；TUI 渲染/Windows 实机未在 TG1 验证，TG3 手工补做。
    - `docs/acceptance.md` 增加 Phase 3 验收矩阵。
  - [ ] 运行：

    ```bash
    npm run typecheck
    npm test
    npm run acceptance
    npm run release:check
    ```

  - [ ] 写 `plan/rteam-phase-3-task-group-2a-report.md`、`plan/rteam-phase-3-task-group-2b-report.md` 与 `plan/rteam-phase-3-report.md`。

---

### ⏸️ 任务组 4：pi 侧 layer 作为上游长期方向（本期不执行）

- **状态**：不纳入本期。
- **原因**：D2=A 选择 rteam 侧实现，兼容 pi 1.7.0；pi 侧 `--settings-overlay` / agent layer 虽更干净（`agentDir` 保持员工目录，resume/auth 天然正确），但需要 pi 发版并提高 rteam 最低版本。
- **未来触发条件**：用户明确要求把该能力做成 pi 原生特性，或 rteam 决定提高 pi 最低版本时，再单独规划。

---

## 5. 验收标准 (Acceptance Criteria)

- [ ] 两个不同操作者的全局展示配置（tuiMode/theme/keybindings/terminal）在 `rteam chat` 中分别生效；代码与计划中不硬编码任何个人值。
- [ ] 员工 `settings.json` 显式展示键覆盖全局；员工行为键（model/thinking/tools/compaction/session）不被全局覆盖。
- [ ] 员工 `settings.json`、`employee.json`、`AGENTS.md` 在 chat 前后无变化。
- [ ] 全局 `settings.json`、`keybindings.json`、`themes/` 在 chat 前后无变化。
- [ ] chat 退出后打印的 resume 命令可执行，并打开同一 session（含 `--session-dir <overlay>/sessions`）；删除 overlay 后 resume 失败的既有约束已文档化。
- [ ] `themes/` 是真实目录；生成全局主题不会写入员工主题目录。
- [ ] compaction handoff / generation restart / session 写入 / `rteam-agent` 身份与当前版本一致。
- [ ] `delegate` / `consult` / `compact` / `status` 不受展示层影响（仍用员工 `agentDir`）。
- [ ] `--no-user-settings` 完全恢复当前行为。
- [ ] 全局 settings 缺失/损坏时 chat 仍可启动，warning 清晰；不阻塞。
- [ ] Windows 无 symlink 权限时有可用回退，或文档明确标注限制。
- [ ] 不加载全局 extensions/packages/skills/prompts/MCP/AGENTS。
- [ ] `npm run typecheck`、`npm test`、`npm run acceptance`、`npm run release:check` 全部通过。
- [ ] `fire --purge` 清理对应 overlay；普通 `fire` 保留 overlay 以支持 resume。

---

## 6. 风险与已知限制

- **resume 命令依赖稳定 overlay**：删除 `.rteam/runtime/chat/...` 会使旧 resume 命令失效（含 `--session-dir`）；文档必须说明。`fire --purge` 会主动删除。
- **`themes/` 不能整目录 symlink**：必须是真实目录 + 逐文件链/生成，否则生成主题会写穿员工 profile（TG1 已实测该陷阱）。
- **chat 内设置修改不持久**：D3=A 的设计结果；全局是唯一真源。若用户需要持久化，走后续 D3=B 决策。
- **多操作者共享员工 profile**：overlay 按 `sourceAgentDir` hash 区分展示偏好，但 `auth.json`/`models.json`/sessions 仍按员工 profile 共享；这是既有模型，不在本期改变。
- **相对资源路径**：TG1 已确认 symlink 模式下 employee 相对 skills/extensions/themes 可直接加载；仍需处理 global `settings.themes` 的路径绝对化。本地 `packages` 的边缘路径重写不在本期强制。
- **Windows**：TG1 未在 Windows 实机验证；目录 junction/文件 hardlink/symlink 权限差异，回退到 copy 时凭据文件有明文风险，沿用现有 warning 语义。TG3 需补测或明确标注。
- **主题热重载**：overlay/themes 是生成目录；全局主题在 chat 运行中变化不会自动热重载，下次 chat 生效。可接受。
- **资源路径可能进入 system prompt**：pi 的 skills prompt 包含 `<location>`；symlink 模式下 skill 路径会变成 overlay 路径，可能使 chat 与 RPC 的 system prompt/prefix 不同。TG1 已确认只影响员工有 skill 时的前缀/cache；本期接受为 chat-only 已知差异并写入文档；显式资源 flags 作为未来选项。
- **chat 内行为键修改也不落员工**：D3=A 下，TUI 里的 model/thinking/settings 修改只写 overlay，下次 `rteam chat` 重新生成时以员工配置为准；session 内已有的 model/thinking 变更仍按 pi session 语义生效。这是本方案的副作用，文档需说明。
- **`--no-user-settings` 会写员工 settings**：该模式等价于当前行为，TUI 的设置修改会落到员工 `settings.json`；若只想临时改，应使用默认 overlay 模式。
- **resume 命令不包含 rteam `--tools`/`RTEAM_*`**：pi 打印的文本 resume 命令只带 `--agent-dir`/`--session-dir`/`--session`，不包含 rteam 计算的强制工具白名单，也不会设置 `RTEAM_*`（`managedHandoff()` 关闭）；这是既有行为，本期不改变，文档/验收只保证 session 可恢复。
- **`PI_CODING_AGENT_DIR` 传播**：pi 会把它传给子进程；TG1 已实测 chat 内的子 pi 会看到 overlay。RPC 路径仍显式重置为员工目录。
- **overlay 旧版本**：路径含 `v1-`，未来格式变化可并存；旧目录由 `fire --purge` 或手工清理。

---

## 7. 执行顺序

```text
TG1 探查（已完成，GO）
  → plan/rteam-phase-3-task-group-1-report.md
TG2A 展示层模块 + 单元测试
  → 汇报后再进入 TG2B
TG2B chat/CLI/purge 集成 + 运行时测试
  → plan/rteam-phase-3-task-group-2b-report.md
TG3 测试/文档/手工验收
  → plan/rteam-phase-3-report.md
```

TG1 已通过；TG2A 若发现报告 §8 的约束无法满足，停止并回到规划，不进入 TG2B。
