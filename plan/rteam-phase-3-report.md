# rteam Phase 3 — chat 操作者展示层适配（最终报告）

> 计划：`plan/rteam-phase-3-chat-presentation.md`
> 状态：**自动化部分完成（GO）**；真实 TUI 与 Windows 实机为**待操作者验收**（未在 agent 内启 PTY）。
> 未修改 `.rteam/`、员工 profile、`~/.pi/agent`；未 commit。

---

## 1. 阶段目标与宏观决策

让 `rteam chat` 在不改 pi、不改员工 profile、不改变 RPC 行为的前提下，按当前操作者的全局 pi 配置呈现 TUI。

| 决策 | 取值 | 含义 |
| --- | --- | --- |
| D1 | **A** | 只继承展示/交互层；model/thinking/tools/compaction/session/resources 完全隔离 |
| D2 | **A** | rteam 侧为每个操作者生成稳定 shadow `agentDir`（overlay），兼容 pi 1.7.0 |
| D3 | **A** | 仅 `chat`；全局配置是唯一真源；chat 内的改动不回写全局/员工 |

---

## 2. 任务组结论（链接）

| 任务组 | 报告 | 关键结论 |
| --- | --- | --- |
| TG1 探查 | `plan/rteam-phase-3-task-group-1-report.md` | shadow `agentDir` 在 pi 1.7.0 下可行；settings/keybindings/themes 真实生效；session/handoff/静态 identity/RPC 不受影响；resume 命令实测可用但依赖稳定 overlay；`themes/` 必须真实目录；skill `<location>` 会变成 overlay 路径 |
| TG2A 模块 | `plan/rteam-phase-3-task-group-2a-report.md` | `src/chat-presentation.ts`：来源解析、加载、合并、overlay 构造/重建、purge；21 个单测。Review follow-up 后改为**动态链接员工全部顶层资源**并拒绝任意员工 profile 作为来源 |
| TG2B 集成 | `plan/rteam-phase-3-task-group-2b-report.md` | `chat` 使用 overlay + fallback + `presentation` 摘要；CLI 新 flags；`fire --purge` 清理 overlay；RPC 不变 |

`plan/rteam-phase-3-task-group-2a-report.md` §8 记录了 review follow-up；本报告 §5 汇总最终状态。

---

## 3. 交付文件

**新增**

- `src/chat-presentation.ts` — 展示层来源/合并/overlay/purge 模块。
- `test/chat-presentation.test.ts` — 21 个模块单测。
- `test/chat-presentation-integration.test.ts` — 9 个 chat 集成测试。
- `plan/rteam-phase-3-report.md` — 本报告。

**修改**

- `src/chat.ts` — `globalAgentDir`/`inheritUserSettings`、overlay/fallback、`presentation` 摘要、restart 复用；来源解析读取 `options.env`（planner 修复）。
- `src/cli.ts` — `chat --global-agent-dir` / `--no-user-settings`，usage 与透传。
- `src/operations.ts` — `fire --purge` best-effort 删除 `.rteam/runtime/chat/<employee>`。
- `src/chat-presentation.ts` — 动态顶层链接、任意员工源拒绝、显式来源缺失用 warning（planner 修复）。
- `test/fixtures/fake-pi.mjs` — `start` 日志新增 `agentDir`/`envAgentDir`/`rteamHandoff`。
- `test/runtime.test.ts`、`test/cli.test.ts` — chat 测试隔离到临时全局目录，新增 flags/`presentation` 断言。
- `README.md`、`docs/acceptance.md`、`dist/**`（重新编译的 tracked artifact）。

---

## 4. 测试与检查（实际运行结果）

环境：Linux/WSL2，Node.js 24.16.0，pi 1.7.0。

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ |
| `npm run compile` | ✅（`dist/` 重新生成） |
| `npx tsx --test test/*.test.ts` | ✅ **121/121**，0 fail（约 39s） |
| `npm run check-dist` | ✅ `dist/ matches a clean build of src/` |
| `npm run release:check` | ✅（typecheck + check-dist + `npm test` + compile + `npm pack --dry-run`，tarball 244.9 kB / 119 files） |
| `npm run acceptance` | ✅ PASS（fake-pi：init/recruit、delegate、consult、status、manual compact、自动 compaction、RPC `compact_self`、chat handoff restart、permissions/tools） |

`npm run test:install` 按计划**未运行**（安装矩阵与本次改动无关）。

自动化覆盖（Phase 3 相关）：

- 展示键白名单不含任何行为键；员工覆盖；嵌套深合并/数组替换；`themes` 路径绝对化与 `+`/`-`/`!` 前缀；keybindings 合并与非法 JSON。
- 来源优先级 `--global-agent-dir` > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`；`PI_CODING_AGENT_DIR` 被忽略；员工目录/任意员工 profile/整个 `employees/` 被拒绝；显式来源缺失为 warning。
- overlay：动态链接全部员工顶层资源（`mcp.json`、`SYSTEM.md`、`APPEND_SYSTEM.md`、`CLAUDE.md`、自定义文件/目录）、themes 真实目录 + 员工同名覆盖、0700/0600、幂等重建与过期清理、symlink→hardlink→copy 回退、`removePresentationOverlay`。
- chat 集成：overlay 路径形状、`--agent-dir`/`PI_CODING_AGENT_DIR` 指向 overlay、`--session` 仍为员工 generation、无 `--session-dir`、`RTEAM_HANDOFF_PATH` 不变、员工/全局哈希不变、overlay 退出后保留、restart 复用同一 overlay、`--no-user-settings`/空操作者配置保持员工目录、构建失败走 fallback 并带展示 flags、RPC 仍用员工目录、purge 删除/普通 fire 保留。
- CLI：`chat --help` 含新 flags、`chat --json` 含 `presentation`、`--no-user-settings` 透传。

---

## 5. 与计划的偏差（最终状态）

1. **`themes/` 用真实目录 + 逐文件链接**，而不是整目录 symlink；否则生成主题会写进员工 profile（TG1 实测）。
2. **resume 命令比计划多一个 `--session-dir`**：`pi --agent-dir <overlay> --session-dir <overlay>/sessions --session <id>`；这也是 overlay 稳定性的第二个依赖点（删除 overlay 后实测 `No session found matching ...`）。
3. **`resourceMode` 固定 `"symlink"`**（TG1 结论）；未实现显式 `--skill`/`--prompt-template`/`--extension` 资源 flags。
4. **skill `<location>` 差异**：员工有 skill 时，chat 的 system prompt 用 overlay 路径，RPC 用员工路径；只影响 prompt 前缀/cache，不影响功能。
5. **员工顶层链接是动态的**（review follow-up）：不再使用固定清单；`mcp.json`/`SYSTEM.md`/`APPEND_SYSTEM.md`/`AGENTS.override.md`/`CLAUDE.md`/自定义项/缓存目录都会链接；生成项 `settings.json`/`keybindings.json`/`themes`/`meta.json` 例外。
6. **来源解析拒绝任意员工 profile**：除当前员工目录外，`<companyDir>/employees/` 下任何目录都不能作为操作者全局源。
7. **planner 的两个小修复（最终状态）**：
   - `src/chat.ts` 把 `options.env` 传给 `resolvePresentationSource`（`env: { ...process.env, ...options.env }`），测试可通过 `RTEAM_GLOBAL_AGENT_DIR` 注入来源，不再依赖进程环境；
   - `src/chat-presentation.ts` 对**显式**指定的来源（flag 或 `RTEAM_GLOBAL_AGENT_DIR`）缺失时用 `warning`，默认 `~/.pi/agent` 缺失仍是 `info`（新装机器不噪音）；
   - 新增集成测试 `chat uses RTEAM_GLOBAL_AGENT_DIR when no --global-agent-dir is passed`（overlay 生效、`--agent-dir` 与 `presentation.agentDir` 一致）。最终测试数为 121。
8. **`--json` 摘要**：`ChatResult.presentation = { mode: "overlay" | "fallback" | "off", agentDir, resourceMode: "symlink" }`。
9. **fallback 语义**：`overlay.failed === true` 才报告 `fallback`；“操作者没有展示内容”是 `off`，不会传展示 flags。

---

## 6. 待办（未完成，不得视为通过）

1. **真实 TUI 手工验收**（需操作者在真终端执行；TG3 未启 PTY）：
   - 两套全局配置（regular/fullscreen、不同 theme、不同 keybinding）视觉不同；
   - 员工 settings 展示键覆盖全局；
   - `--no-user-settings` 恢复旧行为；
   - 退出后复制 resume 命令恢复同一 session；
   - chat 内改 theme/tuiMode 或 model/thinking 只写 overlay，不写全局/员工，下次 chat 重置；
   - `delegate`/`consult` 不受影响；
   - 全局 extensions/skills/prompts/AGENTS 不泄漏。
   清单见 `docs/acceptance.md` §8.2（全部标 ⏳ pending）。
2. **Windows 实机**：junction / hardlink / copy 回退与权限未在 Windows 验证（Linux 上仅覆盖逻辑与失败注入）。
3. 若后续需要“chat 与 RPC 的 skill 路径完全一致”，再单独决策显式资源 flags（本期非目标）。

---

## 7. 风险与已知限制

- **stable overlay 必须保留**：删除 `.rteam/runtime/chat/<employee>/v1-<hash8>/` 会使旧的 resume 命令失效（`--agent-dir` 与 `--session-dir` 都指向它）。正常 chat 退出/restart/普通 `fire` 保留；`fire --purge` 删除。
- **chat 内改动不持久**：展示键与 model/thinking 写 overlay（model/thinking 也写 session），下次 chat 以全局/员工为准；`--no-user-settings` 是唯一会写员工 `settings.json` 的模式。
- **resume 提示不是 rteam 启动器**：只有 `--agent-dir`/`--session-dir`/`--session`，不含 rteam `--tools` 与 `RTEAM_*`；恢复的是 session，不是工具白名单/handoff 策略。
- **嵌套 pi 继承 overlay**：`PI_CODING_AGENT_DIR` 传给 chat 子进程；RPC 路径仍显式重置为员工目录。
- **skill `<location>` 差异**：只影响 chat 与 RPC 的 prompt 前缀/cache 身份。
- **主题热重载**：overlay `themes/` 是生成物；全局主题修改下次 chat 生效。
- **多操作者**：各自 hash overlay，但 `auth.json`/`models.json`/`sessions/` 仍按员工 profile 共享。
- **Windows**：目录不 copy（避免分叉 sessions），目录链接失败即 fallback；文件回退可能明文复制凭据并 warning。
- **overlay 清理粒度**：`fire --purge` 只删该员工的 runtime root；旧 hash 目录需手工清理。

---

## 8. 结论

Phase 3 的自动化交付完成：`rteam chat` 默认按操作者继承展示层，RPC 与员工 profile 不受影响；typecheck、compile、121 个测试、check-dist、release:check、acceptance 全部通过。**真实 TUI 与 Windows 实机仍待操作者验收**，`docs/acceptance.md` §8.2 已列出 pending 清单。
