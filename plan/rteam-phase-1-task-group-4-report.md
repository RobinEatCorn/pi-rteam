# rteam Phase 1 · 任务组 4 实施报告

> 状态：任务组 4 已完成。
> 日期：2026-11-28。
> 对应提交：`a744a73`（`feat: implement rteam phase 1 task group 4`）。
> 运行环境：Linux，Node.js 24.16.0，pi 1.7.0。
> 范围：员工侧 `rteam-agent` 扩展、`rteam` 工具、权限矩阵、调用方身份、`compact_self` 安全点/task-boundary 路径、路径保护 hook、wrapper 生成与刷新。
> 任务组 5 已完成：自动 compaction 的 RPC supervisor 与 TUI 转生见 `plan/rteam-phase-1-task-group-5-report.md`。

---

## 0. 结论摘要

任务组 4 在任务组 2/3 的数据模型、CLI、锁和 RPC 运行器之上，增加了员工进程内部的协作入口：

- 每个员工 profile 自动生成一个薄 wrapper：
  `.rteam/employees/<name>/extensions/rteam-agent.ts`。
- wrapper 注入员工名、公司目录、工作区、profile 目录，模型无法通过工具参数伪造调用方身份。
- 员工获得单个 `rteam` 工具，支持 `list` / `show` / `history` / `delegate` / `consult` / `compact` / `recruit` / `update` / `fire`。
- `delegate` / `consult` 直接复用任务组 3 的核心 RPC 运行器，没有复制子进程逻辑。
- 权限矩阵实际生效：默认允许 `delegate` / `consult` / `compactSelf`，默认禁止 `compactOthers` / `manage`。
- TUI 中 `compact_self` 在 `turn_end` 安全点调用 `ctx.compact()`，成功后写 handoff 并 shutdown；`rteam chat` 创建新代并重启。
- RPC/delegate 中 `compact_self` 只写 compact request；delegate 在任务 settle 后用仍存活的 RPC 进程消费请求、执行 compact、创建新代。
- `tool_call` hook 使用 realpath 阻断 `write` / `edit`（含嵌套调用）写入 `.rteam`；`bash` 增加尽力启发式，并明确它不是安全边界。
- 71 项测试通过；真实 pi 1.7.0 已验证 RPC/TUI 工具加载、员工嵌套 delegate/consult、`.rteam` 写入拦截。

没有修改 pi 核心代码。所有能力通过 pi 扩展 API、`agentDir` profile、RPC 和 session v3 实现。

---

## 1. 交付物

### 1.1 新增源码

```text
src/agent-extension.ts     员工侧扩展工厂、rteam 工具、权限、compact 状态机、路径 hook
src/compact-request.ts     RPC/delegate 的 compact request 原子读写
```

### 1.2 修改源码

```text
src/scaffold.ts            生成每员工 wrapper；刷新/保留自定义扩展
src/operations.ts          update 时刷新 wrapper
src/runtime.ts             delegate 消费 compact request；RPC 前刷新 wrapper
src/chat.ts                chat 前刷新 wrapper；清理 stale request
src/guard.ts               write/edit realpath + file_path/@；bash 启发式
src/errors.ts              新增 COMPACT_REQUEST_INVALID
src/index.ts               导出扩展与 compact request
package.json               导出 ./agent-extension
```

### 1.3 测试

```text
test/agent-extension.test.ts   6
test/guard.test.ts             5（原 4 + bash/ file_path/@）
test/runtime.test.ts           9（原 8 + task-boundary compact）
test/scaffold.test.ts          7（原 6 + wrapper 刷新/自定义保护）
test/fixtures/fake-pi.mjs      新增 FAKE_PI_WRITE_COMPACT_REQUEST
```

合计 **71 项测试**；源码约 6700 行。

---

## 2. 员工扩展架构

### 2.1 每员工 wrapper

`rteam recruit` 写入：

```ts
// @rteam-generated: managed by rteam; rteam update may regenerate this file.
import { createRteamAgentExtension } from "file:///abs/path/to/rteam/dist/agent-extension.js";

export default createRteamAgentExtension({
  "employee": "alice",
  "workspaceRoot": "/abs/workspace",
  "companyDir": "/abs/workspace/.rteam",
  "employeeDir": "/abs/workspace/.rteam/employees/alice"
});
```

设计目的：

- 身份是**静态常量**，不是模型参数、prompt 或可被员工修改的环境变量。
- 员工 profile 可以直接作为 `pi --agent-dir` 使用。
- 实际逻辑只存在于 rteam 包中，wrapper 很薄，避免每个员工复制一份实现。
- wrapper 的绝对模块路径在 rteam 安装移动后可由 `rteam update` / `rteam chat` / RPC 命令刷新。

### 2.2 刷新策略

`ensureRteamAgentExtension(identity)`：

1. 确保 `extensions/` 存在。
2. 计算目标 wrapper 内容。
3. 内容相同：不写。
4. 存在且包含 `@rteam-generated`：原子覆盖（适配 rteam 路径移动）。
5. 存在但不含标记：视为用户自定义，保持不动并返回 `skippedCustom`，CLI 输出 warning。

刷新触发点：

- `rteam recruit`
- `rteam update`
- `rteam chat`（每次 TUI 启动前）
- `rteam delegate` / `consult` / `compact` 的 RPC 启动前
- `rteam status` 不刷新，保持只读语义

### 2.3 身份可信性

模型看到的工具参数**没有** `from` / `employee` 字段。调用方身份来自：

```ts
identity.employee
```

`RTEAM_EMPLOYEE`、`RTEAM_COMPANY_DIR`、`RTEAM_WORKSPACE` 只作为辅助环境变量，不能被模型修改。即使模型在 task 文本里声称“我是 bob”，权限检查和落库的 `from` 仍然是 wrapper 中的员工。

---

## 3. `rteam` 工具

### 3.1 工具定义

```text
name: rteam
label: rteam
executionMode: sequential
```

使用普通 JSON Schema（pi 1.7 的 TypeBox 编译路径接受）：

```json
{
  "type": "object",
  "required": ["action"],
  "properties": {
    "action": {"enum": ["list", "show", "history", "delegate", "consult",
                         "compact", "recruit", "update", "fire", "compact_self"]},
    "target": {"anyOf": ["string", "string[]"]},
    "task": "string",
    "question": "string",
    "expectedOutput": "string",
    "description": "string",
    "agentsMd": "string",
    "model": "string",
    "permissions": "object",
    "tools": "object",
    "settings": "object",
    "includeInactive": "boolean",
    "purge": "boolean",
    "confirmPurge": "boolean",
    "timeoutSeconds": "number",
    "lockTimeoutSeconds": "number",
    "concurrency": "number"
  }
}
```

`executionMode: "sequential"` 防止同一 assistant message 的多个 `rteam` 调用并发修改同一员工配置。

### 3.2 Action 矩阵

| Action | Target | 权限 | 行为 |
|---|---|---|---|
| `list` | 无 | 无 | 列出 active 员工；`includeInactive` 包含 inactive |
| `show` | 可选，默认自己 | 无 | 返回 profile、权限、allowlist、资源状态 |
| `history` | 可选，默认自己 | 无 | 返回代际文件是否存在、有效、entries/compactions |
| `delegate` | 必填，可多个 | `delegate` | 串行调用核心 `delegateEmployee`；禁止派给自己 |
| `consult` | 必填，可多个 | `consult` | 调用核心 `consultMany`；快照咨询 |
| `compact` self | `"self"` / 自己 | `compactSelf` | TUI 安全点；RPC 任务边界 request |
| `compact` other | 其他员工 | `compactOthers` | 核心 `compactEmployee`，目标写锁 |
| `recruit` | 新员工名 | `manage` | 核心 `recruitEmployee` |
| `update` | 可选，默认自己 | `manage` | 核心 `updateEmployee` |
| `fire` | 可选，默认自己 | `manage` | 默认 inactive；`purge` 需要 `confirmPurge` |

### 3.3 错误返回

工具不把权限/业务错误抛成未处理异常，而是返回：

```json
{
  "content": [{"type": "text", "text": "rteam delegate failed [PERMISSION_DENIED]: ..."}],
  "details": {
    "action": "delegate",
    "ok": false,
    "caller": "alice",
    "code": "PERMISSION_DENIED",
    "error": "..."
  },
  "isError": true
}
```

模型可以读取错误并调整；调用方不会因为权限不足而崩溃。

---

## 4. 权限矩阵

默认值来自 `EmployeePermissions`：

| 权限 | 默认 | 说明 |
|---|---|---|
| `delegate` | ✅ | 可以调用 `delegate` |
| `consult` | ✅ | 可以调用 `consult` |
| `compactSelf` | ✅ | 可以请求自己 compact |
| `compactOthers` | ❌ | 可以 compact 其他员工 |
| `manage` | ❌ | 可以 recruit/update/fire |

关键规则：

- `target` 为自己或 `"self"` 时，永远走 `compactSelf`，不会因为 `compactOthers=true` 而绕过。
- `delegate` 到自己是显式错误，避免同一员工任务在持有自身锁时自锁。
- `manage` 只检查调用方；目标员工不需要额外权限。
- `list` / `show` / `history` 是只读操作，不要求额外权限。
- 目标 inactive、目标不存在、目标被锁、配置错误等由 core 返回明确错误。

---

## 5. delegate / consult 复用

### 5.1 delegate

员工调用：

```json
{"action": "delegate", "target": "bob", "task": "...", "expectedOutput": "..."}
```

扩展调用：

```ts
operations.delegateEmployee(workspaceRoot, target, {
  task,
  from: identity.employee,
  expectedOutput
}, runnerOptions(params, signal))
```

因此复用任务组 3 的全部行为：

- 目标员工写锁与 FIFO
- 当前代 session
- 严格 `--tools`
- RPC 子进程
- UI 自动取消
- 超时/abort
- 最终文本与 usage 提取
- compact request 消费

### 5.2 consult

员工调用：

```json
{"action": "consult", "target": ["bob", "carol"], "question": "..."}
```

扩展调用 `consultMany`：

- 目标 session 快照
- 临时 session
- 不获取目标写锁
- 默认并发 4，可通过 `concurrency` 调整
- 单目标失败不影响其他目标

---

## 6. `compact_self`

### 6.1 TUI 路径

```text
rteam tool action=compact target=self
→ 权限检查 compactSelf
→ 写 custom entry rteam-compact-request
→ 返回“将在最近安全点执行”
→ turn_end 或 agent_settled
→ ctx.compact({customInstructions})
→ session_compact
→ writeHandoff(sessions/handoff.json)
→ ctx.shutdown()
→ rteam chat 读取 handoff
→ B2 构造 gen-N+1
→ 删除 handoff
→ 重启 TUI
```

细节：

- 工具内绝不直接同步等待 compact。
- `pendingSelfCompact` 防止同一 turn 多次请求。
- `compactInFlight` 防止重复 `ctx.compact()`。
- `session_compact` 成功后写 handoff，带 `compactionId`。
- 只有检测到 `RTEAM_HANDOFF_PATH`（即由 `rteam chat` 管理）时才 shutdown；直接启动 pi TUI 时只 notify，保持会话继续。
- 小 session（`Nothing to compact`）、已 compact、用户取消 compact 作为良性 no-op，不写失败 handoff、不杀 TUI。
- 非 no-op 失败写 `{ok:false,error}` handoff，由 `rteam chat` 报错退出。

### 6.2 RPC/delegate 路径

```text
rteam tool action=compact target=self
→ 权限检查 compactSelf
→ sessions/compact-request.json
→ 返回“将在任务边界执行”
→ 当前 delegate run 继续/完成
→ promptAndSettle 返回最终文本
→ delegate 读取 request
→ 仍存活的 RPC 发送 compact
→ RPC close
→ B2 构造 gen-N+1
→ 删除 request
→ 返回原任务最终文本 + compaction 元数据
```

请求文件：

```json
{
  "schemaVersion": 1,
  "employee": "alice",
  "requestedAt": "2026-11-28T...",
  "reason": "self",
  "mode": "rpc"
}
```

关键点：

- 不把 `ctx.compact()` 放在 RPC 工具或 `turn_end` 中，避免 manual compaction 与当前 run 的 abort/重启语义冲突。
- compact 发生在任务 settle 后的**任务边界安全点**。
- delegate 持有目标员工写锁，compact 不重新抢锁。
- 任务最终文本来自原 run；compact 只改变 current pointer，不重复返回 assistant 答复。
- 小 session 的 `Nothing to compact` 作为 no-op，不视为任务失败。

### 6.3 D2 状态

任务组 1 的 D2 仍未由用户最终确认。本次采用 D2 的推荐路径：

- TUI：安全点 `ctx.compact()` + handoff + wrapper 重启。
- RPC：工具只写 request，delegate 在任务边界用 RPC compact + B2 新代。

这不是把 JSON 模式下失败的 `ctx.compact()` 静默降级；它明确使用任务边界 compact，并记录在计划中。任务组 5 的自动 compact supervisor 仍需要把这条路径扩展到**每个自动 compaction 事件**和任务续跑。

---

## 7. 路径保护

### 7.1 write / edit

`checkProtectedToolCall` 对 `write` / `edit` 调用：

```ts
realResolve(target, ctx.cwd)
  = nearest-existing-ancestor realpath + remaining path
```

然后与 `.rteam` 的 realpath 做包含比较。

覆盖：

- `.rteam/...`
- `sub/../.rteam/...`
- 绝对路径
- symlink 指向 `.rteam`
- 嵌套 `ctx.executeTool("write", ...)`（pi 同样触发 `tool_call`）
- `path` 和 `file_path`
- `@` 前缀（与 pi 内置路径工具一致）

阻断结果：

```json
{"block": true, "reason": "BLOCKED: write may not write inside .rteam (...)"}
```

### 7.2 bash 尽力启发式

`checkProtectedBash` 只在命令同时满足：

1. 包含 `.rteam`；
2. 看起来是写入/修改（`>`、`>>`、`rm`、`cp`、`mv`、`tee`、`sed -i`、`ln` 等）；

时阻断。

这样可以拦截：

```bash
echo pwned > .rteam/evil.txt
rm -rf .rteam/employees
cp notes.txt .rteam/...
tee .rteam/evil.txt
```

但允许只读：

```bash
cat .rteam/company.json
grep -R alice .rteam/employees
ls -la .rteam
```

限制必须在文档中保留：shell 脚本、base64、python/node、子进程、symlink 等仍可绕过；v1 不是 sandbox。

---

## 8. 测试

### 8.1 自动化结果

```text
npm run typecheck   ✅
npm test            ✅ 71 tests
npm run build       ✅
git diff --check    ✅
```

测试分布：

| 文件 | 数量 | 新增覆盖 |
|---|---:|---|
| `agent-extension.test.ts` | 6 | action、权限、manage、TUI/RPC compact、JSON 拒绝 |
| `guard.test.ts` | 5 | bash、file_path、@ 前缀 |
| `runtime.test.ts` | 9 | delegate 消费 compact request |
| `scaffold.test.ts` | 7 | wrapper 生成、custom 文件保护 |
| 其他既有测试 | 44 | 数据模型、锁、RPC、builder、CLI |

### 8.2 extension 测试

- 注册 `rteam` 工具，`list` 返回员工。
- `write` / `edit` / `bash` 的 `.rteam` 写入被阻断。
- 只读 bash 和 `.rteam` 外写入放行。
- 权限关闭时 delegate/consult/compactOther/manage 全部 `PERMISSION_DENIED`。
- 权限开启时 action 正确转发到 core。
- self delegate 被拒绝。
- `recruit` / `update` / `show` / `history` / `fire` 通过工具完成。
- TUI `compact_self`：request → turn_end 调 `ctx.compact` → session_compact 写 handoff + shutdown；第二次事件不重复。
- RPC `compact_self`：写 request，不调用 `ctx.compact`，`turn_end`/`agent_settled` 不触发。
- JSON/print 显式拒绝。

### 8.3 真实 pi 1.7.0 验证

使用真实 `rteam recruit` 生成的 profile：

- RPC `rteam action=list`：成功返回 `alice`。
- TUI `rteam action=list`：成功返回，随后 `/quit` 退出。
- `rteam action=delegate target=bob`：bob 真实执行并返回，alice 收到结果。
- `rteam action=consult target=bob`：成功返回；目标 session 不写回。
- `write` 到 `.rteam/evil-real.txt`：模型收到 `GUARD-BLOCKED`，文件不存在。
- 严格 `--tools` 下扩展正常加载，`rteam` 工具可见。

真实小 session 上调用 `compact_self` 时，pi 返回 `Nothing to compact (session too small)`；实现将其作为良性 no-op，不破坏任务。可 compact 的 session 由 fake-pi 集成测试覆盖。

---

## 9. 关键设计选择

### 9.1 wrapper + 绝对模块路径

选择每员工生成薄 wrapper，而不是要求员工 profile 自己解析 rteam 包：

- 不依赖全局 node_modules 搜索路径。
- 不复制完整实现。
- rteam 移动后由 `update` / `chat` / RPC 刷新。
- 自定义 wrapper 不被覆盖。

### 9.2 身份常量优先于环境变量

`RTEAM_EMPLOYEE` 只用于辅助；权限和 `from` 始终使用 wrapper 注入的 `identity.employee`。这样模型/任务文本不能伪造身份。

### 9.3 TUI 与 RPC 分离 compact 策略

- TUI 进程在 compact 期间存活，可以安全使用 `ctx.compact()`。
- RPC 工具内不直接 compact，避免中断当前 run；delegate 在任务边界消费 request。
- 两者共享 B2 构造器和 handoff/request 文件协议。

### 9.4 `rteam` 始终强制存在

核心 `computeToolAllowlist` 继续把 `rteam` 加入严格 `--tools`；扩展实际注册同名工具。`tools.extensions` 默认也包含 `rteam`。

### 9.5 路径保护只覆盖明确工具

write/edit 通过 realpath 完整覆盖；bash 只做启发式，避免把 shell 隔离伪装成安全边界。

---

## 10. 已知限制与未完成项

### 10.1 任务组 5（后续已完成；以下为任务组 4 交付时的状态）

- 非交互 delegate 的自动 compaction supervisor：监听 `compaction_end`、必要时中断/续跑、每个 auto compact 事件创建一代。
- TUI 自动 threshold compaction 的每个事件一代策略。
- overflow recovery 触发的 compaction。
- 崩溃恢复中的 current pointer fallback、半写代文件清理、stale lock 策略整合。
- 连续 compact 的最大代数/最大重启上限（CLI 已有 chat maxRestarts，但 supervisor 还没有代数上限）。

### 10.2 任务组 1 残余项

- RPC/TUI 中真实扩展的 `compact_self` 成功路径（TUI 真实 compaction + handoff + 新代 + 重启）仍需在任务组 5 的完整 supervisor 下复验。
- 每个 compact 事件一代的真实多次重启路径。
- RPC consult 的完整真实模型 + UI 自动拒绝 + 临时文件清理组合验证。

### 10.3 安全边界

- bash 启发式不是安全边界；脚本/子进程/编码绕过仍可能。
- `.rteam` 内 auth.json symlink 目标可被读取；写入 symlink 目标的边界也未被 v1 完全隔离。
- 多员工并发 OAuth refresh 不共享锁。
- Windows symlink 失败时 scaffold 会回退复制明文凭据。
- 员工可读取工作区 `.pi` 之外的普通文件；路径保护只针对 `.rteam` 写入。

### 10.4 D2

D2 的最终确认仍待用户/规划 AI。当前实现明确采用推荐路径，没有把 RPC 工具内 `ctx.compact()` 的失败静默忽略。

---

## 11. 下一步

1. 完成任务组 5：
   - RPC supervisor 监听 `compaction_end`；
   - 按 `willRetry` / `agent_end` 判断是否续跑；
   - 每个实际 compaction 创建一代；
   - 合并最终结果，调用方只看到一次答复；
   - 上限与明确错误。
2. 补做任务组 1 残余验证。
3. 任务组 6：
   - README 完整安装/示例/限制；
   - 端到端验收清单；
   - 真实 TUI compact 多次重启验收。

---

## 12. 快速验证

```bash
npm install
npm run typecheck
npm test
npm run build

# 真实 pi
mkdir /tmp/rteam-demo && cd /tmp/rteam-demo
rteam init
rteam recruit alice
rteam recruit bob
rteam chat alice          # 在 TUI 中让 alice 调用 rteam action=list
rteam delegate alice --task "Use rteam action=delegate target=bob ..."
rteam delegate alice --task "Use rteam action=consult target=bob ..."
rteam status alice
rteam compact alice
rteam history alice
```

fake-pi 测试不需要模型：

```bash
RTEAM_PI_BIN="$PWD/test/fixtures/fake-pi.mjs" \
FAKE_PI_REPLY=FAKE-OK \
rteam delegate alice --task "test"
```
