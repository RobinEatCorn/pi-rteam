# rteam Phase 1 · 任务组 6 实施报告

> 状态：任务组 6 已完成；Phase 1 文档与验收完成。
> 日期：2026-11-28。
> 环境：Linux，Node.js 24.16.0，pi 1.7.0。
> 真实模型：`deepseek/deepseek-flash`。
> 实现/文档提交：`076448e`（`feat: complete rteam phase 1 documentation and acceptance`）。
> 本报告随后作为独立文档提交保存。
> 范围：README 完整化、中性示例、端到端验收清单、可执行验收脚本、PATH/`npm link` 验证、任务组 1 残余验证记录。

---

## 0. 结论摘要

任务组 6 补齐了 Phase 1 面向用户的部分：

- README 从阶段性说明扩展为完整使用者文档，覆盖安装、目录、所有 CLI、权限、严格工具 allowlist、`-na` 隔离、RPC、cancel、compact/代际/cache、已知限制。
- 新增 `examples/` 中性员工示例，不预设岗位或汇报关系。
- 新增 `docs/acceptance.md`，覆盖任务组 6 要求的所有端到端验收项和任务组 1 残余验证结果。
- 新增 `scripts/acceptance.sh` 与 `npm run acceptance`，使用 fake-pi 做确定性验收，不需要网络或模型凭据。
- 修复 `npm link` / symlink 启动时 CLI 入口识别失败的问题；新增回归测试。
- 完成真实 flash 验证：RPC `compact_self`、consult 快照隔离、真实扩展 UI confirm 自动取消、临时目录清理。
- 测试从 79 项增加到 **80 项**，全部通过。

没有修改 pi 核心代码。

---

## 1. 交付物

### 1.1 文档

```text
README.md                         完整使用者文档
docs/acceptance.md                端到端验收清单与真实模型记录
examples/README.md                中性配置 walkthrough
examples/neutral-employee/AGENTS.md
examples/neutral-employee/settings.json
examples/neutral-employee/skills/example-skill/SKILL.md
```

### 1.2 脚本

```text
scripts/acceptance.sh             fake-pi 端到端验收
package.json                      npm run acceptance
```

### 1.3 代码修复

```text
src/cli.ts                        npm link / symlink 入口识别
test/cli.test.ts                  symlink 入口回归测试
```

### 1.4 计划更新

```text
plan/rteam-phase-1.md             任务组 6、任务组 1 残余项标记完成
```

---

## 2. README 覆盖内容

README 现在包含：

1. 安装与 PATH
   - Node >= 20、pi >= 1.7.0；
   - `npm install`、`npm run build`、`npm link`；
   - 全局安装备选；
   - `npm run acceptance`；
   - `RTEAM_PI_BIN`。
2. 快速开始
   - init / recruit / list / show / delegate / consult / compact / history / status / chat。
3. rteam 能力边界
   - 做什么、不做什么；
   - 不预设职责。
4. `.rteam` 目录结构
   - 每个员工就是 pi `agentDir`；
   - `employee.json` 权威；
   - 不要手工覆盖生成文件。
5. 所有 CLI 命令
   - 每个命令的选项、语义、示例；
   - human 权限与危险操作确认；
   - exit code。
6. 权限模型
   - `delegate` / `consult` / `compactSelf` / `compactOthers` / `manage`；
   - 默认值；
   - `compactSelf` 与 `compactOthers` 的边界；
   - 禁止 delegate 给自己。
7. 严格工具 allowlist
   - `settings.defaultTools` 的 pi 语义；
   - `employee.json.tools` 的 allow/deny/extensions；
   - `rteam` 强制加入；
   - 未知工具诊断；
   - 配置示例。
8. 隔离
   - `--agent-dir`；
   - 必须 `-na`；
   - 工作区 `.pi` 被忽略；
   - 工作区根 `AGENTS.md` 仍会加载；
   - auth/models 软链接与复制回退。
9. RPC 执行与取消
   - `pi --mode rpc`；
   - JSONL 帧、UI 自动取消；
   - RPC abort、SIGTERM/SIGKILL；
   - 最终答复/usage/error/length/aborted 判断。
10. compact、代际与 cache
    - 自动 compact 默认关闭；
    - 每个实际 compact 一代；
    - RPC supervisor mid/post-run；
    - TUI handoff/restart；
    - B2 构造和 current pointer fallback；
    - generation 记录；
    - prompt cache 是 provider best-effort，rteam 不控制 TTL。
11. `compact_self`
    - TUI 安全点；
    - RPC task-boundary request；
    - JSON/print 明确拒绝；
    - D2 推荐路径。
12. 员工侧 `rteam` 工具
    - action/权限矩阵；
    - wrapper 身份；
    - write/edit 和 bash guard。
13. 已知限制
    - bash 不是安全边界；
    - 凭据可读；
    - OAuth refresh 竞争；
    - Windows symlink；
    - provider cache TTL；
    - 连续 compact/重启；
    - 同 chunk 多 post-run compaction 边界；
    - RPC `compact_self` 的 task-boundary 语义；
    - consult 临时目录 SIGKILL 残留；
    - 外部 pi 不受锁；
    - 工作区 AGENTS；
    - TTY 要求；
    - 无多公司/凭据代理。

---

## 3. 中性示例

`examples/neutral-employee/` 只展示如何配置，不暗示岗位：

- `AGENTS.md`：明确“operator 定义 purpose/tools/permissions，不要假设固定角色/manager/reporting”。
- `settings.json`：模型、`defaultTools`、关闭自动 compaction。
- `skills/example-skill/SKILL.md`：一个中性的验证清单占位 skill。
- `examples/README.md`：
  - 使用 `rteam recruit` 创建 profile；
  - 再复制/合并示例设置；
  - 不要复制 `employee.json`；
  - 权限、工具、模型、技能、compact 的配置示例。

示例使用 `deepseek/deepseek-flash`，并提示可替换为任意可用模型。

---

## 4. 验收脚本

`scripts/acceptance.sh` 是确定性验收，不依赖模型：

```bash
npm run acceptance
```

步骤：

1. `npm run typecheck`
2. `npm test`（80 项）
3. `npm run build`
4. 检查 `dist/cli.js` 可执行
5. 临时 company：
   - init / recruit / show；
   - 严格 allowlist：`rteam` 存在，`bash` 被 deny；
   - delegate；
   - consult + 目标 session hash 不变；
   - status；
   - manual compact → generation 2；
   - history；
   - fake automatic mid-run compaction → generation 2 + one restart；
   - fake RPC `compact_self` request → generation 2；
   - fake TUI handoff → chat restart → generation 3；
   - permission update 持久化检查。

最终输出：

```text
acceptance: PASS
```

脚本中的 fake-pi 与测试使用同一进程边界；不会访问网络。

---

## 5. PATH 与 symlink 入口修复

`npm link` 后执行 `rteam --help` 最初没有输出。原因是：

- npm link 生成的 `bin/rteam` 是指向 `dist/cli.js` 的 symlink；
- `process.argv[1]` 是 symlink 路径；
- `import.meta.url` 是解析后的真实模块 URL；
- 原入口判断只比较原样 `pathToFileURL(process.argv[1])`，因此没有进入 `main()`。

修复：

```ts
function isMainEntry(entry: string | undefined): boolean {
  if (entry === undefined) return false;
  if (import.meta.url === pathToFileURL(entry).href) return true;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}
```

验证：

```text
$ npm link
$ command -v rteam
/home/.../bin/rteam
$ rteam --help
rteam 0.1.0
Usage: rteam <command> [options]
...
$ rteam --version
0.1.0
```

新增回归测试：

```text
test/cli.test.ts
  ✔ CLI entrypoint works when invoked through a symlink
```

测试总数因此从 79 增加到 **80**。

---

## 6. 任务组 1 残余验证结果

### 6.1 RPC `compact_self`（真实 flash）

临时员工：

```text
compaction.enabled = false
compaction.keepRecentTokens = 1000
```

先读取大文件扩展 session，然后让员工调用：

```json
{"action": "compact", "target": "self"}
```

结果：

```text
text: SELF-COMPACT-RPC-DONE
stopReason: stop
generation: 2
compactions: 1
compactSelf: true
```

历史：

```text
gen1 archived (1 compaction)
gen2 current  (1 compaction)
```

说明：

- RPC 中扩展只写 `sessions/compact-request.json`；
- supervisor 在任务 settle 后消费请求；
- RPC `compact` 成功；
- B2 构造并提交 gen2；
- 原任务只返回一次最终答复。
- 当 `keepRecentTokens` 较大、session 较小时，pi 返回 `Nothing to compact (session too small)`，rteam 作为良性 no-op，不伪造新代。这是文档化的 pi 行为。

### 6.2 RPC supervisor 和 TUI 多次 compaction

任务组 5 已记录：

- 真实 RPC delegate：gen1 → gen2（mid-run）→ gen3（post-run），`restarts=1`，只返回一次；
- 真实 TUI chat：gen3 → gen4 → gen5，每次 compact 一代，continuation 继续任务，`/quit` exit 0。

### 6.3 consult 真实 flash + 快照隔离 + 临时清理

```bash
rteam consult frank --question "Reply with exactly CONSULT-FLASH-OK ..."
```

结果：

```text
text: CONSULT-FLASH-OK
stopReason: stop
```

检查：

- 目标 session SHA-256 前后相同；
- mtime 不变；
- `/tmp` 下 `rteam-consult-*` 数量前后为 0。

### 6.4 真实扩展 UI auto-reject

临时员工扩展在 `before_agent_start` 调用：

```ts
await ctx.ui.confirm("rteam UI probe", "...");
```

真实 `rteam consult` 结果：

```text
text: CONSULT-UI-OK
uiWarnings:
  - Auto-cancelled extension dialog "confirm" (rteam UI probe)
```

同一扩展经真实 delegate 也返回预期结果并记录同样 warning。目标 session hash 不变，临时 consult 目录数量前后为 0。说明 RPC 不会因扩展 dialog 挂起。

### 6.5 Strict tools + generated extension

任务组 4 已用真实 pi 1.7.0 验证：

- 生成 wrapper 在严格 `--tools` 下加载；
- `rteam action=list` 成功；
- 真实嵌套 delegate/consult 成功；
- `.rteam` write 被拦截。

本轮文档和 acceptance 脚本重新检查 allowlist 计算与 `rteam` 强制加入。

---

## 7. 自动化结果

```text
npm run typecheck   ✅
npm test            ✅ 80 tests
npm run build       ✅
npm run acceptance  ✅ PASS
```

`npm test` 测试分布：

| 文件 | 数量 |
|---|---:|
| `agent-extension` | 9 |
| `atomic` | 3 |
| `cli` | 4 |
| `company` | 6 |
| `generation-builder` | 5 |
| `guard` | 5 |
| `lock` | 4 |
| `operations` | 7 |
| `rpc` | 6 |
| `runtime` | 13 |
| `scaffold` | 7 |
| `tools` | 11 |
| **合计** | **80** |

---

## 8. 已知限制处理

README 和 acceptance 文档都明确：

- bash guard 不是安全边界；
- auth 软链接使凭据可被员工读取；
- 多员工 OAuth refresh 锁不共享；
- Windows symlink 回退复制明文；
- provider prompt cache TTL 不受 rteam 控制；
- 连续 compact 会多次重启，有上限；
- 同一 stdout chunk 多个 queued post-run compaction 的边界；
- RPC `compact_self` 是 task-boundary compact；
- 小 session manual compact 可能 no-op；
- consult SIGKILL 可能残留临时目录；
- 外部 pi 进程不受锁；
- 工作区根 `AGENTS.md` 会加载；
- chat 需要 TTY；
- 没有多公司、凭据代理、OS sandbox。

没有把任何已知限制隐式转成成功行为。

---

## 9. 文件清单

新增：

```text
docs/acceptance.md
examples/README.md
examples/neutral-employee/AGENTS.md
examples/neutral-employee/settings.json
examples/neutral-employee/skills/example-skill/SKILL.md
scripts/acceptance.sh
plan/rteam-phase-1-task-group-6-report.md
```

修改：

```text
README.md
package.json
plan/rteam-phase-1.md
src/cli.ts
test/cli.test.ts
```

---

## 10. 后续

Phase 1 的文档和验收已完成。后续可考虑：

- 将 `rteam` 发布为 npm 包并验证全局安装；
- 增加更多平台（Windows）symlink 测试；
- 为 provider cache 行为增加可观测指标；
- 在 v2 设计凭据代理/OS sandbox；
- 若真实 pi 改为串行 post-run compaction 以外的行为，补齐同 chunk 多事件处理。


---

## 11. 提交记录

```text
076448e feat: complete rteam phase 1 documentation and acceptance
```

实现/文档提交包含：

- 完整 README；
- 中性示例；
- `docs/acceptance.md`；
- `scripts/acceptance.sh` 与 `npm run acceptance`；
- CLI symlink 入口修复与回归测试；
- 计划状态和任务组 1 残余验证更新；
- 80 项测试与 `acceptance: PASS`。

本报告文件在该提交之后单独提交。
