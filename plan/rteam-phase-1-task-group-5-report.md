# rteam Phase 1 · 任务组 5 实施报告

> 状态：任务组 5 已完成。
> 日期：2026-11-28。
> 运行环境：Linux，Node.js 24.16.0，pi 1.7.0。
> 最终真实模型验收：`deepseek/deepseek-flash`（不再使用 pro）。
> 实现提交：`4ca1c4d`（`feat: implement rteam phase 1 task group 5`）。
> 本报告作为后续文档提交单独保存。
> 范围：非交互 RPC 代际 supervisor、TUI 自动 compaction 转生、overflow recovery、最大重启、current pointer 崩溃恢复。

---

## 0. 结论摘要

任务组 5 在任务组 3/4 的 RPC 运行器、B2 构造器、扩展 handoff 之上，实现了完整的“每个实际 compact 事件创建一代”路径：

- `delegate` 现在监听 RPC `compaction_end`；mid-run compaction 在安全点 abort 当前 run，B2 构造新代，自动 continuation 继续原任务。
- post-run compaction 先捕获已经完成的最终答复，再在安全点结束进程、创建新代并返回该答复，不重启、不重复回答。
- 多个 mid-task compaction 会逐个创建代，直到任务完成或达到 `--max-generations`。
- TUI 中任何自动 threshold/overflow compaction 都会写 handoff 并调用 `ctx.abort()`，让 handoff compaction 成为最新 entry；`rteam chat` 建新代并以 continuation prompt 重启 TUI。
- 真实 TUI 已验证一次 chat 中连续 gen3 → gen4 → gen5，并由 continuation 完成原任务。
- current pointer 指向缺失文件时回退到最新有效代并原子修复 `employee.json`，旧代不删除。
- 79 项测试通过；真实 pi 1.7.0 + flash 模型完成 RPC 和 TUI 验收。

没有修改 pi 核心代码。

---

## 1. 交付物

### 1.1 新增/修改源码

```text
src/runtime.ts          supervisor、代际循环、usage 合并、post-run terminal、compact request 边界
src/rpc.ts              resultSince，用于安全点中断后的 partial run result
src/agent-extension.ts  自动 compaction handoff、continueWith、ctx.abort、pre-prompt 输入捕获
src/chat.ts             读取 handoff、建代、continuation prompt 注入、mismatch warning
src/employee.ts         current generation 缺失回退与原子 pointer 修复
src/handoff.ts          continueWith 字段
src/cli.ts              delegate --max-generations
```

### 1.2 测试

```text
test/runtime.test.ts             13（新增 5：mid/post/overflow/max/fallback 等）
test/agent-extension.test.ts      9（新增 3：automatic/pre-prompt/post-run）
test/generation-builder.test.ts   5（新增 current pointer fallback）
test/cli.test.ts                  3（新增 --max-generations 校验）
test/fixtures/fake-pi.mjs         auto compaction mid/post/overflow 事件
```

合计 **79 项测试**。

---

## 2. 非交互 RPC supervisor

### 2.1 事件模型

真实 pi 1.7.0 的 compact 事件序列与探查报告一致。

mid-run threshold compaction：

```text
agent_start
turn_start
... tool_execution ...
turn_end
compaction_start {reason:"threshold"}
compaction_end   {result, willRetry:false}
turn_start
... next assistant ...
agent_end
compaction_start
compaction_end
agent_settled
```

post-run compaction：

```text
... assistant final ...
turn_end
agent_end
compaction_start
compaction_end
agent_settled
```

overflow recovery：

```text
compaction_end {reason:"overflow", willRetry:true}
```

`compaction_end` 发出时 compaction entry 已 append，session 文件可安全读取，且没有工具正在运行，因此是安全点。

### 2.2 单次 run 状态机

`runSupervisedPrompt`：

1. 在发送 prompt 前创建 `agent_settled` waiter；
2. 发送 prompt，等待 RPC `prompt` response；
3. 从 prompt 前的 event cursor 开始等待 `compaction_end`；
4. 成功 compaction 到达时：
   - 记录 event index，更新 cursor；
   - 判断是否已出现 `agent_end`；
   - 如果 compaction 在 `agent_end` 之前，或 `willRetry:true`：mid-run；
   - 如果已有 `agent_end` 且 `willRetry` 不为 true：terminal post-run；
5. mid-run：`rpc.abort()`，等待 settle，返回 `interrupted:true, terminal:false`；
6. post-run：先构造 pre-abort run result（保留最终 assistant 文本），再 `rpc.abort()`，返回 `interrupted:true, terminal:true`；
7. 失败/取消的 compaction（无 `result`、`aborted` 或 `errorMessage`）不建代，继续等待下一次 compaction 或 settle。

`resultSince` 是 `RpcProcess` 新增的公共方法，用于根据已经收到的 event 构造 `RpcRunResult`；它避免在 supervisor 中重复实现 assistant 文本/usage/compaction 提取。

### 2.3 delegate 代际循环

```text
acquire lock
reload employee
build initial delegate prompt
loop:
  spawn RPC on current generation
  run supervised prompt
  add usage
  if interrupted and !terminal:
    close RPC
    buildAndCommitGeneration(current + 1)
    reload employee
    restarts += 1
    check max restarts
    prompt = continuation prompt
    continue
  if terminal:
    close RPC
    buildAndCommitGeneration(current + 1)
    finalRun = captured final answer
    break
  else:
    finalRun = run result
    break
consume pending compact_self request if any
assert final result
return once
```

关键点：

- 每个成功的 mid-run compaction 建一代；每个成功的 terminal post-run compaction 也建一代。
- 旧 session 文件保留；`employee.json` 只在新代创建成功后切换 current。
- 调用方只收到最终 run 的答复；中间被 abort 的 run 不返回文本。
- usage 是跨所有 run 的累计值，包含被安全点中断的 run；成本更真实。
- 最终 `generation` 是最后一代；`restarts` 只统计 mid-run 继续次数，post-run terminal 不计 restart。

### 2.4 continuation

mid-run restart 使用：

```text
Your session was compacted at a safe point and moved to rteam generation N.

Continue the original delegated task from where it left off. Do not repeat work that is already complete. The original task was:
...
Expected output:
...
Work autonomously. ...
```

不把原调用方身份重复写入 continuation；原任务上下文已在 compact summary 和保留消息中。

### 2.5 最大重启

`TaskRunnerOptions.maxRestarts` 默认 8；CLI：

```bash
rteam delegate alice --task "..." --max-generations 8
```

员工工具 schema 也接受 `maxGenerations`。

超过上限时：

- 已发生的 compaction 仍先建代并更新 pointer；
- 然后抛出 `TASK_FAILED`，错误信息包含最大次数；
- 不继续 prompt，不无限重启。

测试覆盖 `maxRestarts=0`：创建 gen2 后明确失败。

### 2.6 compact_self request 与自动 compaction 的交互

- delegate 启动时清理 stale `sessions/compact-request.json`。
- 最终 run settle 后读取 request。
- 如果 final run 已有 post-run auto compaction，则 request 视为已被该 compaction 满足，删除 request、设置 `compactSelf:true`，不再额外调用 RPC compact。
- 否则在仍存活的 RPC 进程上执行 `compact`，关闭进程，B2 建代。
- `Nothing to compact` / `Already compacted` 作为良性 no-op，不作为任务失败。

---

## 3. 交互 TUI 自动 compaction

### 3.1 触发

`agent-extension` 现在处理所有 `session_compact` 成功事件，而不再只处理 `compact_self` 的 `compactInFlight`：

- `reason:"manual"` 且 `selfCompact`：self 请求；
- `reason:"threshold"`：自动阈值；
- `reason:"overflow"`：溢出恢复；
- post-run compaction：`agentEndSeen` 为 true。

### 3.2 handoff

同时满足：

- `ctx.mode === "tui"`；
- `RTEAM_HANDOFF_PATH` 存在（由 `rteam chat` 设置）；

时，扩展写：

```json
{
  "ok": true,
  "reason": "threshold",
  "compactionId": "...",
  "continueWith": "...",
  "at": "..."
}
```

然后调用 `ctx.abort()`（自动 compaction 路径）并 `ctx.shutdown()`。

`ctx.abort()` 的目的：

- 自动 compaction 可能在扩展写 handoff 后、TUI 真正退出前继续触发下一次 compaction；
- 如果不 abort，handoff 记录的是旧 compaction，而 chat 构造的新代会使用最新 compaction，出现 compactionId mismatch；
- abort 使当前 run 在安全点停止，handoff compaction 成为最新 entry。

`continueWith` 规则：

- self compact：通用 continuation；
- mid-run threshold/overflow（`agentRunActive && !agentEndSeen`）：通用 continuation；
- pre-prompt compaction（输入已捕获但 `agent_start` 尚未发生）：通用 continuation + 当前用户请求；
- post-run compaction（`agentEndSeen`）：不注入 continuation，只重启。

### 3.3 rteam chat

`chatEmployee` 循环：

```text
spawn TUI
if no handoff: return
read handoff
check ok
build B2 generation
commit
remove handoff
restarts += 1
initialPrompt = handoff.continueWith
restart TUI with `-- <initialPrompt>` if present
```

- continuation prompt 只传一次；下一次循环清空。
- handoff compactionId 与最新 compaction 不一致时输出 warning，并使用最新 compaction，而不是让 chat 直接失败。
- `--max-restarts` 仍限制整个 chat 生命周期的重启次数。
- TUI 退出码/信号语义保持不变。

真实 TUI 验收中，一次 chat 内连续：

```text
gen3 --auto compact--> gen4 --auto compact--> gen5
```

最终 flash 模型输出 `FLASH-TUI-DONE`，`/quit` 后 chat exit 0，无残留 handoff。

### 3.4 无法拦截 bash / 终端恢复

TUI 仍继承终端 stdio；真实 pi 1.7.0 在 `/quit` 和 SIGTERM 下终端状态正常。扩展没有改变 TUI 的信号处理。

---

## 4. 自动 compact 配置

生成的员工 `settings.json` 默认：

```json
{
  "compaction": {
    "enabled": false
  }
}
```

按员工开启：

```bash
rteam update alice \
  --setting compaction.enabled=true \
  --setting compaction.reserveTokens=100000 \
  --setting compaction.keepRecentTokens=20000
```

开启后的 threshold/overflow 都走 supervisor / TUI handoff 的同一条转生路径。

关闭时：

- 不会自动 compaction；
- `stopReason:"length"` 或 provider error 仍作为失败返回；
- 不会静默把 overflow 当作成功。

---

## 5. overflow recovery

- `compaction_end` 的 `willRetry:true` 即使发生在 `agent_end` 之后，也按 mid-task 处理：abort、建代、continuation。
- `willRetry:false` 且 `agent_end` 已出现：terminal post-run，捕获最终答复后建代返回。
- 关闭自动 compact 时，不触发 overflow compaction；任务以失败结束，提示上下文/长度问题。
- fake-pi 测试覆盖 overflow `willRetry` safe-point restart。

---

## 6. 崩溃恢复与 current pointer fallback

### 6.1 半写 generation 不生效

- B2 构造器仍是 tmp + atomic rename；
- 写入前拒绝覆盖已有代；
- 写入后 `inspectSessionFile` 校验 compaction entry；
- 失败删除新文件；
- `commitGeneration` 在 pointer 更新失败时删除新文件（默认回滚）。

### 6.2 current 文件缺失

`loadEmployee` 现在调用 `recoverCurrentGeneration`：

1. 读取 `employee.json`；
2. 如果 current generation 文件存在，直接使用；
3. 如果缺失，从 generations 中按 index 降序寻找最新 `exists && valid` 的代；
4. 将缺失的 current 标记 archived；
5. 将 fallback 标记 current，清除 `archivedAt`；
6. 原子写回 `employee.json`；
7. 写入 `runtime.lastError`，并在 `LoadedEmployee.warnings` 中加入 `generation-fallback`；
8. 返回 fallback 的 session 路径。

效果：

- current 文件被误删不会让员工永久不可用；
- 旧代文件保留，人工恢复后仍可切回；
- `rteam show` 会打印 warning；
- 没有可用代时仍抛出 `GENERATION_MISSING`，不伪造文件。

### 6.3 stale lock

任务组 3 的 FIFO + `owner.json` + heartbeat + pid-dead recovery 保持不变；任务组 5 未改变锁协议。

---

## 7. 测试

### 7.1 结果

```text
npm run typecheck   ✅
npm test            ✅ 79 tests
npm run build       ✅
git diff --check    ✅
```

测试分布：

| 文件 | 数量 |
|---|---:|
| `agent-extension` | 9 |
| `atomic` | 3 |
| `cli` | 3 |
| `company` | 6 |
| `generation-builder` | 5 |
| `guard` | 5 |
| `lock` | 4 |
| `operations` | 7 |
| `rpc` | 6 |
| `runtime` | 13 |
| `scaffold` | 7 |
| `tools` | 11 |
| **合计** | **79** |

### 7.2 新增覆盖

- mid-run auto compaction → gen2 + continuation + 最终只返回一次；
- post-run auto compaction → gen2 + 最终答复不重复；
- overflow `willRetry:true` → safe-point restart；
- 最大重启限制；
- TUI automatic mid-run handoff + `continueWith` + abort；
- pre-prompt自动 compaction 携带当前 user request；
- post-run handoff 不带 continuation；
- current pointer 缺失 fallback 与 metadata 修复；
- CLI `--max-generations` 参数校验；
- fake-pi auto compaction 事件。

---

## 8. 真实 pi 1.7.0 验收（flash）

最终验收员工使用：

```text
provider/model: deepseek/deepseek-flash
compaction: enabled=true, reserveTokens=990000, keepRecentTokens=1000
```

### 8.1 RPC delegate

任务：读取大文件后精确回复。

结果：

```text
text: FLASH-DONE + report
stopReason: stop
aborted: false
generation: 3
compactions: 2
restarts: 1
cost: 0.00117
```

历史：

```text
gen1: archived, compactions 1
gen2: archived, compactions 2
gen3: current,  compactions 1
```

supervisor debug：

```text
gen1 run: compaction index=45, agentEndSeen=false, terminal=false
         -> abort, build gen2, continuation
gen2 run: compaction index=198, agentEndSeen=true, terminal=true
         -> capture final, abort, build gen3, return
```

证明：

- mid-run compaction 一个事件创建一个代；
- post-run compaction 创建一个代；
- 两次 compaction、两次建代、一次调用返回；
- 没有重复最终答复。

### 8.2 TUI chat

同一 flash 员工，一次 `rteam chat`：

```text
gen3 --compaction--> gen4 --compaction--> gen5
```

- 扩展在 `session_compact` 写 handoff；
- `ctx.abort()` 后 TUI 退出；
- `rteam chat` 建代并传入 continuation prompt；
- 新 TUI 继续任务并输出 `FLASH-TUI-DONE`；
- `/quit` 后 chat exit 0；
- `handoff.json` 被删除；
- 终端恢复正常。

### 8.3 模型使用

最终真实验收全部使用 `deepseek/deepseek-flash`；没有继续使用 pro 进行验收。

---

## 9. 设计选择与偏离说明

### 9.1 post-run compaction 在安全点 abort，而不是等待 settle

探查报告建议 post-run 时“不 kill，settle 后建代”。实际实现：

- 在 `compaction_end` 先构造 pre-abort result，保留最终 assistant 文本；
- 然后 abort 当前 run；
- 关闭 RPC；
- B2 建代；
- 返回已捕获的最终答复，不 continuation。

原因：

- 确保 supervisor 观察到的每个实际 post-run compaction 都对应一个 generation；
- 避免同一 run 内继续产生多个 compaction 后只提交最新一个；
- 不改变“不重启、不重复答复”的语义。

这是任务组 5 在 post-run 路径上的实现细节调整，不影响宏观决策“每个 compact 事件一代”和“调用方只收到一次答复”。

### 9.2 TUI 自动 compaction 立即 abort

同样原因，TUI 扩展在自动 `session_compact` 后调用 `ctx.abort()`，而不是等 `agent_settled`；否则会连续 compact、只写一个 handoff，导致 compactionId mismatch 或丢代。

### 9.3 continuation prompt 不带完整原任务

mid-run continuation 使用通用提示 + 原任务文本（RPC）或通用提示（TUI）；TUI pre-prompt 情况额外携带当前用户输入。compact summary 和保留消息承担主要上下文。

### 9.4 D2

D2 仍未被用户显式最终确认。本次实现继续使用任务组 4 的推荐路径：

- TUI：`ctx.compact()` 后 handoff；
- RPC：`compact_self` 写 request，任务边界 RPC compact。

没有把 JSON 模式 `ctx.compact()` 静默降级。

---

## 10. 已知限制

- 如果同一个 RPC stdout chunk 中已经排队了多个成功的 post-run compaction 事件，supervisor 观察到第一个时只能基于最新 compaction 提交一个新代；真实 pi 的 post-run compaction 串行且耗时，正常不会触发该竞态。mid-run 路径按每个事件 restart。
- TUI 自动 compaction 会 abort 当前 run；用户可能短暂看到 “Operation aborted”，随后 continuation 继续。这是安全点转生的代价。
- usage 是跨重启累计；调用方看到的 usage 可能高于最后一次 run 的 usage。
- 真实模型 UI 自动拒绝/consult 临时清理的组合验证仍有任务组 1 残余项。
- 没有修改 pi 核心；`bash` 仍只是启发式保护。
- `maxRestarts` 是单次 delegate 的上限；不是员工生命周期总代数上限。

---

## 11. 下一步

1. 任务组 6：
   - README 最终安装/验收；
   - 端到端验收清单；
   - 记录任务组 1 残余验证结果；
   - 示例员工配置（职责中立）。
2. 真实模型 consult + UI 自动拒绝 + 临时文件清理组合验证。
3. 如需严格处理“同一 stdout chunk 多 post-run compaction”，可增加 per-event session snapshot 或 builder compactionId 选择；当前实现已覆盖真实 pi 串行路径。

---

## 12. 快速验证

```bash
npm install
npm run typecheck
npm test
npm run build

# fake supervisor
FAKE_PI_AUTO_COMPACT=mid \
RTEAM_PI_BIN="$PWD/test/fixtures/fake-pi.mjs" \
rteam delegate alice --task "test" --max-generations 3

# real flash
rteam recruit flashy --model deepseek/deepseek-flash
rteam update flashy --setting compaction.enabled=true
rteam update flashy --setting compaction.reserveTokens=990000
rteam update flashy --setting compaction.keepRecentTokens=1000
rteam delegate flashy --task "..." --max-generations 3 --json
rteam history flashy
```


---

## 13. 提交记录

```text
4ca1c4d feat: implement rteam phase 1 task group 5
```

实现提交包含：

- RPC compaction supervisor、安全点 restart、continuation、post-run terminal、overflow；
- TUI 自动 compaction handoff、`continueWith`、`ctx.abort`；
- current pointer fallback；
- `--max-generations`；
- 79 项测试；
- README、phase plan 和相关历史报告状态更新。

本报告文件在实现提交之后单独提交。
