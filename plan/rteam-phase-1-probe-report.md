# rteam Phase 1 · 任务组 1 探查报告

> 状态：任务组 1 已完成；**已按 pi 1.7.0 复测并更新结论**。未进入任务组 2，等待用户/规划 AI 确认下述决策点。
> 探查环境：Linux，Node.js 24.16.0，工作区 `/tmp/rteam-probe/ws`。
> 实际运行版本：`pi --version` = **1.7.0**（PATH 中的 `pi`）。
> 源码参考版本：`../pi/packages/coding-agent/package.json` = **1.7.0**。
> 所有实验均使用真实 `pi` 子进程和 DeepSeek 模型完成，未修改 pi 源码。

> 1.4.0 时代的原始结论已保留在正文中作为历史对照；标有「1.7.0 复测」的段落是升级后的最新结论。

---

## 0. 结论摘要（已按 1.7.0 更新）

| 假设 | 结论 | 备注 |
|---|---|---|
| 员工目录可作为 pi profile 加载 | ✅ 可行 | AGENTS/settings/skills/extensions/auth/models 均验证 |
| `--agent-dir` CLI 参数 | ✅ 可行 | 1.7.0 已支持并实测；`PI_CODING_AGENT_DIR` 仍可用，`--agent-dir` 优先 |
| 工作区 `.pi` 资源隔离 | ✅ 可控 | 默认不信任即忽略；必须显式加 `--no-approve`，否则可能被信任后注入 |
| auth/models 共享 | ✅ 可行 | `auth.json` 软链接 + `models.json` 软链接/复制；有密钥可读风险 |
| JSON 模式事件流/最终答复 | ✅ 可行 | 但 provider 错误/长度截断的退出码仍为 0，必须解析事件 |
| 长 prompt 传递 | ✅ 可行 | stdin 管道验证 200KB；建议不使用 argv |
| RPC compact/state/UI | ✅ 可行 | `compact`、`get_state`、`get_messages`、`set_auto_compaction` 均验证 |
| 代际文件构造 | ✅ 可行 | 推荐“裁剪 + 重写 firstKeptEntryId + 去掉旧 systemMessage” |
| 安全点重启（非交互） | ✅ 可行 | `compaction_end` 时无工具运行；kill → 建新代 → 继续任务，调用方只收到一次最终答复 |
| 交互 TUI 重启 | ✅ 可行 | compact → handoff → shutdown → wrapper 建新代 → 重启 TUI |
| 员工侧 `compact_self`（JSON 模式） | ❌ 仍需调整 | 1.7.0 仍会 dispose 后 abort manual compaction；但不再出现 stale ctx 崩溃 |
| 跨进程员工锁 | ✅ 可行 | 原型实现 FIFO、进程崩溃 stale 恢复；真实 pi 1.7 delegate 串行验证 |
| 咨询快照 | ✅ 可行 | 读取到最后一个完整 JSONL 行；边写边读 0 解析失败；1.7 复测目标文件 hash/mtime 不变 |
| 路径保护 | ⚠️ 有条件 | `write`/`edit` 可完整拦截（含嵌套调用）；symlink 需 realpath；`bash` 无法可靠拦截 |

**不需要修改 pi 核心代码。** 所有结论都可通过现有 CLI、RPC、公开 `SessionManager` API 和 session v3 格式实现。

---

## 1. 环境与版本（1.7.0）

### 1.1 实际发现

```text
$ pi --version
1.7.0

$ pi --help | grep agent-dir
  --agent-dir <dir>              Config directory for settings, auth, and resources (overrides PI_CODING_AGENT_DIR)
  PI_CODING_AGENT_DIR              - Config directory (default: ~/.pi/agent, overridden by --agent-dir)
```

- `--agent-dir` 在 1.7.0 已正式暴露在 `--help` 中，实测 JSON、RPC、TUI 三种模式都可用。
- `--agent-dir` 优先于 `PI_CODING_AGENT_DIR`；两者同时设置时以 flag 为准（实测：env=dave + flag=alice → 使用 alice）。
- 源码 1.7.0 的实现是把参数从 argv 移除，并把 `PI_CODING_AGENT_DIR` 设为绝对路径；因此扩展和子进程仍能读到正确的 agentDir。
- **rteam 可以直接按计划使用 `--agent-dir <employeeDir>`。** 如果需要兼容 1.4.0，仍可退回 `PI_CODING_AGENT_DIR`；但当前目标版本已经是 1.7.0。

### 1.2 Session 格式与 RPC 兼容性

- 1.7.0 的 `CURRENT_SESSION_VERSION` 仍是 **3**。
- compaction entry 字段一致：`summary`、`firstKeptEntryId`、`tokensBefore`、`systemMessage`、`usage`、`details`、`fromHook`。
- RPC 命令 `compact`、`get_state`、`get_messages`、`set_auto_compaction`、`get_session_stats` 均可用。
- 因此代际文件构造和 RPC 运行器可以按 v3 实现；仍建议在 `package.json` 中锁定/声明 pi 版本，避免未来格式漂移。

### 1.3 1.7.0 相对 1.4.0 的实测差异

| 项目 | 1.4.0 | 1.7.0 |
|---|---|---|
| `--agent-dir` | 不支持，报 `Unknown option` | ✅ 支持，优先级高于 env |
| JSON SIGTERM 后的 session | 可能留下“assistant toolUse 无 toolResult” | ✅ 自动补 `toolResult: "Command aborted"` + `assistant stopReason:"aborted"` |
| JSON SIGINT | exit 130，无 settle，可能残留 bash 子进程 | ⚠️ 仍不优雅；session 可能不完整，残留 detached 子进程 |
| RPC `abort` 后 assistant stopReason | `error` | ✅ `aborted` |
| JSON `ctx.compact()` 后 stale ctx | 出现过 `ctx` stale 崩溃（exit 1） | ⚠️ manual compaction 仍被 abort，但直接工具调用未再崩溃；根本限制仍在 |
| TUI `/quit`/SIGTERM | exit 0，终端恢复 | ✅ 相同 |
| 代际文件 B2 | 可行 | ✅ 可行，文件大小/上下文一致 |
| 安全点 supervisor | 可行 | ✅ 可行，3 代后返回一次最终答复 |
| RPC UI 自动拒绝 | 可行 | ✅ 相同 |
| `set_auto_compaction` | 持久化 settings | ✅ 仍持久化 settings |

> 1.7.0 对 JSON 模式 SIGTERM 的清理明显改善：超时/取消优先用 SIGTERM；SIGINT 仍不要用。


---

## 2. 1.1 非交互子进程矩阵

### 2.1 员工资源配置加载

实验员工：

```text
.rteam/employees/alice/
  AGENTS.md                 # PROBE-AGENT-MARKER
  settings.json             # deepseek-flash / low / defaultTools / compaction disabled
  skills/probe-skill/SKILL.md
  extensions/probe-ext.ts   # 注册 rteam_probe_tool
  auth.json -> ~/.pi/agent/auth.json
  models.json               # 复制或软链接
  sessions/
```

在工作区 cwd 运行（1.7.0 推荐写法）：

```bash
pi --agent-dir "$PWD/.rteam/employees/alice" \
  --mode json -na \
  --session "$PWD/.rteam/employees/alice/sessions/gen-0001.jsonl" \
  "Reply with exactly: PROBE-OK. Then list your available tools."
```

兼容旧版时可改用 `PI_CODING_AGENT_DIR="$PWD/.rteam/employees/alice"`。1.7.0 下两种写法均实测通过，`--agent-dir` 优先。

结果：

- ✅ 员工 `AGENTS.md` 注入 `project_context`，marker 可见。
- ✅ 员工 `settings.json` 的模型、thinking level、工具选择生效；assistant message 记录 `thinkingLevel: "low"`。
- ✅ 员工 `skills/` 出现在系统提示 `<skills>` 中。
- ✅ 员工 `extensions/probe-ext.ts` 加载，`rteam_probe_tool` 出现在 `toolsAdded` 并可被模型调用。
- ✅ 员工 `auth.json` 软链接可用，真实模型调用成功。
- ✅ `models.json` 复制或软链接都可用；`models-store.json` 自动生成在员工目录，独立缓存。
- ✅ `--session` 使用绝对路径时，会在员工 `sessions/` 下创建/追加文件。
- ✅ 1.7.0 复测：使用 `--agent-dir` 时 AGENTS/settings/skills/extensions/auth/models 全部同样生效，系统提示 sections 与工具列表一致。

### 2.2 工作区 `.pi` 资源与冲突

实验工作区额外放置：

```text
ws/AGENTS.md
ws/.pi/AGENTS.md
ws/.pi/settings.json          # defaultTools: ["+project_probe_tool"]
ws/.pi/extensions/proj-ext.ts
ws/.pi/skills/proj-skill/SKILL.md
```

对比运行：

- **不加 `-a`/`--no-approve`**：`.pi/extensions`、`.pi/settings.json`、`.pi/skills` 均未加载；员工工具列表只有员工配置的工具。
- **加 `-a`**：`.pi` 扩展加载，`project_probe_tool` 被加入工具列表；即使员工 `defaultTools` 没有列它也会自动激活。
- **`.pi/AGENTS.md` 不是 context file**；真正无条件加载的是工作区根目录 `AGENTS.md`。
- 工作区根 `AGENTS.md` 无论是否 `-a` 都会进入 `project_context`（context file discovery 不受 trust 限制）。

结论/建议：

- 1.7.0 复测：`-na` 仍完全忽略 `.pi` 扩展/settings/skills；`-a` 仍会加载并自动激活 `project_probe_tool`。
- rteam 启动所有员工子进程时**必须显式加 `-na` / `--no-approve`**，否则一旦员工 profile 的 `trust.json` 或运行参数允许，工作区 `.pi` 扩展可能绕过员工工具权限。
- 工作区 `AGENTS.md` 仍会加载。若要求更强隔离，只能使用 `--no-context-files` 并自己注入员工 `AGENTS.md`（会改变系统提示构造方式），建议 v1 保留并文档说明。
- 员工 profile 不应包含指向工作区的 trust 记录；scaffold 不创建 `trust.json`。

### 2.3 工具白名单的重要细节

- `settings.json` 的 `defaultTools` 作为 allowlist 时，**可以限制内置工具**，但**不会排除员工扩展注册的工具**。
  - 实验：`defaultTools: ["read", "bash"]`，员工扩展仍自动加入 `rteam_probe_tool`。
- `--tools read,bash` 是严格 allowlist，会排除未列出的扩展工具；`--tools read,bash,rteam_probe_tool` 才会保留扩展工具。
- 因此若 rteam 要严格执行“员工工具白名单”，应：
  1. 读取员工 `settings.json` 的 `defaultTools`；
  2. 计算有效工具名列表（处理 `+name`/`-name`）；
  3. 确保包含 `rteam`；
  4. 用 `--tools <computed-list>` 启动子进程。
- 如果 v1 接受“员工安装的扩展工具自动启用”，则只依赖 `defaultTools` 控制内置工具，并文档说明扩展工具由员工扩展目录决定。
- 1.7.0 复测：`defaultTools: ["read","bash"]` 仍自动加入 `rteam_probe_tool`；CLI `--tools read,bash` 仍严格排除扩展工具。该行为与 1.4.0 一致。

### 2.4 auth/models 共享

已验证两种方式：

```text
auth.json   -> /home/<user>/.pi/agent/auth.json
models.json -> /home/<user>/.pi/agent/models.json
```

- 模型调用成功；`models-store.json` 写入员工目录，不污染全局。
- 1.7.0 复测：`auth.json` 软链接 + `models.json` 软链接/复制均可完成真实模型调用；软链接未被替换。
- 软链接不会被 pi 替换；`FileAuthStorageBackend` 使用 `writeFileSync(path)`，会写穿软链接到全局 auth。
- 风险：
  - 员工可以通过 `read`/`bash` 读取 `auth.json` 软链接目标，明文密钥对员工进程可见；v1 没有 OS 级隔离。
  - 多个员工同时刷新 OAuth token 时，`proper-lockfile` 锁在各自的软链接路径上，不是同一个锁文件，存在并发刷新写竞争。
  - Windows 创建 symlink 可能需要额外权限；fallback 复制会引入明文副本。
- 建议 v1：Linux/macOS 使用 symlink；文档明确“员工可读取凭据”；Windows 给出 `--api-key`/环境变量或管理员权限说明。跨员工凭据代理留到 v2。

### 2.5 JSON 事件流与退出码

成功运行：

```text
session
agent_start
turn_start
message_start/message_end system
message_start/message_end user
message_start/message_update.../message_end assistant (stopReason: stop)
turn_end
agent_end
agent_settled {aborted:false}
```

发现：

- 最终 assistant 文本在最后一个 `message_end` 的 `message.content` 中（`type:"text"`）。
- usage 在 assistant message 的 `usage` 中；多轮任务需要累加。
- **provider 错误退出码仍为 0**：
  ```json
  {"role":"assistant","stopReason":"error","errorMessage":"401 ..."}
  ```
  `agent_settled.aborted=false`，`exit code 0`。运行器必须解析事件，不能只看退出码。
- **长度截断也退出 0**：`stopReason:"length"`，无 final 文本。
- `compaction_end` 成功时包含 `result`；失败/取消时 `result` 缺失，`aborted` 或 `errorMessage`。
- `agent_end.messages` 包含本次 run 的系统/用户/assistant 消息，体积可能很大；不要用它做最终文本判断，使用 `message_end`。
- 解析 JSONL 必须只按 `\n` 分割，不能使用 Node `readline`（它会按 U+2028/U+2029 切分）。
- SIGINT/SIGTERM（1.7.0 复测）：
  - 对 `pi --mode json` 发 SIGTERM：exit 143，无 `agent_settled`；但 session 会被**优雅修复**：补 `toolResult`（内容 `Command aborted`）+ `assistant stopReason:"aborted"`，且测试中无残留 bash 子进程。
  - 发 SIGINT：进程以 SIGINT 结束，无 settle；session 可能留下“assistant toolUse 无 toolResult”，并且 detached bash 子进程可能残留。
  - 超时/取消建议 **SIGTERM 优先**；grace 后再 SIGKILL，并在 kill 前抓取/清理后代进程。
  - 1.7.0 的 SIGTERM 已基本不需要 supervisor 补 synthetic toolResult；但仍应在异常退出后检查 session 完整性。
- RPC `abort` 是优雅取消：工具结果 `Command aborted`、assistant `stopReason:"aborted"`（1.7.0；1.4.0 为 `error`）、`agent_settled.aborted:true`，且无残留子进程。若未来允许，把 delegate 改为 RPC 可显著改善取消语义；但这是宏观决策，本次未擅自变更。

### 2.6 长 prompt 传递

- `getconf ARG_MAX` = 2,097,152。
- 使用 stdin 管道验证 200KB prompt：成功，user message 内容完整。
- **推荐**：
  ```ts
  spawn("pi", ["--mode","json","-na","--session",sessionFile], { stdio:["pipe","pipe","pipe"] })
  child.stdin.end(prompt)
  ```
  不要用 argv 传任务正文；stdin 也能避免 prompt 以 `-` 开头被当作 option。
- stdin-only 时 pi 不会额外加换行；user message 文本与管道内容一致。

---

## 3. 1.2 RPC 短命子进程

### 3.1 已验证命令

使用原始 JSONL 协议（`pi --mode rpc -na --session <file>`）：

- `get_state`：返回 model、thinkingLevel、isStreaming、isCompacting、sessionFile、sessionId、autoCompactionEnabled、messageCount。
- `get_messages`：返回当前消息列表。
- `get_session_stats`：返回 usage、cost、`contextUsage`（tokens/contextWindow/percent）。
- `compact`：成功返回 CompactionResult；session 文件追加 compaction entry。
- `set_auto_compaction`：成功；**会把 `enabled` 持久化写入员工 `settings.json`**，不是纯运行时开关。
- 关闭 stdin：进程 exit 0，优雅 dispose。
- 对一个不存在 session 文件的 `get_state` 不会创建文件。
- 1.7.0 复测：上述命令行为一致；`set_auto_compaction` 仍会持久化 `settings.json`。RPC `abort` 后 assistant `stopReason` 为 `aborted`（旧版为 `error`）。

### 3.2 compaction entry 实际形态

在 session 末尾追加：

```json
{
  "type": "compaction",
  "id": "ab30e4c3",
  "parentId": "6e36b8ae",
  "timestamp": "...",
  "summary": "...",
  "firstKeptEntryId": "6e36b8ae",
  "tokensBefore": 1986,
  "details": {"readFiles": [], "modifiedFiles": []},
  "usage": {...},
  "fromHook": false,
  "systemMessage": {
    "role": "system",
    "content": "",
    "sections": {...},
    "toolsAdded": [...],
    "timestamp": ...
  }
}
```

- `systemMessage` 是 compaction 边界的完整 prompt/tool checkpoint。
- `firstKeptEntryId` 指向保留范围的第一条 entry；retain-none 时等于 compaction 自身 id。

### 3.3 RPC 扩展 UI

实验扩展在 `tool_call` 中调用 `ctx.ui.confirm`：

- RPC 输出：
  ```json
  {"type":"extension_ui_request","id":"...","method":"confirm","title":"...","message":"..."}
  ```
- 客户端发送：
  ```json
  {"type":"extension_ui_response","id":"...","cancelled":true}
  ```
- 扩展得到 `false`，tool_call 返回 `{block:true}`，tool result 为 `isError:true`；agent 继续 settle，进程仍可响应后续 RPC 命令。
- 若客户端不响应且扩展未设置 timeout，会一直挂起。
- **v1 建议**：RPC 运行器对所有 `extension_ui_request` 的 dialog 方法立即回 `cancelled:true`（或 `confirmed:false`），并记录一条 warning/denied 信息；不要等待人类。
- `notify`/`setStatus`/`setWidget` 等 fire-and-forget 请求直接忽略即可。
- 1.7.0 复测：`extension_ui_request` / `extension_ui_response` 协议不变，自动 `cancelled:true` 仍能阻止工具并让进程继续响应。

### 3.4 RpcClient 注意点

- 安装版 `RpcClient` 默认 `cliPath = "dist/cli.js"`（相对 cwd），直接使用会找不到文件；必须显式传入 `dist/bundle/cli.js` 或改用 `pi` 可执行文件。
- `RpcClient` 不处理 `extension_ui_request`，因此无法自动拒绝 UI；v1 建议自己实现一个很小的原始 RPC 客户端（spawn `pi`、JSONL 分割、id 关联、事件收集、UI 自动取消），避免依赖 `RpcClient` 内部实现。
- 1.7.0 源码中 `RpcClient` 仍默认 `dist/cli.js`，且仍不处理 UI；该注意点未变化。

---

## 4. 1.3 代际文件构造（最高风险项）

### 4.1 三种方案实测

已有 session：包含多个 user/assistant + 一个 compaction entry（`firstKeptEntryId` 指向保留的最后一条 assistant）。

#### 方案 A：`SessionManager.createBranchedSession(compaction.id)`

- ✅ 生成新文件可被 pi 打开。
- ✅ 活动上下文与 compact 后一致（system + compactionSummary + 保留 assistant）。
- ❌ 文件包含 root → compaction 的**全部历史**（含已被 summary 覆盖的旧消息），文件 20,880 bytes；代际增长会累积。
- `createBranchedSession` 会把 header `parentSession` 指向旧文件，并生成新 session id。

#### 方案 B：裁剪 + 保留 `systemMessage`

- 生成 header + 保留 entries + compaction（保留旧 `systemMessage`）。
- ✅ 上下文与 compact 后完全一致（system + compactionSummary + 保留 assistant）。
- ✅ 文件 10,567 bytes。
- ⚠️ `systemMessage` 是旧 prompt/tool checkpoint；如果员工之后修改 AGENTS/settings，旧 checkpoint 可能和新系统提示并存，产生冗余/冲突。

#### 方案 B2：裁剪 + **去掉旧 `systemMessage`**

- 生成 header + 保留 entries + compaction（删除 `systemMessage`）。
- ✅ 文件 2,987 bytes（实际 TUI 生成的 gen 约 3.3KB）。
- ✅ `buildSessionContext` 返回 `compactionSummary + kept`；当前系统提示由 pi 在首次 prompt 时重新写入/发送。
- ✅ 用 pi 打开并继续对话成功；再次 compact 成功；追加消息成功。
- 推荐 **B2**：代际文件只保存“摘要 + 保留消息”；prompt/tool checkpoint 由新代当前配置重新生成，避免旧系统提示污染。
- 若需要严格“compact 后上下文逐字节等价”，可用 B；但 rteam 的语义是“新代使用当前员工配置”，B2 更合适。

### 4.2 推荐构造器（伪代码）

```ts
import { SessionManager } from "@earendil-works/pi-coding-agent";

function buildGeneration(oldSessionPath: string, outPath: string) {
  const old = SessionManager.open(oldSessionPath, path.dirname(outPath));
  const branch = old.getBranch();
  const compaction = [...branch].reverse().find(e => e.type === "compaction");
  if (!compaction) throw new Error("No compaction entry on active branch");

  const cIdx = branch.indexOf(compaction);
  const keptStart = branch.findIndex(e => e.id === compaction.firstKeptEntryId);
  const keptBefore = keptStart >= 0 ? branch.slice(keptStart, cIdx) : [];
  const after = branch.slice(cIdx + 1);

  const header = {
    type: "session",
    version: 3,
    id: `gen-${genNumber}-${random}`,
    timestamp: new Date().toISOString(),
    cwd: old.getHeader()!.cwd,
    parentSession: oldSessionPath,
  };

  let parentId: string | null = null;
  const entries: any[] = [];

  // 1) 保留的旧消息：去掉 label/session_info/系统消息
  for (const e of keptBefore) {
    if (e.type === "label" || e.type === "session_info") continue;
    if (e.type === "message" && e.message.role === "system") continue;
    const copy = { ...e, parentId };
    entries.push(copy);
    parentId = copy.id;
  }

  // 2) compaction：去掉旧 systemMessage；firstKept 指向实际保留的第一条
  const compCopy = { ...compaction, parentId };
  delete compCopy.systemMessage;
  compCopy.firstKeptEntryId = entries.length ? entries[0].id : compCopy.id;
  entries.push(compCopy);
  parentId = compCopy.id;

  // 3) compaction 之后的条目（如果有）：保留，不要丢弃
  for (const e of after) {
    if (e.type === "label" || e.type === "session_info") continue;
    const copy = { ...e, parentId };
    entries.push(copy);
    parentId = copy.id;
  }

  // 4) 原子写入：tmp + rename，禁止覆盖已有代
  const tmp = `${outPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, [header, ...entries].map(JSON.stringify).join("\n") + "\n", { flag: "wx" });
  fs.renameSync(tmp, outPath);
}
```

注意：

- `compaction` 必须是 active branch 上**最新**的；`buildContextEntries` 已按此规则选择。
- 如果 `firstKeptEntryId` 找不到（retain-none），`keptBefore=[]`，`firstKeptEntryId=compaction.id`。
- 如果 `compaction` 不是 leaf，`after` 必须保留；这样新代上下文 = summary + kept + after。
- 旧 `systemMessage` 删除；`after` 中的 system 消息（当前 prompt 补丁）保留。
- 写入成功后，再更新 `employee.json` current pointer；失败则保留旧代并回滚。
- 启动时校验 current pointer 文件存在；缺失则回退到最近一个可解析代并报错。

### 4.3 验证结果

- 1.7.0 复测：三种方案结果与 1.4.0 完全一致（A=20,880 bytes，B=10,567 bytes，B2=2,987 bytes）；B2 续聊/再次 compact 正常。
- 新代可被 `SessionManager.open` / `pi --session` 打开。
- `buildSessionContext` roles：`compactionSummary, assistant`（B2）；B 为 `system, compactionSummary, assistant`。
- token 估算：B/B2 与旧 compact 后一致（B2 不含 system checkpoint）；实际 provider 请求含当前系统提示。
- 追加新 user/assistant 成功；再次 compact 成功，生成新的 compaction entry。
- 旧文件保持不变；新文件 header `parentSession` 指向旧文件。
- `SessionManager` 打开带缺失尾换行的 session 时会自动补 `\n`（`loadEntriesFromFile` 末尾逻辑），因此崩溃留下的半行不会导致下一次追加与半行粘连；半行仍会被跳过。

---

## 5. 1.4 compact 事件与安全点

### 5.1 事件顺序（JSON 模式实测；1.7.0 复测一致）

自动 threshold compaction（工具批次结束后）：

```text
... tool_execution_end
turn_end
compaction_start {reason:"threshold"}
compaction_end {result:..., willRetry:false}
turn_start
... 下一轮 assistant
agent_settled
```

post-run compaction（任务已完成）：

```text
... assistant stop
turn_end
agent_end
compaction_start
compaction_end
agent_settled
```

关键结论：

- `compaction_end` 在 compaction entry 已 append 且 `_refreshFinalizedContext()` 之后发出；此时 session 文件已包含 compaction entry，可安全读取。
- 第一次顺序中，`compaction_end` 发生在 `turn_end` 之后、下一 `turn_start` 之前；**没有工具正在运行**，因此 `compaction_end` 本身就是安全点。
- 第二次顺序中，任务已有最终答复；不应 kill+继续。应在 `agent_settled` 后建新代，调用方使用旧 run 的最终答复。
- 若 `willRetry:true`（overflow recovery），即使已见 `agent_end`，也应视为“需要继续”，在 `compaction_end` 后 kill+重启。

### 5.2 非交互 supervisor 原型

已实现并验证：

1. spawn `pi --mode json -na --session <gen>`；
2. 解析 JSONL；记录 `compaction_end`、`agent_end`、`agent_settled`；
3. 成功 compaction 且 `willRetry || !agentEndSeen` → 立即 SIGTERM；
4. 进程退出后，用 4.2 构造器建新代；
5. 以“session 已 compact，继续原任务”的 prompt 重启；
6. 重复直到 settle；只把最后一次正常 settle 的 final assistant 文本返回调用方；
7. 若 compaction 发生在 `agent_end` 之后且 `willRetry:false`，不重启，settle 后建新代，返回旧 run 最终答复。

实测任务（1.7.0 复测）：“写文件 → 读文件 → 回复 TASK-COMPLETE”：

- 第 1 代：工具写文件后触发 threshold compaction；在 `compaction_end` kill；生成 gen-2。
- 第 2 代：读到文件后再次触发 compaction；生成 gen-3。
- 第 3 代：完成并 settle，final = `TASK-COMPLETE`；随后 post-run compaction，生成 gen-4（供下一次任务使用）。
- 调用方只收到一次 `TASK-COMPLETE`；旧代文件全部保留。
- 1.7.0 复测：3 代后收敛，final = `TASK-COMPLETE`；SIGTERM 后 session 已被 1.7 自动修复为完整 toolResult + assistant aborted，supervisor 无需额外补记录。
- 说明：若每次新代仍接近阈值，可能连续多次 compaction；supervisor 必须有最大代数上限和错误退出。

### 5.3 交互 TUI 路径

已验证可行的完整链路：

```text
/rteam compact（或员工 compact_self 工具在 turn_end 触发）
→ ctx.compact()
→ session_compact 事件
→ 扩展写 handoff.json
→ ctx.shutdown()
→ TUI exit 0
→ rteam chat 包装器读取 handoff
→ 用最新 compaction 构造新代
→ 删除 handoff
→ 以新代重启 TUI
```

实测：

- 手动 `/probe-compact` 命令：`ctx.compact()` 成功，`session_compact` 写入，`ctx.shutdown()` 生效，TUI 退出；终端状态恢复。
- 员工工具在 `turn_end` 调 `ctx.compact()`：成功，handoff 写入，shutdown，TUI 退出。
- 自动 threshold compaction：TUI 中连续 compact 3 次；扩展在 `agent_settled` 写 handoff 并 shutdown；wrapper 可建新代重启。
- wrapper 单次重启验证（1.7.0 复测）：旧 TUI exit 0 → 建 gen-0003 → 新 TUI 打开（footer 显示 “Session compacted 1 time”），`/quit` exit 0。
- `/quit` 和 SIGTERM 均 exit 0；SIGTERM 后 `stty -a` 正常，终端未留在 raw 状态（1.7.0 复测同样成立）。
- 自动 threshold compaction（1.7.0 复测）：一个任务内连续 compact 2 次，`agent_settled` 写 handoff 并 shutdown 成功；行为与 1.4.0 一致。

### 5.4 ❌ JSON 模式下 `ctx.compact()` 的限制（1.7.0 仍存在）

这是任务组 1 最重要的负面结论：

- 在一次性的 `pi --mode json` 中，agent settle 后 CLI 会 dispose session，fire-and-forget 的 `ctx.compact()` 还没完成就被 abort。
- 1.7.0 实测从工具内直接调用 `ctx.compact()`：
  - 若已有自动 threshold compaction 在跑，manual compaction 仍会 `session_compact_failed aborted:true`（`Compaction cancelled`）；
  - `onError` 能写入 handoff（1.7.0 未再出现 1.4.0 那种 stale ctx 崩溃），但 manual compaction 没有完成；
  - 当前 run 被 abort，`agent_settled.aborted:true`。
- 1.7.0 实测从 `turn_end` 调用：
  - 当前 run 被 abort；JSON 进程随后 settle/dispose；
  - manual compaction 很快以 `aborted:true` 失败；
  - 不会完成新代所需的 compaction。
- 交互 TUI 没有这个问题，因为进程在 compact 期间保持存活。
- 历史对照：1.4.0 在一次探针中还出现过 `onComplete/onError` 回调使用已 dispose 的 stale `ctx`、调用 `ctx.shutdown()` 抛错导致 exit 1；1.7.0 的直接工具探针未复现该崩溃，但**根本限制相同**。

因此：

- **`compact_self` 在 JSON/delegate 模式下不能直接实现为 `ctx.compact()` 后等待。** 该结论不因 1.7.0 升级而改变。
- 可选实现路径（需规划确认）：
  1. **推荐**：员工 `compact_self` 工具只写一个“compact request”标记（custom entry 或 handoff 文件），返回“将在安全点执行”；supervisor 在 `agent_settled` 后用 RPC `compact` + 代际构造，必要时以 continuation prompt 重启任务。这是任务边界 compact，不是 mid-task 立即 compact。
  2. 把 delegate 的运行模式改为 `pi --mode rpc`（仍是一次性等待），这样进程在 compact 期间存活，`ctx.compact()` 可用；但这改变了计划中“delegate 用 JSON 模式”的宏观决策。
  3. 仅允许自动 compaction 在 JSON 模式生效；`compact_self` 在 JSON 模式返回“不可用，请由 supervisor/人类 compact”，交互 TUI 模式仍可用。
- 自动 compaction 在 JSON 模式下不受此问题影响：它在 run 内完成，supervisor 在 `compaction_end` 接管即可（1.7.0 已验证）。

### 5.5 关闭自动 compact 后的 overflow recovery

- 员工 `settings.json` 设置 `compaction.enabled:false` 后：
  - 模型返回 `stopReason:"length"`（maxTokens 很小）也没有触发 compaction；没有 `compaction_start/end`。
  - 说明 `_checkCompaction()` 在 enabled=false 时提前返回，overflow/length recovery 同样被禁用。
- 因此默认关闭自动 compact 时，超长/溢出会以 `stopReason:"length"` 或 provider error 返回，supervisor 必须作为失败处理（或自行实现恢复策略）。
- 手动 `rteam compact`/RPC compact 不受 `enabled:false` 影响，仍可执行（已验证）。

---

## 6. 1.5 并发与锁

### 6.1 锁原型

原型 `lock.mjs`：

- 目录：`<lockDir>/queue/` 票号 + `<lockDir>/held/owner.json`。
- 票号：`process.hrtime.bigint()`（同一主机跨进程可比较）+ pid + random。
- 获取：
  1. 创建 ticket；
  2. 轮询，只有队首 ticket 才尝试 `mkdir held`；
  3. 成功写 owner.json（pid/host/ticket/startedAt）；
  4. 校验仍为队首，否则释放重试。
- 心跳：每 `staleMs/3` 更新 `held` mtime。
- stale 恢复：owner pid 不存在（`kill(pid,0)` 返回 ESRCH）时删除 held + 对应 ticket；不抢占仍存活的进程。
- 释放：删除 held + ticket；`finally` 调用；进程崩溃由下一个 waiter 清理。

### 6.2 验证结果

- 5 个进程同时抢锁，按 ticket 顺序串行执行，无重叠：
  ```text
  order: w3, w1, w2, w4, w5
  overlap: false
  ```
- 进程被 `kill -9` 后，waiter 约 156ms 内检测到 pid 死亡并获取锁；held/queue 清理干净。
- 1.7.0 集成复测：两个 worker 持同一 lock 运行 `pi --mode json`，B 先执行、A 等待；session 中消息顺序为 LOCK17-B → LOCK17-A，无交错。
- 真实 pi delegate 集成：两个 worker 持同一 lock 运行 `pi --mode json`，B 先执行、A 等待；session 中消息顺序为 LOCK-B → LOCK-A，无交错。
- 锁设计满足“跨进程有效、同一员工串行、stale lock 恢复”；FIFO 在同一毫秒内按 hrtime/pid 排列，足够。
- 注意：存活但事件循环卡死的进程不会被抢占；需要人类 kill 或额外等待超时。不要为了“恢复”而抢占活进程，否则可能造成并发写。

### 6.3 咨询快照

- 目标 session 是 append-only：`SessionManager._persist` 用 `appendFileSync` 追加整行；正常任务期间不发生重写。
- 读取策略：读取整个文件字节，找最后一个 `\n`，只解析到该位置；忽略尾部半行。
- 模拟“有效行 + 半行交替写入”：
  - naive 全量解析：2000 次中 31 次失败（torn line）；
  - trim 到最后一个换行：2000/2000 成功，0 失败。
- 实际对一个正在 `pi --mode json` 运行的 session 做 80 次快照：77 次成功解析（3 次文件尚未创建），0 次解析失败。
- 实际 consult：把目标 session 复制到临时文件，以员工 agentDir + 临时 session 运行 JSON；目标文件 hash/mtime 完全不变；临时 session 追加后删除。
- 结论：
  - consult 不需要目标写锁；复制 + trim 即可。
  - 前提是**永不重写已有 session 文件**。`createBranchedSession` 只写新文件；generation 构造只写新文件；不要用 `_rewriteFile`/migration 在运行中改写。若未来必须重写，需短暂加锁或使用原子替换。
  - 目标 session 文件不存在时，consult 可以直接使用一个不存在的临时路径（pi 会创建），或用空 header；员工 profile 仍然生效。

### 6.4 status 与锁

- RPC `get_state`/`get_session_stats` 只读，不会创建/修改 session 文件（已验证 hash 不变），因此 `rteam status` 可以不加员工写锁。
- 若 session 正在追加，RPC 打开时解析到最后一个完整行；状态可能略滞后，可接受。
- 若要显示“忙碌”，读取锁 owner 文件或 RPC `isStreaming` 均可；推荐锁 owner + RPC state 组合。

---

## 7. 1.6 TUI 子进程

### 7.1 从 Node 启动 TUI

- 1.7.0 推荐：`spawn("pi", ["--agent-dir", employeeDir, "-na", "--session", sessionFile], { cwd: workspace, stdio: "inherit" })` 可用；`--agent-dir` 会同步设置子进程/扩展可见的 `PI_CODING_AGENT_DIR`。
- 兼容旧版：`spawn("pi", ["-na", "--session", sessionFile], { cwd: workspace, stdio: "inherit", env: { PI_CODING_AGENT_DIR: employeeDir } })`。
- 员工配置（AGENTS/skills/extensions/settings）正确加载；footer 显示模型/thinking/工作区。
- **stdio 必须是 TTY**。测试中把 wrapper 的 stdout 管道给 `tee` 会导致 pi 退化为 print mode 并报错；`rteam chat` 必须直接继承终端，不要把 stdout 接管道。
- `/quit` exit 0；SIGTERM exit 0，终端状态恢复（`stty -a` 正常）；1.7.0 复测同样成立。
- 嵌套 TUI（Node wrapper → pi TUI）在 tmux 下正常；退出/重启均恢复（1.7.0 复测）。

### 7.2 重启流程

已验证：

```text
TUI(gen-1) → compact → handoff → exit 0
→ wrapper 读取 handoff
→ 构造 gen-2（B2）
→ spawn TUI(gen-2) with stdio inherit
→ 新 TUI 正常显示 compacted session
→ /quit → exit 0
```

- wrapper 应在循环中处理 handoff（一次 chat 可能多次 compact/重启），但要有最大重启次数保护。
- 锁必须覆盖整个 wrapper 生命周期（首次 TUI + 所有重启），退出/异常时 finally 释放；进程被 kill 由 stale lock 清理。
- 终端恢复：TUI 自身处理 SIGTERM/正常退出；wrapper 不要在 TUI 退出后重置终端（会干扰 shell），只需等待/检查 exit code。

---

## 8. 1.7 `.rteam` 路径保护

### 8.1 write/edit 拦截

扩展 `tool_call` hook：

```ts
pi.on("tool_call", async (event, ctx) => {
  if (event.toolName !== "write" && event.toolName !== "edit") return;
  const target = event.input?.path;
  if (typeof target !== "string") return;
  const resolved = realResolve(ctx.cwd, target);
  const company = fs.realpathSync.native(companyDir);
  if (resolved === company || resolved.startsWith(company + path.sep)) {
    return { block: true, reason: `BLOCKED: ${event.toolName} may not write inside .rteam` };
  }
});
```

实测：

- 绝对路径 `.rteam/evil-abs.txt`：blocked，`isError:true`。
- 相对路径 `.rteam/evil-rel.txt`：blocked。
- `sub/../.rteam/evil-dotdot.txt`：blocked。
- `edit` 目标 `.rteam/edit-target.txt`：blocked，文件未变。
- 嵌套 `ctx.executeTool("write", ...)`：`tool_call` hook 同样触发并 blocked。
- **lexical resolve 的 symlink bypass**：`ws/company-link -> .rteam`，写 `company-link/evil.txt` 会绕过；改用“最近存在祖先 realpath + 剩余路径拼接”后 blocked。
- 1.7.0 复测：同一 realpath 方案继续有效，`company-link/evil-v17.txt` 被 blocked。
- `read` 不拦截；员工可以读取 `.rteam` 内文件（包括 `auth.json` 软链接目标）。

### 8.2 bash 限制

- `bash` 工具可以直接 `echo pwned > .rteam/evil-bash.txt`，成功写入。
- 这是已知边界：`tool_call` 只能检查命令字符串，无法阻止 shell 任意重定向/脚本/perl/base64 等绕过；`bash` 还可创建 symlink/hardlink 绕过 write/edit 的路径检查。
- v1 建议：
  - 文档明确“`.rteam` 保护只覆盖 write/edit（含嵌套调用），不覆盖 bash”；
  - 可选 bash 命令启发式拦截（包含 `.rteam` 且包含写操作/重定向），但必须标注可绕过；
  - 真正的隔离留到容器/OS 级 sandbox（v1 不做）。
- 另外，员工可以 `read`/`bash cat` 读取 `auth.json`，密钥保密不能依赖路径保护。

---

## 9. 需要规划 AI / 用户确认的决策点

### D1. pi 版本与 `--agent-dir`（已随 1.7.0 升级解决）

- 当前 PATH 中的 `pi` 已是 **1.7.0**，`--agent-dir` 已正式可用且优先于 `PI_CODING_AGENT_DIR`。
- 建议 rteam v1 明确以 **pi >= 1.7.0** 为目标，直接使用 `--agent-dir`；仍可保留 `PI_CODING_AGENT_DIR` 作为兼容/后备。
- 需要确认：是否把 `@earendil-works/pi-coding-agent` 声明为依赖，以使用 `SessionManager` 类型/运行时；还是只依赖 `pi` CLI + 自己解析 session v3。

### D2. JSON 模式下的 `compact_self`（仍必须确认）

- 一个 `pi --mode json` 进程在 settle 后立即 dispose，`ctx.compact()` 无法完成；从工具直接调用还会 abort 当前 turn。1.7.0 不再出现 stale ctx 崩溃，但 manual compaction 仍被 abort。
- 可选：
  1. **推荐**：`compact_self` 在 JSON/delegate 中只写 request 标记，supervisor 在任务边界用 RPC compact + 新代；交互 TUI 仍实时 compact。
  2. delegate 改用 RPC 模式（保持同步等待），使 `ctx.compact()` 可在进程存活期间完成；但这改变“delegate 用 JSON 模式”的宏观决策。
  3. `compact_self` 仅支持交互模式；JSON 模式返回不可用，依赖自动 compact。
- 需要规划 AI 明确选哪条，不能静默降级。

### D3. 交互 TUI 自动 compact 的代际时机（建议确认）

- 当前实验：自动 compact 可能在一个任务内连续发生多次；扩展等 `agent_settled` 后写 handoff，只产生**一个**新代。
- 若严格“每次 compact 都创建新代”，应在 `session_compact` 后等到最近的 `turn_end` 就 handoff + shutdown；代价是可能截断当前任务的后续 assistant turn，需要 wrapper 决定是否自动发送“继续”。
- 需要确认：是“每个 compact 事件一代”，还是“一次 chat 会话结束时合并所有 compact 建一代”。

### D4. 工具白名单的严格程度（建议确认）

- `settings.json defaultTools` 不能排除员工扩展工具；只有 CLI `--tools` 严格 allowlist 可以。
- 若 v1 要求严格员工工具白名单，rteam 启动器需要计算并传 `--tools`；否则扩展现有 `settings.json` 语义即可。
- 需要确认是否把 `rteam` 强制加入每个员工工具列表。

### D5. 工作区 `AGENTS.md` 的隔离（建议确认）

- 工作区根 `AGENTS.md` 会无条件进入员工系统提示；工作区 `.pi` 可用 `-na` 忽略。
- 若要求员工完全看不到工作区指令，需要 `--no-context-files` + 显式注入员工 AGENTS；这会改变 prompt 构造和缓存前缀。
- 需要确认 v1 是否接受“员工能看到工作区 AGENTS.md”。

### D6. 凭据共享风险（建议确认）

- `auth.json` symlink 不复制明文，但员工可读取；多员工并发刷新锁不共享。
- 需要确认 v1 接受该风险并在 README 说明，或要求实现凭据代理/OS 隔离（超出 v1）。

### D7. 取消/超时语义（1.7.0 已改善，仍需确认策略）

- JSON 模式 SIGTERM（1.7.0）：exit 143，但 session 自动补 `toolResult: Command aborted` + `assistant stopReason:"aborted"`，测试无残留 bash 子进程；SIGTERM 是推荐取消方式。
- JSON 模式 SIGINT（1.7.0）：仍不优雅，可能留下不完整 tool call 和残留 detached bash 子进程；不要用 SIGINT 做超时。
- RPC `abort` 更优雅：工具结果 `Command aborted`、assistant `aborted`、`agent_settled.aborted:true`。
- 需要确认：delegate 超时是否仍坚持 JSON + SIGTERM，还是允许 RPC 模式执行 delegate；是否需要在异常退出后额外做 session 完整性检查。

---

## 10. 可复用原型位置

本次实验脚本在 `/tmp/rteam-probe`（临时目录，未纳入仓库）：

- `lock/lock.mjs`：FIFO 锁 + stale 恢复（锁逻辑与 pi 版本无关）。
- `lock/pi-worker.mjs`：锁 + 真实 pi delegate 集成（1.4/1.7 均验证）。
- `make-gen.mjs` / `gen-probe17.mjs`：B2 代际构造原型（17 为 1.7 路径版本）。
- `supervised-probe.mjs` / `supervised-probe17.mjs`：JSON safe-point kill → 新代 → continuation 全流程。
- `chat-wrapper-probe.mjs` / `chat-wrapper-probe17.mjs`：TUI → handoff → 新代 → 重启 TUI。
- `snapshot-test.mjs`：append-only 快照 trim 测试。
- `signal-probe.mjs`：1.7.0 SIGTERM/SIGINT session 清理对比。
- 各员工 profile 与 session 实验数据也在 `/tmp/rteam-probe/ws/.rteam`。

如需，我可以把这些原型整理到仓库的 `probe/` 目录并加最小 README；当前为避免混淆实现代码，未自动加入。

---

## 11. 对后续任务组的直接影响（已按 1.7.0 更新）

- 任务组 2：数据模型需要增加 `generation` 文件路径、`parentSession`、`current` pointer、atomic write、fallback 校验；`employee.json` 读写必须原子。
- 任务组 3：
  - 所有子进程加 `-na`、`--agent-dir <employeeDir>`、`--session` 绝对路径；
  - delegate 使用 stdin 传 prompt；JSON 事件解析不能依赖退出码；
  - RPC 运行器自行实现 UI 自动取消；
  - 锁覆盖 delegate/chat/compact；consult 不加锁、快照 trim；
  - 超时用 SIGTERM（1.7.0 会修复 session）；SIGINT 不作为取消手段。
- 任务组 4：
  - `write`/`edit` 路径保护用 realpath；嵌套调用也覆盖；
  - `compact_self` 需按 D2 决策实现；JSON 模式不能直接 `ctx.compact()`；
  - 员工身份从 `RTEAM_EMPLOYEE`/扩展配置读取，已验证 env 可用。
- 任务组 5：
  - 代际构造采用 B2；`compaction_end` 为安全点；区分 `agent_end` 前后；
  - 交互 TUI 的 handoff/shutdown/restart 已在 1.7.0 复测；
  - 自动 compact 的 TUI 代际时机按 D3 决策。
- 任务组 6：README 必须写清 bash 保护边界、auth 可读风险、`-na` 隔离、`--agent-dir` 用法、JSON 模式 `compact_self` 限制。

---

**任务组 1 到此结束。pi 已升级到 1.7.0，`--agent-dir` 和 SIGTERM 清理问题已解决；仍请确认 D2–D7（尤其是 D2）后，再进入任务组 2。**
