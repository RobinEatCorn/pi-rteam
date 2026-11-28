# rteam Phase 1 · 任务组 2/3 实施报告

> 状态：任务组 2 与任务组 3 已完成。
> 日期：2026-11-28。
> 运行环境：Linux，Node.js 24.16.0，pi 1.7.0。
> 对应提交：`d9f36a8`（任务组 2）、`f137ef4`（任务组 3）。
> 本报告只详细覆盖任务组 2/3；任务组 4 已于同日晚些时候完成（员工侧 `rteam-agent` 扩展），任务组 5 的自动 compact supervisor 也已完成（见 `plan/rteam-phase-1-task-group-5-report.md`）。

---

## 0. 结论摘要

任务组 2 建立了 `.rteam` 的数据模型、员工 profile 脚手架、权限和严格工具 allowlist；任务组 3 在此基础上实现了完整的 CLI、跨进程 FIFO 锁、RPC 子进程运行器，以及 `delegate` / `consult` / `compact` / `chat` / `status` 五个运行命令。

核心结论：

- **没有修改 pi 核心代码。** 所有能力通过 pi CLI、RPC 协议、`agentDir` profile 和 session v3 文件实现。
- 每个员工目录可以直接作为 `pi --agent-dir <employeeDir>` 使用；已用真实 pi 1.7.0 验证 profile 加载、RPC `get_state`/`get_session_stats` 和一次真实 `delegate`。
- 非交互任务统一使用短命 `pi --mode rpc` 子进程，不再使用 JSON 模式。
- 同一员工的 `delegate` / `compact` / `chat` 使用跨进程 FIFO 锁串行；`consult` 不加写锁，只读取 session 快照。
- `compact` 与 `chat` handoff 已经使用 B2 代际构造器创建新代；非交互 delegate 的“自动 compact 即转生”仍留给任务组 5。
- 62 项单元/集成测试通过，覆盖 RPC 错误/超时/UI、跨进程锁、delegate 串行、consult 隔离、compact 新代、chat 重启和完整 CLI fake-pi 闭环。

---

## 1. 交付物与代码地图

### 1.1 核心源码

```text
src/
  types.ts                公共类型、数据模型、默认常量
  errors.ts               类型化 RteamError 与错误码
  fs-utils.ts             原子写、JSON 读写、深合并、路径关系
  names.ts                员工/技能/代文件名校验
  permissions.ts          权限默认值、合并、校验
  tools.ts                严格工具 allowlist 与诊断
  guard.ts                .rteam write/edit 路径保护

  company.ts              .rteam 发现、init、company.json 校验
  employee.ts             employee.json 校验、员工加载、list/show/history
  generation.ts           session v3 header、初始代、session 检查
  scaffold.ts             员工 profile 脚手架、auth/models 链接、技能安装
  operations.ts           update/fire/模型解析

  lock.ts                 跨进程 FIFO 员工锁
  rpc.ts                  JSONL RPC 客户端与短命 pi 子进程
  runtime.ts              delegate/consult/compact/status
  chat.ts                 交互 TUI、handoff、自动重启
  handoff.ts              handoff.json 读写
  generation-builder.ts   B2 代际构造与 current pointer 更新

  cli.ts                  人类 CLI 路由与输出
  index.ts                公共导出
```

### 1.2 测试与 fixture

```text
test/
  atomic.test.ts            3
  company.test.ts           6
  scaffold.test.ts          6
  tools.test.ts            11
  operations.test.ts        7
  guard.test.ts             4
  rpc.test.ts               6
  lock.test.ts              4
  generation-builder.test.ts 4
  runtime.test.ts           8
  cli.test.ts               3
  fixtures/fake-pi.mjs      模拟 RPC/TUI pi
  fixtures/lock-worker.mjs  跨进程锁 worker
```

合计 **62 个测试**。源码（`src/`）约 5600 行。

### 1.3 CLI 命令

```text
rteam init
rteam list [--all]
rteam show <name>
rteam history <name>
rteam recruit <name> [options]
rteam update <name> [options]
rteam fire <name> [--purge --yes]
rteam delegate <name...> --task <text> [options]
rteam consult <name...> --question <text> [options]
rteam compact <name> [options]
rteam chat <name> [options]
rteam status [name] [options]
```

---

## 2. 数据模型

### 2.1 `.rteam` 布局

```text
.rteam/
  company.json
  employees/
    alice/
      AGENTS.md
      settings.json
      employee.json
      auth.json -> ~/.pi/agent/auth.json
      models.json -> ~/.pi/agent/models.json
      skills/
      extensions/
      sessions/
        gen-0001.jsonl
        gen-0002.jsonl
        handoff.json          # 仅 chat 扩展 handoff 期间存在
  locks/
    alice/
      queue/
      held/
```

员工名规则：

```text
^[a-z][a-z0-9_-]{0,31}$
```

拒绝大小写混用、路径分隔符、空白和路径穿越；技能名使用更宽松但仍禁止路径的规则。

### 2.2 `company.json`

```json
{
  "schemaVersion": 1,
  "createdAt": "2026-11-28T00:00:00.000Z",
  "updatedAt": "2026-11-28T00:00:00.000Z"
}
```

`rteam init` 使用临时目录 `.rteam.tmp-*` 构建完整公司目录，然后原子 rename 到 `.rteam`。已初始化公司拒绝覆盖；空 `.rteam` 可安全初始化；非空但缺少 `company.json` 会给出明确错误。

### 2.3 `employee.json`

```json
{
  "schemaVersion": 1,
  "name": "alice",
  "description": "",
  "createdAt": "2026-11-28T00:00:00.000Z",
  "updatedAt": "2026-11-28T00:00:00.000Z",
  "active": true,
  "generation": {
    "current": 1,
    "currentFile": "sessions/gen-0001.jsonl",
    "generations": [
      {
        "index": 1,
        "file": "sessions/gen-0001.jsonl",
        "status": "current",
        "createdAt": "2026-11-28T00:00:00.000Z",
        "parentFile": null,
        "compactionId": null,
        "reason": "initial"
      }
    ]
  },
  "permissions": {
    "delegate": true,
    "consult": true,
    "compactSelf": true,
    "compactOthers": false,
    "manage": false
  },
  "tools": {
    "allow": [],
    "deny": [],
    "extensions": ["rteam"]
  },
  "runtime": {
    "lastActiveAt": null
  }
}
```

可选字段：

- `firedAt`：员工被 `fire` 的时间。
- `runtime.lastError`：预留的最近错误记录。
- 旧代记录中的 `archivedAt`。
- `parentFile` / `compactionId`：代际来源。

校验规则包括：

- `name` 必须与员工目录名一致。
- `generation.current` 必须存在于 `generations`，`currentFile` 必须与对应记录一致。
- 当前代状态必须为 `current`，其余必须为 `archived`。
- 代文件路径必须匹配 `sessions/gen-XXXX.jsonl`。
- 所有时间字段必须是可解析的 ISO 时间。
- `currentGenerationPath` 必须实际存在；缺失时 `loadEmployee` 抛出 `GENERATION_MISSING`。

### 2.4 session v3 初始代

新员工创建 `sessions/gen-0001.jsonl`：

```json
{"type":"session","version":3,"id":"...","timestamp":"...","cwd":"/absolute/workspace"}
```

文件使用 `0600` 权限、`wx` 排他创建；不写入半条 message。空 session 可被 pi 正常打开并开始对话。

### 2.5 权限

默认权限：

| 权限 | 默认 | 说明 |
|---|---|---|
| `delegate` | ✅ | 派活 |
| `consult` | ✅ | 一次性咨询 |
| `compactSelf` | ✅ | 压缩自己 |
| `compactOthers` | ❌ | 压缩其他员工 |
| `manage` | ❌ | recruit/update/fire |

任务组 2 已提供权限校验/合并；任务组 4 会在员工侧工具中实际执行权限判断。

---

## 3. 员工生命周期

### 3.1 `init`

- 从当前目录向上自动发现 `.rteam`。
- 缺失公司目录时提示运行 `rteam init`。
- 已初始化公司拒绝重复 init。
- 原子创建 `company.json` 和 `employees/`。

### 3.2 `recruit`

脚手架一次性创建：

- `AGENTS.md`：中性模板，不预设组织职责。
- `settings.json`：默认工具和 `compaction.enabled=false`。
- `employee.json`。
- `sessions/gen-0001.jsonl`。
- `skills/`、`extensions/` 和 `.gitkeep`。
- `auth.json` / `models.json` 链接。

链接策略：

- 优先绝对路径 symlink。
- 源文件缺失：记录 warning，不阻止 recruit。
- Windows/文件系统不允许 symlink：退化为原子复制，并记录明文凭据风险 warning。
- 目标已存在：跳过并 warning。

技能安装：

- 源目录必须包含 `SKILL.md`。
- 复制到 `skills/<name>`，使用临时目录 + rename。
- 失败时清理临时目录；recruit 失败时清理整个新员工目录。

### 3.3 `update`

支持：

- 描述。
- 模型（`defaultProvider` / `defaultModel`，或清除）。
- 权限合并。
- 工具 allow/deny/extensions。
- `settings.json` 深合并（数组替换）。
- 替换 `AGENTS.md`。
- 安装/删除技能。

安全行为：

- 更新前验证当前代存在；绝不修改 generation 指针。
- 更新工具配置时重新计算 allowlist；无效配置在写盘前拒绝。
- 每个 JSON/AGENTS 文件使用原子写。
- 返回 `changed` 和 `cacheInvalidation` 提示（system prompt、tool prefix、skill prompt 可能失效）。

### 3.4 `fire`

默认：

- 只设置 `active:false` 和 `firedAt`。
- 保留全部 session 和 generation。
- 重复 fire 保持原 `firedAt`。

`--purge --yes`：

- 缺少确认时抛 `PURGE_CONFIRMATION_REQUIRED`。
- 明确确认后才递归删除员工目录。

### 3.5 `list` / `show` / `history`

- `list` 默认只列 active；`--all` 包含 inactive。
- `show` 输出 metadata、权限、有效工具 allowlist、auth/models 资源状态。
- `history` 检查每个代文件是否存在、是否可解析、entry/compaction 数量。
- 三者均为只读，不加员工写锁。

---

## 4. 严格工具 allowlist

`src/tools.ts` 按 pi 语义解析 `settings.json` 的 `defaultTools`：

1. 未设置：使用 pi 默认 `read,bash,edit,write`。
2. 有 plain 名称：替换默认集合。
3. 只有 `+name` / `-name`：在默认集合上增删。
4. 混合 plain 与 modifier：plain 作为 base，然后按顺序应用 modifier。
5. `[]`：显式空集合（但 `rteam` 仍会被强制加入）。

再应用 `employee.json.tools`：

- `extensions`：声明该 profile 的扩展工具，默认加入。
- `allow`：plain/`+name` 添加，`-name` 删除。
- `deny`：移除（deny 优先）。
- 最后强制加入 `rteam`。

诊断：

- 非法类型、逗号、空白、空 modifier：error。
- 重复工具：warning + 去重。
- allow/deny 冲突：warning，deny 生效。
- 强制加入 `rteam`：warning。
- 未知工具：warning；仍保留在最终列表中，由扩展决定是否注册。
- 声明在 `extensions` 中的工具视为已知。

最终列表直接传给：

```text
pi ... --tools tool1,tool2,...,rteam
```

不使用 `settings.defaultTools` 单独作为严格隔离，因为它不会排除扩展工具。

---

## 5. `.rteam` 路径保护

`src/guard.ts` 提供供任务组 4 扩展调用的工具函数：

```ts
checkProtectedWrite(toolName, input, {workspaceRoot, companyDir})
assertNotProtectedPath(toolName, targetPath, options)
isProtectedCompanyPath(targetPath, options)
```

解析算法：

1. 将目标路径相对调用方 cwd 解析为绝对路径。
2. 找到最近存在的祖先目录。
3. 对祖先执行 `realpathSync.native`。
4. 拼接剩余不存在的路径段。
5. 与 `.rteam` 的 realpath 做包含关系比较。

覆盖：

- 绝对路径。
- 相对路径。
- `sub/../.rteam/...`。
- `write` 和 `edit`。
- 嵌套 `ctx.executeTool` 同样会触发 `tool_call` hook。
- symlink 指向 `.rteam` 的别名路径。

边界：

- `bash` 无法可靠拦截；员工仍可通过 shell 修改 `.rteam`。这是 v1 文档化的已知限制。
- 当前只提供保护函数；实际 `tool_call` hook 在任务组 4 扩展中安装。

---

## 6. 跨进程员工锁

实现位置：`src/lock.ts`。

### 6.1 布局

```text
.rteam/locks/<employee>/
  queue/<hrtime-pid-random>.ticket
  held/owner.json
```

`owner.json`：

```json
{
  "employee": "alice",
  "pid": 1234,
  "host": "hostname",
  "ticket": "ticket-file",
  "startedAt": "2026-11-28T00:00:00.000Z"
}
```

### 6.2 获取与释放

- ticket 使用 `process.hrtime.bigint()` 零填充 + pid + random，保证同主机排序。
- 只有队首 ticket 尝试 `mkdir held`；`EEXIST` 表示其他人持有。
- 获取 `held` 后写 owner；再验证自己仍是队首，否则释放重试。
- 心跳按 `staleMs/3` 更新 `held` mtime。
- 释放时只删除自己持有且 owner 匹配的 `held`，并删除自己的 ticket。

### 6.3 stale 恢复

- owner 主机相同且 pid 不存在：立即删除 held 和该 pid 的 ticket。
- 没有 owner 的 held：超过 stale 后删除。
- 孤儿 ticket（进程在拿到 held 前崩溃）：同主机、pid 死亡、超过 stale 后删除。
- 不同主机的 owner 不抢占。
- 存活进程绝不抢占，避免并发写。

### 6.4 配置

- `staleMs` 默认 30s，可配置。
- `pollMs` 默认 50ms + jitter。
- `timeoutMs` 默认 0（无限等待）；CLI 可用 `--lock-timeout`。
- 支持 `AbortSignal`。
- `getLockStatus` / `readLockOwner` 供 `status` 使用。

### 6.5 锁覆盖范围

| 操作 | 写锁 |
|---|---|
| `delegate` | ✅ |
| `compact` | ✅ |
| `chat`（含所有重启） | ✅ |
| `consult` | ❌（快照） |
| `status` | ❌ |
| `list/show/history` | ❌ |

### 6.6 验证

- 5 个跨进程 worker 串行，无时间重叠。
- owner pid 死亡后恢复；live pid 不被抢占。
- 超时/abort 清理 ticket。
- 任务组 3 实际 delegate 并发测试中，两个同员工任务不交错。

---

## 7. RPC 运行器

实现位置：`src/rpc.ts`。

### 7.1 启动

```text
pi --mode rpc -na \
  --agent-dir <employeeDir> \
  --session <absolute-session-file> \
  --tools <computed-allowlist>
```

- cwd = 工作区根。
- 环境变量额外设置：
  - `PI_CODING_AGENT_DIR=<employeeDir>`
  - `RTEAM_EMPLOYEE`
  - `RTEAM_COMPANY_DIR`
  - `RTEAM_WORKSPACE`
  - `RTEAM_HANDOFF_PATH`
- 支持 `piCommand` 注入；CLI 默认读 `RTEAM_PI_BIN`，否则 `pi`。

### 7.2 JSONL 协议

- 只按 LF 分帧；接受 CRLF，去除尾部 `\r`。
- 不使用 `readline`，避免 U+2028/U+2029 错误切分。
- 每个命令生成唯一 id，response 通过 id 关联。
- 命令写入串行化；stdin 背压时等待 `drain`。
- stdout 持续消费，不阻塞子进程。
- stderr 收集最后 64KB，同时可回调输出诊断。
- 解析失败记录 warning，不中断整个进程。

### 7.3 支持命令

- `prompt`
- `abort`
- `compact`
- `get_state`
- `get_messages`
- `get_session_stats`
- `set_auto_compaction`

### 7.4 Extension UI

- `select` / `confirm` / `input` / `editor`：立即发送 `extension_ui_response`，`cancelled:true`。
- `notify` / `setStatus` / `setWidget` / `setTitle` / `set_editor_text`：忽略。
- 记录 warning，供 CLI 输出。
- 该机制保证员工扩展误弹确认框时，任务不会永久挂起。

### 7.5 一次 prompt 的生命周期

```text
订阅 agent_settled
→ 发送 prompt
→ 收到 prompt response (started/queued/handled)
→ 若 handled，不等待 run
→ 继续消费事件
→ 收到 agent_settled
→ 从本 run 的 message_end 提取最终 assistant 文本
→ 汇总 usage
→ 返回
```

关键点：

- 先订阅再发送 prompt，避免快速完成事件丢失。
- 用发送前的 event sequence 隔离上一次 run 的 `agent_settled`。
- 最终文本只取本 run 的 assistant `message_end`；不使用 `agent_end.messages` 的大对象。
- usage 累加 `input/output/cacheRead/cacheWrite/totalTokens/cost.total`。
- `compaction_end` 事件保存在结果中，包含 `result`、`aborted`、`willRetry`、`errorMessage`。
- `stopReason` 为 `error` / `length` / `aborted` 时，上层任务按失败处理。
- prompt 超时：发送 RPC `abort`，再等待/关闭进程。
- 关闭：先关 stdin；grace 后 SIGTERM；再 SIGKILL；不使用 SIGINT。

### 7.6 错误与退出

- spawn 失败：`RPC_SPAWN_FAILED`，不会留下悬挂 pending。
- 进程提前退出：pending commands 和 event waiter 都收到 `RPC_EXITED`。
- 命令 response failure：`RPC_COMMAND_FAILED`。
- 命令超时：`RPC_TIMEOUT`。
- 协议异常：记录 warning，不崩溃。
- 保证 pending promise 在 spawn 失败与写背压竞争时有 rejection handler，避免 unhandled rejection。

---

## 8. CLI 任务语义

### 8.1 `delegate`

```text
rteam delegate <name...> --task <text>
  [--from <caller>]
  [--expected <text>]
  [--timeout <seconds>]
  [--lock-timeout <seconds>]
  [--json]
```

- 多个目标默认串行。
- 目标必须 active。
- 获取目标写锁后重新加载员工，避免排队期间配置变化。
- 使用当前代 session。
- 用户消息模板包含：调用方、任务、期望输出、自主完成要求。
- 返回最终文本、usage、stopReason、generation、compaction 事件数、耗时、UI warning。
- 目标空闲等待时输出一次 lock wait 提示。

### 8.2 `consult`

```text
rteam consult <name...> --question <text>
  [--from <caller>]
  [--concurrency <n>]
  [--timeout <seconds>]
  [--json]
```

流程：

1. 加载目标并确认 active。
2. 读取当前代 session 文本。
3. 截取到最后一个完整 LF；丢弃 torn trailing line。
4. 复制到操作系统临时目录（`rteam-consult-*`）。
5. 以员工 `agentDir` + 临时 session 启动 RPC。
6. 用户消息明确要求：一次性、不要用工具、不要探查、单轮回答。
7. 运行结束/失败后删除临时目录。
8. 不写回原 session，不占目标写锁。
9. 多目标并行，默认并发 4，单目标失败不影响其他目标。

已验证目标 session hash/mtime 不变。

### 8.3 `compact`

```text
rteam compact <name> [--timeout <seconds>] [--lock-timeout <seconds>] [--json]
```

流程：

1. 获取员工写锁。
2. 启动短命 RPC，打开当前代。
3. 发送 `compact`，等待完成。
4. 关闭 RPC（确保 session 已落盘）。
5. 读取 session 最新 compaction。
6. B2 构造新代。
7. 归档旧代、更新 `current` / `currentFile`。
8. 返回旧/新代、compaction 摘要、tokensBefore。

失败时：

- compaction 失败/已压缩：不创建新代。
- 新代写入失败：清理新文件，旧指针不变。
- metadata 更新失败：回滚新文件，旧代保留。

### 8.4 `chat`

```text
rteam chat <name> [--max-restarts <n>] [--json]
```

- 要求 stdin/stdout 是 TTY；测试可用 `RTEAM_ALLOW_NON_TTY=1`。
- 获取员工写锁，覆盖整个 TUI 生命周期和所有重启。
- spawn：

```text
pi -na --agent-dir <employeeDir> --session <current-gen> --tools <allowlist>
```

- `stdio: "inherit"`，不接管道。
- 设置 handoff 相关环境变量。
- 子进程退出后读取 `sessions/handoff.json`。
- handoff 成功：
  1. 校验 `ok:true`。
  2. 读取旧 session 最新 compaction。
  3. B2 创建新代。
  4. 原子更新 employee.json。
  5. 删除 handoff。
  6. 自动重启 TUI。
- handoff 失败：抛 `TASK_FAILED`，保留文件用于诊断。
- 超过 `maxRestarts`：抛错，不无限重启。
- 信号：
  - SIGTERM 转发给 TUI。
  - 第一次 SIGINT 由终端进程组送达 TUI；第二次 SIGINT 向 TUI 发 SIGTERM；第三次 SIGKILL。
  - 退出码：子进程信号映射 128+signum；父进程中断优先。
- 不重置终端；由 pi TUI 自行恢复。

handoff 文件格式：

```json
{
  "ok": true,
  "reason": "compact",
  "compactionId": "abc123",
  "at": 1795859332741
}
```

失败：

```json
{"ok": false, "error": "Compaction cancelled"}
```

### 8.5 `status`

```text
rteam status [name] [--all] [--json]
```

- 不加写锁。
- 读取锁 owner 判断 busy。
- 启动短命 RPC，调用 `get_state` + `get_session_stats`。
- 输出：active、busy、generation、model、contextUsage、tokens、cost、最近 session mtime、错误、UI warning。
- 未指定 name 时默认列出 active 员工；`--all` 包含 inactive。
- RPC 失败只记录在单个 status 结果中，不阻塞其他员工。

### 8.6 退出码

- `0`：成功。
- `1`：运行错误/任务失败/部分目标失败。
- `2`：命令行用法错误。
- `chat`：子进程信号映射为 128+signum。
- `chat` 要求 TTY 但非 TTY 时返回 1 并提示。

---

## 9. B2 代际构造

实现位置：`src/generation-builder.ts`。

### 9.1 算法

1. 读取旧 session 全部 entry。
2. 从最后一条 entry 沿 `parentId` 回溯，得到 active branch。
3. 找到 branch 上最新 compaction。
4. 从 `firstKeptEntryId` 到 compaction 之间取保留消息。
5. 跳过 `label` / `session_info`；保留消息中跳过旧 `system` message。
6. 复制 compaction，删除 `systemMessage`。
7. `firstKeptEntryId` 指向新文件中实际保留的第一条；没有保留时指向 compaction 自身。
8. 保留 compaction 之后的 entry（跳过 label/session_info）。
9. 新 header：
   - `type:"session"`
   - `version:3`
   - 新 id
   - 新 timestamp
   - 旧 header cwd
   - `parentSession` = 旧 session 绝对路径
10. 原子排他写入 `sessions/gen-XXXX.jsonl`；禁止覆盖已有代。
11. 用本地 v3 解析器重新校验 header 和 compaction 数量。

### 9.2 metadata 更新

`commitGeneration`：

- 旧代 `status:"archived"` + `archivedAt`。
- 新代 `status:"current"`，写入 `parentFile`、`compactionId`、`reason:"compact"`。
- `generation.current` / `currentFile` 指向新代。
- 原子写 `employee.json`。
- 写失败时删除新代文件（默认），旧指针不变。
- 重新 `loadEmployee` 校验新代可读。

### 9.3 与任务组 5 的关系

B2 构造器在任务组 3 提前实现，因为：

- `rteam compact` 必须真的创建新代。
- `rteam chat` 的 handoff 必须创建新代并重启。

任务组 5 仍需实现：

- `delegate` / RPC supervisor 在 `compaction_end` 安全点自动转生。
- 每个自动 compact 事件创建一代的策略。
- TUI 连续多次 compact 的完整真实扩展验证。
- 崩溃后的 current pointer fallback。

---

## 10. 测试与验证

### 10.1 自动化测试

```text
npm run typecheck   ✅
npm test            ✅ 62 tests
npm run build       ✅ dist/cli.js
```

覆盖矩阵：

| 测试文件 | 数量 | 覆盖 |
|---|---:|---|
| `atomic.test.ts` | 3 | 原子写、排他创建、深合并 |
| `company.test.ts` | 6 | init、发现、损坏公司、清理 |
| `scaffold.test.ts` | 6 | profile、软链接、技能、警告 |
| `tools.test.ts` | 11 | allowlist 语义、冲突、未知工具 |
| `operations.test.ts` | 7 | update/fire、指针保持、权限/模型 |
| `guard.test.ts` | 4 | 绝对/相对/dotdot/symlink/嵌套 |
| `rpc.test.ts` | 6 | 命令关联、UI 取消、错误、超时、spawn 失败 |
| `lock.test.ts` | 4 | 同进程 FIFO、stale、超时、跨进程 |
| `generation-builder.test.ts` | 4 | B2、commit、无 compaction、fake compact |
| `runtime.test.ts` | 8 | delegate/consult/status/chat/快照 |
| `cli.test.ts` | 3 | 管理闭环、完整 fake-pi 闭环、错误码 |

`fake-pi.mjs` 模拟：

- RPC `prompt` / `abort` / `compact` / `get_state` / `get_messages` / `get_session_stats` / `set_auto_compaction`。
- `extension_ui_request`。
- provider error / length / slow / abort 模式。
- 四种 UI dialog 中的 confirm。
- TUI handoff 和 marker。
- 参数、命令、退出日志。

锁 worker 通过真实子进程验证跨进程串行。

### 10.2 真实 pi 1.7.0 验证

- 员工 profile 直接启动：`RpcProcess` 读取 `get_state` / `get_session_stats` 成功，模型为 `deepseek/deepseek-v4-pro`。
- 真实 `rteam delegate`：
  - 任务：`Reply with exactly RPC-END-TO-END and nothing else.`
  - 最终文本：`RPC-END-TO-END`
  - stopReason：`stop`
  - usage 正常汇总。
- 真实 `rteam status`：
  - 读取 model、contextUsage（`0/1000000`）。
- 真实 `rteam chat`：
  - 在 tmux TTY 下启动。
  - 发送 `/quit` 后 TUI 退出 0，wrapper 退出 0。
- 真实 TUI 的 handoff + 重启由 fake TUI 测试覆盖；真实扩展尚未实现（任务组 4）。

### 10.3 验收标准对照

| 验收项 | 结果 |
|---|---|
| 从零创建公司/员工 | ✅ CLI + 测试 |
| 员工目录可直接被 pi 使用 | ✅ 真实 pi profile |
| allowlist 含 rteam | ✅ 单测 |
| 修改配置不破坏 session/pointer | ✅ update 测试 |
| 原子写，无半写 JSON | ✅ atomic + 测试 |
| recruit→delegate→consult→compact→history→chat | ✅ fake-pi CLI 闭环 |
| 并发 delegate 不交错 | ✅ 运行时 + 跨进程锁测试 |
| consult 不污染 session | ✅ hash/mtime 测试 |
| 子进程失败不挂起 | ✅ spawn/error/timeout 测试 |
| UI 请求不挂起 | ✅ auto-cancel 测试 |

---

## 11. 已知限制与未完成项

### 11.1 任务组 4 未完成（历史状态；2026-11-28 已由后续实现完成）

> 本节保留任务组 2/3 报告完成时的状态。任务组 4 随后已实现员工侧扩展、权限/路径 hook 和 compact request；以 `plan/rteam-phase-1.md` 为准。

当时员工 profile 的 `extensions/` 只有占位文件，**`rteam` 工具尚未真正注册**。因此：

- allowlist 中强制包含 `rteam`，但员工模型暂时看不到该工具。
- 员工侧 `delegate` / `consult` / `compact_self` / `compact_other` / `manage` 尚未实现。
- `tool_call` 路径保护 hook 尚未安装到实际扩展；`guard.ts` 已提供函数。
- 员工身份环境变量已经由 RPC/TUI 设置，但扩展还没有消费它们。

### 11.2 任务组 5（后续已完成；以下为任务组 2/3 交付时的状态）

- 非交互 `delegate` 在自动 compaction 时不会自动创建新代；当前 RPC 会继续完成同一个 run，compaction 留在当前代。
- `compact_self` 的安全点调度、handoff 和 supervisor 转生未实现。
- TUI 连续多次 compact + 真实扩展重启未验证。
- current pointer 缺失时的自动 fallback 未实现；当前 `loadEmployee` 直接报错。
- 最大代数/最大自动重启的上层策略仍待任务组 5。

### 11.3 任务组 1 残余项

- RPC 模式员工扩展 `ctx.compact()` 的真实行为。
- 严格 `--tools` 与真实员工扩展工具的兼容性。
- TUI 多次 compact/重启的真实扩展验证。
- RPC consult 真实模型 + UI 自动拒绝 + 临时文件清理的完整验证。

### 11.4 安全与平台边界

- `bash` 仍可写 `.rteam`；`write`/`edit` 保护不代表完整沙箱。
- `auth.json` symlink 使用户凭据对员工进程可读。
- 多员工并发刷新 OAuth token 的锁不共享。
- Windows symlink 可能失败，fallback 会复制明文凭据。
- 外部直接运行 `pi` 不受 rteam 锁保护；锁只覆盖 rteam 自身命令。
- `rteam chat` 需要 TTY；非 TTY 测试需显式 `RTEAM_ALLOW_NON_TTY=1`。
- `consult` 的临时 session 位于操作系统临时目录；正常/失败路径都会清理，但进程被 SIGKILL 时可能残留。
- `compact` 对已经压缩过的 session 会收到 pi 的 `Already compacted` 错误，不会静默创建空代。

---

## 12. 关键设计选择与偏离说明

1. **目标 pi >= 1.7.0，使用 `--agent-dir`**
   - 任务组 1 已确认 1.7.0 支持且优先于 `PI_CODING_AGENT_DIR`。
   - 同时设置 `PI_CODING_AGENT_DIR`，供扩展和子进程读取。

2. **非交互统一 RPC，不用 JSON 模式**
   - 避免 JSON 一次性进程 settle 后 dispose 导致 `ctx.compact()` 被 abort。
   - 便于 RPC `abort`、UI 自动取消、状态读取。

3. **锁实现提前到任务组 3**
   - 任务组 2 只定义接口；任务组 3 为 delegate/compact/chat 完整实现。

4. **B2 构造器提前到任务组 3**
   - `compact` 和 `chat` handoff 必须有真实新代才能验收。
   - supervisor 的自动触发仍留在任务组 5。

5. **CLI 管理命令提前到任务组 2**
   - 计划中任务组 3 才做完整 CLI；任务组 2 已实现 init/list/show/recruit/update/fire/history，便于验收 profile。

6. **handoff 路径约定**
   - `sessions/handoff.json`。
   - 通过 `RTEAM_HANDOFF_PATH` 同时告知扩展和 wrapper。
   - 形状为 `{ok, reason?, compactionId?, at?, error?}`。

7. **测试钩子**
   - `RTEAM_PI_BIN`：替换 pi 可执行文件。
   - `RTEAM_ALLOW_NON_TTY=1`：仅测试用，允许 chat 在管道下启动 fake TUI。
   - `piCommand` 核心参数：测试直接注入 `[node, fake-pi.mjs]`。

8. **没有修改 pi 核心代码**
   - 仅依赖公开 CLI、RPC、agentDir profile、session v3 格式。

---

## 13. 下一步建议

1. 完成任务组 4：
   - 员工侧 `rteam-agent` 扩展。
   - `rteam` 工具 action 路由与权限矩阵。
   - `tool_call` 路径保护 hook。
   - `compact_self` request + 安全点 `ctx.compact()` + handoff。
2. 完成任务组 5：
   - RPC `compaction_end` supervisor。
   - 每个 compact 事件创建一代。
   - 自动续跑、最大代数/重启、current pointer fallback。
3. 补做任务组 1 残余验证，并更新本报告。
4. 任务组 6：
   - README 完整化、安装/示例/限制。
   - 端到端验收清单。

---

## 14. 快速验证命令

```bash
npm install
npm run typecheck
npm test
npm run build

# 真实 pi（需要已配置 auth）
mkdir /tmp/rteam-demo && cd /tmp/rteam-demo
rteam init
rteam recruit alice
rteam list
rteam show alice
rteam delegate alice --task "Reply with exactly RPC-END-TO-END" --timeout 120
rteam consult alice --question "What is the main risk?"
rteam status alice
rteam compact alice
rteam history alice
rteam chat alice
```

fake-pi 测试不需要模型 API：

```bash
RTEAM_PI_BIN="$PWD/test/fixtures/fake-pi.mjs" \
FAKE_PI_REPLY=FAKE-OK \
rteam delegate alice --task "test"
```
