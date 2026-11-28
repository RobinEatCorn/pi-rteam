# rteam Phase 3 — TG2B 实施报告（chat 集成 / CLI / purge）

> 计划：`plan/rteam-phase-3-chat-presentation.md`【任务组 2 → TG2B】
> 依据：TG1 报告 §8、TG2A 报告 §6、`src/chat.ts` / `src/cli.ts` / `src/operations.ts`
> 范围：把 `src/chat-presentation.ts` 接进 `rteam chat`。未改 `src/rpc.ts`、README/docs、员工 profile、`.rteam`、`~/.pi/agent`；未 commit。
> `dist/` 已按任务要求重新编译（tracked artifact，TG3 会跑 `check-dist`）。

---

## 1. 改动文件

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `src/chat.ts` | 修改 | `ChatOptions.globalAgentDir` / `inheritUserSettings`、`ChatResult.presentation`、overlay 构建与 fallback、`runTui` 使用 overlay agentDir |
| `src/cli.ts` | 修改 | `chat` 新增 `--global-agent-dir` / `--no-user-settings`，usage 与透传 |
| `src/operations.ts` | 修改 | `fire --purge` best-effort 删除 `.rteam/runtime/chat/<name>` |
| `test/fixtures/fake-pi.mjs` | 修改 | `start` 日志新增 `agentDir`、`envAgentDir`、`rteamHandoff` |
| `test/runtime.test.ts` | 修改 | 现有 chat 测试显式传 `globalAgentDir`（隔离真实 `~/.pi/agent`） |
| `test/cli.test.ts` | 修改 | chat 调用加 `--global-agent-dir`、断言 `presentation`、新增 CLI presentation 测试 |
| `test/chat-presentation-integration.test.ts` | 新增 | 8 个 chat 集成测试（overlay / off / fallback / restart / RPC / purge） |
| `dist/**` | 重新编译 | `chat`、`cli`、`operations` + 新增 `chat-presentation`；`check-dist` 通过 |

---

## 2. `src/chat.ts`

### 2.1 类型

```ts
export interface ChatOptions {
  piCommand?; env?; maxRestarts?; onWait?;
  globalAgentDir?: string;        // --global-agent-dir
  inheritUserSettings?: boolean;  // false => --no-user-settings
}

export interface ChatPresentationSummary {
  mode: "overlay" | "fallback" | "off";
  agentDir: string;
  resourceMode: PresentationResourceMode;   // "symlink"
}

export interface ChatResult { ...; presentation: ChatPresentationSummary }
```

### 2.2 构建顺序（拿锁后、restart 循环前，只一次）

1. 重新 `loadEmployee` 并检查 `active`；
2. `ensureRteamAgentExtension(...)`（保证 `extensions/` 存在），`skippedCustom` warning 只打印一次；
3. `resolveChatPresentation(first, options)`：
   - `inheritUserSettings === false` → `off`（agentDir=员工目录），不创建任何目录；
   - `resolvePresentationSource(...)`；`mode:"off"` 时打印非 info warnings 并返回 off；
   - `loadGlobalPresentation(source.agentDir)`（供 fallback flags）；
   - `buildPresentationOverlay(employee, source)`；打印 `overlay.warnings` 中 `severity !== "info"` 的项（前缀 `rteam: warning:`）；
   - `mode:"overlay"` → overlay；
   - `failed === true` → `fallback`，agentDir=员工目录，flags：`--tui-mode <regular|fullscreen>`、`--use-theme <theme>`（字符串且不含 `/`，避免 `light/dark` 组合名）、`--theme <globalAgentDir>/themes`（存在时）；
   - 否则 `off`。
4. 循环内仍调用 `ensureRteamAgentExtension`（保持最新，不重复打印 warning），但**不重建** presentation。

### 2.3 `runTui`

```text
pi -na --agent-dir <presentation.agentDir> --session <employee.currentGenerationPath>
   --tools <allowlist> [fallback flags] [-- <initialPrompt>]
env: PI_CODING_AGENT_DIR=<presentation.agentDir>; RTEAM_* / cwd / handoff 路径不变
```

- **不传 `--session-dir`**（保持 pi 默认 = overlay/sessions symlink → 员工 sessions；resume 命令仍按 TG1 结论带 `--session-dir <overlay>/sessions`）。
- restart 复用同一 `ResolvedPresentation`；`--agent-dir` 在两次 TUI start 中相同（已测）。
- 返回结果带 `presentation`，`--json` 自然输出。

---

## 3. `src/cli.ts`

```text
Options:
  --max-restarts <n>         Maximum automatic generation restarts (default: 8)
  --global-agent-dir <dir>   Operator presentation/credential source (default: ~/.pi/agent)
  --no-user-settings         Disable operator presentation inheritance for this chat
  --json                     Print a summary after the TUI exits
```

- `parseCommand` 增加 `"global-agent-dir": {type:"string"}`、`"no-user-settings": {type:"boolean"}`。
- 透传：`globalAgentDir: resolve(value)`；`inheritUserSettings: false` 仅在 `--no-user-settings` 时设置（保持默认 true）。
- 非 TTY 检查、`maxRestarts`、退出码/输出逻辑不变。

---

## 4. `src/operations.ts`

`fireEmployee(..., {purge:true, confirmPurge:true})`：员工目录删除成功后，`try { removePresentationOverlay(employee) } catch {}`（best-effort，失败不影响 purge 成功）。普通 `fire` 不删除 overlay（保证 resume 命令仍可用）。

---

## 5. 测试

新增/更新覆盖：

| 测试 | 断言 |
| --- | --- |
| `chat runs the TUI on a stable presentation overlay` | `presentation.mode="overlay"`；`--agent-dir`/`PI_CODING_AGENT_DIR` 均为 `.rteam/runtime/chat/alice/v1-<8hex>`；`--session` 仍是员工 generation 文件且**无** `--session-dir`；`RTEAM_HANDOFF_PATH` 仍指向员工 `sessions/handoff.json`；overlay settings 含 `tuiMode/theme/hideThinkingBlock` 且无 `defaultModel/sessionDir`、`defaultTools` 保持员工值；keybindings/themes 生成；员工与全局 settings 哈希不变；chat 退出后 overlay 仍存在 |
| `inheritUserSettings:false ...` | `presentation.mode="off"`、agentDir=员工目录、`--agent-dir`/env 均为员工目录、不创建 `.rteam/runtime` |
| `chat still starts when the operator has no presentation settings` | 全局只有 auth/models → `mode="off"`、chat 正常退出 |
| `a failed overlay build falls back ...` | 把 `.rteam/runtime` 变成普通文件 → `mode="fallback"`、agentDir=员工目录、args 含 `--tui-mode regular`/`--use-theme probe-theme`/`--theme <global>/themes`，stderr 有 `rteam: warning:` |
| `compaction restart reuses the same presentation overlay` | handoff 触发一次 restart，两次 TUI start 的 `agentDir`/`envAgentDir` 完全相同且等于最终 `presentation.agentDir` |
| `delegate still runs RPC on the employee agentDir` | RPC `--agent-dir` 与 env 均为员工目录（不受展示层影响） |
| `fire --purge removes the chat overlay` | purge 后 `.rteam/runtime/chat/alice` 与员工目录都不存在 |
| `ordinary fire keeps the overlay ...` | 普通 fire 后 overlay 仍在 |
| `test/cli.test.ts` 新测试 | `chat --help` 含两个新 flag；`chat --json` 输出 `presentation`（overlay 路径形状）；`--no-user-settings` → `mode:"off"` + 员工目录；fake-pi 两次 start 的 agentDir 分别对应 overlay/员工目录 |
| 现有 `runtime.test.ts` / `cli.test.ts` chat 测试 | 显式 `globalAgentDir`/`--global-agent-dir`，不再依赖真实 `~/.pi/agent`；`presentation.mode="off"`（测试全局目录无 settings.json） |

验证命令与结果（Linux/WSL2，Node v24.16.0）：

```text
$ npm run typecheck
> tsc -p tsconfig.json --noEmit          （通过）

$ npm run compile
> tsc -p tsconfig.json && chmod +x dist/cli.js   （通过）

$ npx tsx --test test/*.test.ts
ℹ tests 120   ℹ pass 120   ℹ fail 0   ℹ duration_ms 42784

$ npm run check-dist
check-dist: dist/ matches a clean build of src/.     （通过）
```

---

## 6. 未覆盖 / 已知限制

1. **真实 TUI 未实测**：集成测试用 `test/fixtures/fake-pi.mjs` 校验参数与环境；`tuiMode`/theme/keybindings 的视觉生效仍留 TG3 手工验收。
2. **Windows**：junction/hardlink/copy 回退未在 Windows 实机验证（TG1/TG2A 已标注）。
3. **`--theme` fallback flag 语义**：fallback 时同时传 `--use-theme` 与 `--theme <global>/themes`；若全局主题目录里有同名主题，优先级由 pi 决定（fallback 仅为“尽力保留展示”）。
4. **overlay 属主/并发**：假定同一员工由既有员工锁串行化；两个 chat 并发同一员工会在锁上等待。
5. **`fire --purge` 只删 `<runtime>/chat/<employee>`**，不会清理 `runtime/chat` 下的其它员工或旧 hash 目录（按员工粒度设计）。
6. **`--json` 中 `presentation.agentDir` 是稳定目录**：删除它会让 pi 打印的 resume 命令失效（TG1 结论），文档留 TG3。

---

## 7. TG3 注意事项

1. **README / docs**：新增继承/不继承表、`--global-agent-dir`、`--no-user-settings`、`RTEAM_GLOBAL_AGENT_DIR`；说明 `.rteam/runtime/chat/...` 是稳定目录（删除破坏 resume）、chat 内改动不回写、嵌套 `pi` 会继承 overlay、Windows 回退。
2. **验收矩阵**（`docs/acceptance.md`）：两个不同全局配置分别启动 chat（regular/fullscreen、不同 theme/keybinding）、复制 resume 命令恢复 session、`--no-user-settings` 恢复旧行为、`delegate/consult` 不受影响、`fire --purge` 清理 overlay、普通 fire 保留 overlay。
3. **手工 TUI 验收**需真实终端；`RTEAM_ALLOW_NON_TTY=1` 仅用于测试。
4. **`npm run release:check`**：本轮已跑 `typecheck`/`compile`/`check-dist`/全量测试；release 前补 `npm pack --dry-run`。
5. **文档需明确**：resume 命令不含 rteam `--tools` 与 `RTEAM_*`（TG1 结论）；fallback 只在 overlay 构建失败时出现，stderr 有清晰 warning。
6. **不要**在普通 chat 退出或 restart 时清理 overlay；只有 `fire --purge` 删除。
7. TG3 若新增 chat 测试，继续显式传 `globalAgentDir`，避免读开发者真实 `~/.pi/agent`。

---

## 8. 结论

TG2B 完成：`rteam chat` 默认使用按操作者生成的稳定 shadow `agentDir`（fallback/off 语义清晰、restart 复用、resume 依赖保持），CLI 暴露 `--global-agent-dir` / `--no-user-settings` 与 `--json` 摘要，`fire --purge` 清理 overlay；RPC 路径未改。typecheck / compile / 120 个测试 / check-dist 全部通过。可进入 TG3。
