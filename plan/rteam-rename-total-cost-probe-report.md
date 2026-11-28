# rteam 员工改名与总费用 — TG1 探查报告

> 状态：**探查完成，未改任何产品代码**（`git status` 只有本报告）。
> 基线：HEAD `dde9d7a`，pi 1.7.0，Node 24.16.0，`npx tsx --test test/*.test.ts` **209/209 pass**。
> 产物脚本在 `/tmp/rename-probe/`（会话副本等大文件已删除，脚本可重跑）。

## 0. 结论速览

| # | 探查项 | 结论 | 对计划的影响 |
| --- | --- | --- | --- |
| 1 | `parentSession` 旧路径 | **GO**：pi 从不读取该字段来 resume/加载；真实 pi resume + RPC 加载在父路径不存在时完全正常（exit 0、模型正常回复、`get_session_stats` 正常）。只有 TUI `/resume` 列表把它当树边，父缺失即降级成根节点 | 保留“不重写历史”的决策；把“`/resume` 里每代显示为独立根”写进已知限制 |
| 2 | 改名锁与等待者 | **GO，但必须 3 处修正**：① idle 检查必须新增真正的 `tryAcquire()`，`timeoutMs:1` 不可用（10 次里 4 次在空闲锁上误报 BUSY）；② 旧锁目录 **既不能删也不能移动**——两者都会让已排队的 waiter 永久悬挂（`delegate` 默认无限等待，实测 >6s 不返回）；③ 必须用 `staleMs:0` 语义把死进程当 idle（否则崩溃后 30s 内无法改名） | TG2 加 `tryAcquire`；tombstone 原地保留；idle 判定排除死 pid |
| 3 | 改名事务边界 | **GO**：事务顺序与回滚点明确。`employee.json.name` 与目录名交叉校验，只 move 目录会立刻 EMPLOYEE_INVALID；生成扩展硬编码 `employee`+绝对 `employeeDir`，不重写会在下次 compact/handoff 时**重建旧目录**（出现幽灵员工）；凭据 symlink 是绝对路径，move 不破坏；sessions 字节完全不变；旧 overlay 可按旧名删除（不依赖员工目录存在） | TG2 按“company→employee→move→metadata→extension→overlay”实现，扩展重写必须在锁内且回滚时还原 |
| 4 | 费用口径 | **GO，但口径要改**：pi 的 `get_session_stats.cost` = assistant + `compaction`/`branch_summary` usage + `usage` 条目 + `toolResult` usage。只算 assistant 会低于逐代 `cost` 之和约 11%（planner：0.7338 vs 0.8245）。按 entry id 去重是必须的：真实数据重复率 27%（planner 2.725109 → 1.988814）；重复 id 的费用值 100% 一致（95/95、105/105） | TG3 扫描器对齐 pi 的 `getSessionStats` 汇总源，统一按 entry id 去重 |
| 5 | 性能/边界/失败隔离 | 全量扫描极便宜（≈14.8MB / 6 员工 / 13 文件 = **0.36s** 含 Node 启动；46.5MB = 140ms）。`status` 本身按员工逐个起 pi RPC（~0.5–1s），扫描成本可忽略。缺 id / 同文件重复 id / 坏行 / 缺文件都按保守策略处理，且不影响其他员工 | TG3 用流式逐行扫描 + 明确 warning 计数；失败只降级为 `-` |

**没有触发“立即停止”条件**（`parentSession` 不影响 resume；锁策略可以做到无悬挂；去重可靠）。

---

## 1. parentSession 语义

### 1.1 代码事实

- rteam 只 **写** 不 **读**：`src/generation-builder.ts:140` `parentSession: oldSessionPath`（旧 generation 文件的**绝对路径**，位于旧员工目录内）；`src/generation.ts:59-70` 只在 `validateSessionHeader` 里校验它是不是字符串。`grep -n parentSession src/` 无任何读取路径。
- pi 侧只有一处读：`pi/packages/coding-agent/src/core/session-manager.ts:869` `const parentSessionPath = header.parentSession;`，用途是填 `SessionInfo.parentSessionPath`（`:883`）。
- 该字段唯一消费者：`pi/packages/coding-agent/src/modes/interactive/components/session-selector.ts:196-220`
  ```ts
  const parentPath = session.parentSessionPath ? getSessionPathKey(session.parentSessionPath) : undefined;
  if (parentPath && byPath.has(parentPath)) { byPath.get(parentPath)!.children.push(node); } else { roots.push(node); }
  ```
  → **父路径不存在 = 该会话变成根节点**，不报错、不抛异常、不读父文件。
- 与之无关但看一眼更放心：`agent-session-runtime.ts:246-261`、`session-manager.ts:1703`、`:1876` 只是**新建**会话时写入该字段，与加载/恢复无关。

### 1.2 真机验证（`/tmp`，未触碰 `.rteam/`）

构造与 rteam 完全同构的会话头（`cwd` + `parentSession` 指向 `.../alice/sessions/gen-0001.jsonl`），然后 `mv alice bob` 让父路径失效：

```
parentSession: /tmp/rename-probe/sess/alice/sessions/gen-0001.jsonl
exists now: False

$ pi --print --session /tmp/rename-probe/sess/bob/sessions/gen-0002.jsonl \
      --model deepseek/deepseek-v4-flash "Append exactly the word RESUMED-OK and nothing else."
RESUMED-OK
EXIT=0
```

RPC 侧同样正常（且证明 pi 不会改写 header）：

```
$ node rpc-stats.mjs .../bob/sessions/gen-0002.jsonl
get_state: {"success":true,"sessionFile":".../gen-0002.jsonl","sessionId":"4b1f4a71-..."}
get_session_stats: {"success":true,"cost":0.0012413,...,"assistantMessages":3}

header parentSession after resume: /tmp/rename-probe/sess/alice/sessions/gen-0001.jsonl   (未改写)
entries now: 10                                                                            (追加成功)
```

另一个对照：真实 rteam 会话文件（planner gen-0003 的 2.1MB 副本，父路径指向仍存在的旧文件）RPC 加载与统计同样正常；而“父路径不存在”的用例由上面 `--print` 与 RPC 两个实验直接覆盖。

### 1.3 结论与限制

- 硬改名 + 不重写历史是安全的；resume/`--session`/`rteam history`/`consult` 都不受影响。
- 唯一可见后果：TUI `/resume` 里该员工的 4 个 generation 变成 4 个并列根节点（丢失层级），**纯展示**。
- 若将来做 `rteam history --tree` 之类功能，需要自己按 `parentFile`（metadata 内的相对路径）重建层级，不能依赖 session header。

---

## 2. 改名锁与等待者

### 2.1 现有锁的事实

- `src/lock.ts:138` `getLockStatus()` 只返回 `{held, owner?, stale}`，**不返回队列长度**；排队信息只能自己 `readdirSync(locks/<name>/queue)`。
- `acquire()`（`:191-249`）**总是先写 ticket 再等**，没有非阻塞入口；`timeoutMs` 默认 0 = 永远等；等待判定在循环顶部 `:221`，之后才 `listTickets()[0] === ticketName && tryAcquireHeld()`。
- `LockAcquireOptions` 已支持 `staleMs`（`src/types.ts:271-275`），每次 acquire 可覆盖。
- 管理操作锁序固定 **company → employee**（`src/management.ts:66-88`）；`delegate` 的初始 `loadEmployee` 在取锁**之前**（`src/runtime.ts:534`），取锁后重新 `loadEmployee`。

### 2.2 实测 1：`timeoutMs:1` 不能当 tryAcquire（关键修正）

空闲锁上重复 10 次 `acquire({timeoutMs:1, staleMs:0})`：

```
{"event":"BUSY","waitedMs":1,"code":"LOCK_TIMEOUT"}      ← 误报
{"event":"IDLE-ACQUIRED","waitedMs":142}
{"event":"BUSY","waitedMs":1}   {"event":"BUSY","waitedMs":1}   {"event":"BUSY","waitedMs":1}
{"event":"IDLE-ACQUIRED","waitedMs":126} ... (共 6 次成功)
```

4/10 在**完全空闲**的锁上误报 `LOCK_TIMEOUT`。原因：`:221` 的 `Date.now() - startedAt >= timeoutMs` 在每次循环顶部判断，`ensureDir ×2 + writeFileSync ticket` 有时就花掉 ≥1ms。
→ **TG2 必须在 `src/lock.ts` 增加真正的 `tryAcquire()`**（写 ticket → `cleanStale` → 若不是队首就删 ticket 返回 `undefined` → 否则 `tryAcquireHeld`），不能靠超时值模拟。

对照：`timeoutMs:1` 在**有活锁持有者**时表现正常（`BUSY waitedMs=90`），在有**活 waiter** 排队时也正常（`BUSY waitedMs=87`）。

### 2.3 实测 2：旧锁目录删/移 → waiter 永久悬挂（必须“原地 tombstone”）

场景：holder 持锁 3s，waiter 以 `timeoutMs: 0`（= `rteam delegate` 的默认）排队，然后对锁作用域动手。

| 动作 | 结果 |
| --- | --- |
| `rm -rf locks/alice` | holder 释放后 waiter **6s 后仍未返回**（ticket 被删，`listTickets()` 永远不含自己）→ 只能 kill |
| `mv locks/carol locks/carol.tombstone` | 同上：waiter **仍未返回** |

两者都证明计划里“旧锁目录不改名、不移动、保留为空 tombstone”是**必要**的，而且“移动”与“删除”等价危险。`FifoLock` 把 `queueDir` 路径在构造时定死，目录一消失就再也不会成为队首。

### 2.4 实测 3：只移动员工目录（推荐做法）→ waiter 快速失败，不悬挂

```
A1 holder 持锁 3000ms                     HELD at 0
A2 delegate 排队(timeout 0)               STATUS held:true tickets:2
A3 mv employees/alice employees/bob       MOVED（锁目录不动）
A4 holder 释放 → waiter 拿到锁            ACQUIRED waitedMs 2807, ticketsNow 1
A5 waiter 重新 loadEmployee("alice")      LOAD_FAILED ms 2807 EMPLOYEE_NOT_FOUND
A6 旧名状态                               held:false stale:false tickets:0（tombstone 留下）
```

- 排队中的 waiter 会**等到自己顺位**，然后在同一毫秒内以 `EMPLOYEE_NOT_FOUND` 失败——不会悬挂，也不会丢 transcript。
- 改名**之后**才来的新 delegate 更快：`loadEmployee` 在取锁前（`runtime.ts:534`），实测 **148ms** 失败，且**不会新建** `locks/<old>` 目录（`ls locks` 只有 `carol.tombstone`）。
- 目标从未存在的名字：**153ms** 失败（同一路径）。

### 2.5 实测 4：死进程必须视为 idle

killed 的 delegate 会留下 `held/owner.json`（死 pid）+ ticket，`getLockStatus` 报 `held:false, stale:true, tickets:1`。此时：

```
acquire({timeoutMs:1, staleMs:0})  →  IDLE-ACQUIRED waitedMs 117，随后 status tickets:0（自愈）
```

若 idle 判定写成“目录非空 / tickets>0 就 busy”，改名会在崩溃后 30s（`DEFAULT_STALE_MS`）内被误拒。→ TG2 用 `staleMs: 0` 的单次尝试，顺带清掉死 ticket。

### 2.6 推荐的改名取锁序列

```
1. 校验 old/new 名称合法、old != new、new 不存在（employeesDir/new）
2. 取 company mutation lock（默认 30s，与 recruit/update/fire 一致）
3. tryAcquire(old 员工锁, staleMs:0)          → undefined ⇒ EMPLOYEE_BUSY（立即，不等待）
4. 顺带检查 try-ish 新名的锁作用域：若 locks/<new> 有活 ticket/活持有者 → warning（不阻断）
5. ...事务步骤（见 §3）...
6. 释放旧员工锁（不删目录），再释放 company 锁（与 management.ts 顺序一致）
```
- 顺序 company → employee 与现有管理操作一致；employee 是**非阻塞**获取，所以**不可能**与 `delegate`/`fire` 形成环。
- 自己这次 tryAcquire 拿走的那张 ticket 在释放时删除；tombstone 目录保留空 `queue/`、`held/`。
- 不要“空闲就顺手删 tombstone”：删除只能在自己持锁时做，而释放后到删除之间任何新 waiter 都会丢 ticket（§2.3）。**v1 不清理**，一个历史名字留一个空目录。

---

## 3. 改名事务边界

### 3.1 名字出现在哪些地方（已核对）

| 位置 | 内容 | 改名处理 |
| --- | --- | --- |
| `.rteam/employees/<name>/` | 目录名 | `renameSync` |
| `employee.json.name` | 与目录名**交叉校验**（`src/employee.ts:131-137`） | 必须同步改，否则 EMPLOYEE_INVALID |
| `extensions/rteam-agent.ts` | `employee` + 绝对 `employeeDir`/`companyDir`，首行 marker `// @rteam-generated`（`src/scaffold.ts:53` marker，`:79-85` 渲染） | 必须用新 identity 重写 |
| `.rteam/locks/<name>/` | 锁作用域 | **不动**（tombstone） |
| `.rteam/runtime/chat/<name>/v1-<hash>` | chat overlay（`src/chat-presentation.ts:441-458`） | 删旧；新名天然新建（root 含员工名） |
| `sessions/*.jsonl` header | `parentSession` 旧绝对路径、`cwd`=workspace | **不重写**（§1） |
| `sessions/compact-request.json` | 含 `employee: <旧名>` | 不需要处理：`delegateEmployee` 起步就 `removeCompactRequest`（`src/runtime.ts:544`） |
| `sessions/handoff.json` | 无绝对路径，随目录一起移动 | 不需要处理 |
| `auth.json` / `models.json` | **绝对** symlink（实测 `-> /home/robineatcorn/.pi/agent/auth.json`） | move 不破坏 |
| `company.json` | 只有 schemaVersion/时间戳，无员工列表 | 不需要处理 |
| `AGENTS.md` / 历史消息 / `from` | 纯文本引用旧名 | 按计划不重写 |

### 3.2 实测：完整事务（`/tmp` workspace，员工 `emma` 带 4 个真实 generation）

脚本按推荐顺序执行 company 锁 → 单次尝试 employee 锁 → 校验 → `renameSync` → metadata → `ensureRteamAgentExtension(agentExtensionIdentity(ws,new))` → 释放：

```
steps: companyLock held, employeeLock held, validation ok, generatedExtension true,
       moved true, metadata renamed, extension {written:true, skippedCustom:false}, reload "fiona"
after: oldExists false
       lockScope true, lockScopeTickets 0            ← tombstone 原地保留
       name fiona, generation 4, generations [gen-0001..gen-0004]
       extensionHead: employee "fiona", employeeDir ".../employees/fiona"
       sessionsIdentical true                        ← 4 个 session 文件 sha256 完全不变
```

随后只读命令全部正常：`list` 显示 `fiona yes 4 4`，`show fiona` 正常，`history fiona` 4 代齐全，`status fiona` 起真实 pi 成功。

### 3.3 实测：只 move 目录（半完成）立刻不可用

```
mv employees/dave employees/dave2（未改 metadata）
$ rteam list
bob    ERROR  -  -  employee.json.name "alice" does not match employee directory "dave"
$ rteam delegate dave --task hi
rteam: dave: employee.json.name "alice" does not match employee directory "dave"   (145ms)
```

### 3.4 实测：不重写生成扩展 → 幽灵目录

旧扩展仍声明 `employeeDir: .../employees/alice`，用旧 identity 触发一次 compact 请求写入（`writeCompactRequest` → `writeFileAtomicSync` → `ensureDir(dirname)`，`src/fs-utils.ts:93`）：

```
before: stale dir exists? false    employees = bob,carol,dave2
after : stale dir exists? true     employees = alice,bob,carol,dave2
$ rteam list
alice  ERROR  -  -  No employee.json in /tmp/.../employees/alice
```

→ 扩展重写不是“锦上添花”，漏掉会**复活旧名并污染 `list/status`**。

### 3.5 实测：回滚可行

模拟“move 成功、metadata 写入失败（EACCES）”：

```
afterFailure:  oldLoadable "EMPLOYEE_NOT_FOUND"
               newLoadable "employee.json.name \"fiona\" does not match employee directory \"gina\""
rolledBack:    true
afterRollback: oldLoadable "fiona"，newExists false，generation 4
```

失败窗口 = `renameSync` 到 metadata 落盘之间（~1–2ms），此时**两个名字都不可用**。因为 company+employee 锁在手，其他写命令看不到；但 `list/show/status/history` **不取锁**，可能看到一行 ERROR。缩小窗口的做法：move 之前先把新的 metadata JSON 和新的扩展文本在内存里准备好，move 后直接原子写。

### 3.6 哪些步骤可回滚，哪些必须停

| 步骤 | 失败时 |
| --- | --- |
| 校验（名字/存在性/自定义扩展） | 无副作用，直接报错 |
| `renameSync` | 目录没动，直接报错 |
| 写 `employee.json`（move 之后） | **必须** `renameSync` 移回；metadata 未写则无需还原 |
| 重写生成扩展 | 移回目录 + 若扩展已写则用旧 identity 再写一次 |
| 删除旧 overlay | 移回目录；overlay 缺失会在下次 chat 自动重建（可容忍） |
| **移回失败**（EACCES/ENOSPC） | 无法自动恢复：员工停在“新目录 + 旧 metadata”的不可用状态。**必须停止并给出明确修复指引**（手工改 `employee.json.name`），不要继续释放前假装成功 |
| 释放锁 | 无法回滚也无所谓（`finally` 里做） |

### 3.7 自定义 `rteam-agent.ts`

- 识别方式：文件存在且内容**不含** `@rteam-generated`（`src/scaffold.ts:87-102`，marker 判断在 `:97-99`），marker 常量 `RTEAM_GENERATED_MARKER` 目前**未导出**（`src/scaffold.ts:53`）。
- 实测 `rteam update carol`（人为写入自定义扩展）：只 warning `agent-extension-custom`，**不覆盖**。
- → TG2 需要：导出 marker 或新增 `isGeneratedAgentExtension(employeeDir)`；**在 move 之前**判定“存在且非生成版 ⇒ 拒绝改名”（计划要求）；文件不存在视为可生成（`ensureRteamAgentExtension` 会新建）。

### 3.8 旧 chat overlay

- 删除不需要员工目录存在：`removePresentationOverlay({employeeDir, companyDir, name, settings})` 只按名字拼路径。实测对“目录已不存在 + overlay 存在”的情况返回 `{removed:true}`。
- overlay 内容是到员工目录的 symlink（含 `bin → employees/<name>/bin`）+ 生成的 `settings.json/meta.json`；`bin` 是 symlink 时 move 保留了 fd/rg 缓存；若某员工 overlay 内是**真实** `bin/`（copy 模式），删除会丢缓存、下次重新下载——写进已知限制即可。

---

## 4. 费用口径

### 4.1 pi 的 cost 到底包含什么

`pi/packages/coding-agent/src/core/agent-session.ts:4363-4416` `getSessionStats()` 累加来源：

1. `entry.type === "usage"`（如 `cache_warm`）的 `entry.usage`
2. `branch_summary` / `compaction` 的 `entry.usage`
3. `message.role === "toolResult"` 的 `message.usage`
4. `message.role === "assistant"` 的 `message.usage`

`Usage.cost` 在 pi 1.7 是**对象** `{input, output, cacheRead, cacheWrite, total, totalFromProvider?}`（`pi/packages/ai/src/types.ts:477-507`），取总额用 `cost.total`。

### 4.2 实测：逐代 `get_session_stats.cost` == (assistant + compaction + usage + toolResult)

用 planner 4 个真实 generation 的**冻结副本**，逐文件跑真实 pi RPC 与本地扫描对比：

| 文件 | pi `cost` | 扫描总额 | assistant | compaction | 差值 |
| --- | --- | --- | --- | --- | --- |
| gen-0001 | 0.672226 | 0.672226 | 0.620496 | 0.051729 | **0** |
| gen-0002 | 0.763287 | 0.763287 | 0.670434 | 0.092853 | **0** |
| gen-0003 | 0.824485 | 0.824485 | 0.733824 | 0.090661 | **0** |
| gen-0004 | 0.465112 | 0.465112 | 0.415574 | 0.049537 | **0** |

结论：把四类 usage 都算上，扫描结果与 pi **逐位相等**；只算 assistant 会低估（gen-0003 差 0.0907 = 11%）。

### 4.3 真实数据：跨 generation 重复 message id 确实存在

| 员工 | 代数 | assistant 条数 | 唯一 id | 重复条数 | 重复金额（总额） | 只算 assistant（去重） | +compaction（去重） | 朴素逐代相加 | 去重节省 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| planner | 4 | 574 | 479 | 95 | $0.736295 | 1.846424 | **1.988814** | 2.725109 | **27.0%** |
| engineer | 4 | 907 | 802 | 105 | $0.378003 | 1.324920 | 1.485262 | 1.863265 | 20.3% |
| investigator | 2 | 291 | 245 | 46 | $0.157330 | 2.018356 | 2.077099 | 2.234429 | 7.0% |
| consult-researcher | 1 | 112 | 112 | 0 | 0 | 0.286817 | 0.286817 | 0.286817 | 0 |
| net-researcher | 1 | 62 | 62 | 0 | 0 | 0.082973 | 0.082973 | 0.082973 | 0 |
| researcher002 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | — |

> 每个员工都取**同一时刻的冻结快照**后计算（`/tmp/rename-probe/snap/<name>`）；engineer/planner 是活跃会话，不同时刻取快照数字会不同（例如 engineer 早期一次活跃读数 840 条 / raw 1.455934）。重复金额含被复制的 compaction 条目。

- 重复机制在代码里是必然的：`buildGenerationFromCompaction` 的 `copyEntry` 保留原 `id`（`src/generation-builder.ts:76-78, 146-170`），被保留的 message 和 compaction 条目都会被复制进下一代。
- 真实 session 中 `type:"usage"` 条目与 `toolResult.usage` 计数为 **0**（6 个员工全部为 0，deepseek），但 pi 代码里会累加二者，扫描器必须支持。
- 同一个 id 最多出现 **2** 次；**95/95、105/105 组重复 id 的费用完全一致** → “先到先得”去重是安全的。
- 单文件内**没有**重复 id（所有真实文件 `dupSameFile = 0`），也没有缺失 id、没有坏行。

### 4.4 `status.cost` 只是当前 generation

改名并继续用真实 pi 起 status：

```
$ rteam status fiona --json
{"target":"fiona","generation":4,"cost":0.46511194800000016,
 "sessionFile":".../employees/fiona/sessions/gen-0004.jsonl"}
```

0.465112 = 只剩 gen-0004 一个文件的 `getSessionStats`；同员工跨代去重总额是 **1.988814**。即计划的 `cost`（当前 session）vs `totalCost`（跨代去重）区分是必要且可实现的。

### 4.5 边界值处理建议（已用合成 fixture 验证）

fixture：3 个 generation + 1 个 metadata 里记录但文件缺失的 generation，含 `cost` 为数字、`{total}`、缺失 `cost`、缺失 `usage`、无 `id`、compaction usage、`usage` 条目、toolResult usage、坏行、同文件重复 id。

| 情况 | 建议 | 说明 |
| --- | --- | --- |
| `usage` 缺失 | 计 0，**不**逐条 warning（汇总成 `missingCostEntries`） | 末条 assistant 可能尚未带 usage |
| `usage.cost` 是数字 | 采用 | 老会话/第三方兼容 |
| `usage.cost.total` 是数字 | 采用（真实数据 100% 走这里） | |
| 其它形状（含 `null`/字符串/NaN） | 计 0 + warning | 用 `Number.isFinite` 过滤 |
| entry 无 `id` | **每个条目各算一次** + `missingIdEntries` warning | 计划口径；代价是复制品会重复计入（宁可高估也不漏报） |
| 同文件内重复 id | 先到先得 + warning | 真实数据为 0，防御性 |
| 同一 id 费用不同（跨代） | 保留先出现的值 + warning | 真实数据 0 例；不要静默取最大/最小 |
| 坏行 | 跳过 + 计数 warning | 但**末尾无换行的半行**应当静默跳过（扫描正在运行的 generation 时） |
| metadata 记录但文件缺失 | 跳过 + warning，不计入 | 孤儿文件（不在 metadata）直接忽略 |
| 去重 key | `entry.id`（跨表统一） | compaction 的 id 与 message 的 id 同域，实测无冲突 |

注意：去重判断要在“取值”之前做，否则复制品会把 `missingCostEntries` 计数放大（fixture 里 5 次 → 去重后应为 2 次）。

---

## 5. 性能、失败隔离与 TG3 接口建议

### 5.1 成本

| 数据 | 大小 | 读全量 + `split` + `JSON.parse` | 分块流式 |
| --- | --- | --- | --- |
| 合成 5k 条 | 4.6MB | 18ms（RSS 94MB） | 16ms |
| 合成 50k 条 | 46.5MB | 140ms | 121ms |
| 真实整仓（6 员工 13 文件） | ≈14.8MB | **0.36s 含 Node 启动**（≈0.15s 实际扫描） | — |

- 真实仓库单文件最大 2.17MB（planner gen-0001），单员工合计最大 7.2MB（planner 4 代）；`status` 每个员工都要起一次 pi RPC（~0.5–1s），扫描成本占比 <2%。
- `status` 目前是**串行** `for … await` 每个员工（`src/cli.ts:902-909`），不会因为扫描产生并发风暴。
- 建议用逐行/分块读取（`readline` 或 1MB 分块），避免把 46MB 的 `split` 数组同时留在内存；不必设大小上限，但可记 `bytesScanned`。

### 5.2 失败隔离（现状）

- 员工级：`runStatus` 每个 target 独立 try/catch（`src/cli.ts:902-909`），失败只影响这一行。
- 损坏 session 不影响 status：给 fiona 的**归档** generation 追加坏行后，`history` 标 `valid: no` + warning（exit 0），`status` 仍 exit 0（pi 只读当前 generation）。
- `listEmployees` 对坏员工返回 `{name, error}`，`status` 会**静默跳过**这些员工（`filter(entry => entry.employee !== undefined)`）。加 `COST` 列不影响这一点。

### 5.3 建议的 TG3 接口

```ts
// src/cost.ts
export interface EmployeeCostScan {
  totalCost: number;            // 跨代去重（assistant + compaction/branch_summary + usage + toolResult）
  generationsScanned: number;
  generationsMissing: number;
  entriesCounted: number;
  duplicatesSkipped: number;
  missingCostEntries: number;
  missingIdEntries: number;
  malformedLines: number;
  warnings: Diagnostic[];
}

export function scanEmployeeCost(employee: LoadedEmployee): EmployeeCostScan;   // 不抛异常（保留 loadEmployee 的错）
export function formatCost(total: number): string;                               // "$0.0000"
```

- 复用 `employee.metadata.generation.generations`（metadata 才是真相来源），路径用 `join(employee.employeeDir, record.file)`。
- `EmployeeStatus.totalCost?: number`；扫描失败 ⇒ 字段缺省 + `warnings`，不改变退出码。
- `status` 表格列：`NAME ACTIVE BUSY GEN MODEL THINKING CONFIG COST CONTEXT ACTIVITY`（**插在 CONFIG 之后**）。
  - 现有断言只用到 `row[0]/[4]/[5]/[6]` 与表头字符串（`test/cli-thinking.test.ts:182-188`、`:230-231`），插在索引 7 **不会**移位，只有表头那行需要改 —— 计划里“COST 列会破坏现有测试”的风险比预想小。
- `show`：文本加 `Total cost: $x.xxxx`；`show --json` 加 `totalCost`（现有测试都是按键取值，加字段安全）。

### 5.4 其他实现提示

- `rename` 的 agent schema **不需要新字段**：`target`（旧名）和 `name`（新名）已存在（`src/agent-extension.ts:196-206`），只需在 `ACTIONS`（`:181-191`）加 `"rename"`、加 `assertPermission(caller, "manage")`（参考 `:930-931`/`:1026`）并禁止 `target === identity.employee`。
- CLI 需要 `parseManagementLockTimeout` 同款 `--lock-timeout`（`src/cli.ts:338,465,518` 已有用法），`runRename` 应为 `async`（`main` 已 await）。
- `rename` 后必须 `loadEmployee(newName)` 复验（`validateEmployeeMetadata` 已在写入前跑一遍）。

---

## 6. 对 TG2–TG4 的修正建议（相对计划原文）

**TG2（改名）**

1. 新增 `FifoLock.tryAcquire(options)`（非阻塞、单次、`staleMs` 可覆盖），**不要**用 `timeoutMs:1` 模拟（4/10 误报）。
2. idle = `tryAcquire(old)` 成功；失败即 `EMPLOYEE_BUSY`（不等待、不排队）。`staleMs: 0` 让死进程/死 ticket 自动清理。
3. 旧锁目录**原地保留**：`rename` 不删、不移、不清理（删或移都会让已排队 waiter 永久悬挂，`delegate` 默认无限等待）。
4. 校验顺序：名字合法 → `old != new` → old 存在 → new 不存在 → 生成扩展 marker 检查（**先于** move）。
5. move 前预生成 `metadata` JSON 与扩展文本；move 后立即原子写，缩小“两个名字都不可用”的窗口（~1–2ms，`list/show/status` 不取锁会看到）。
6. 失败必须移回目录（+ 还原已写内容）；**移回失败**时停止并给出人工修复指引。
7. 旧 overlay 删除放在事务成功之后，按旧名调用 `removePresentationOverlay`（不依赖旧目录存在），失败只 warning。
8. 可顺带检查 `locks/<new>` 是否有活 ticket/持有者并给 warning（罕见，但不该静默）。
9. 测试要覆盖：半完成态（只 move）后 `list` 报错、扩展未重写导致幽灵目录、`tryAcquire` 在空闲/活持有/活排队/死进程四种状态下的行为。

**TG3（总费用）**

1. 口径改为**对齐 pi 的 `getSessionStats`**：assistant + `compaction`/`branch_summary` + `type:"usage"` + `toolResult.usage`，统一按 `entry.id` 去重。计划原文“只统计 assistant message 的 usage”会系统性低估（planner −11%）。
2. `cost.total` 优先、数字次之、其它形状计 0；`Number.isFinite` 过滤；`cost` 缺失不逐条 warning。
3. 去重先于取值（否则 `missingCostEntries` 会因复制品放大）。
4. 末尾无换行的半行静默跳过；其它坏行计数 warning。
5. 失败降级：`totalCost` 缺省 + warning，退出码不变；`status` 只有 `COST` 列显示 `-`。
6. 表头插在 `CONFIG` 之后 → 现有行索引断言不受影响，只需改 `test/cli-thinking.test.ts:182` 表头字符串。
7. 文档写清：`cost` = 当前 generation（pi 当前 session）；`totalCost` = 跨代去重；两者都只是“catalog/账单估算”，不等于 provider 账单。

**TG4（回归/文档/验收）**

1. 基线是 **209** 个测试（已实测 209/209 pass），不是 146/182。
2. 验收手工项保持 ⏳：TUI 里改名的可见性、`/resume` 里多代并列根、真实 TUI 下 `COST` 列。
3. 已知限制补 4 条：`/resume` 树降级、历史 `parentSession` 陈旧、改名期间 `list/status` 可能瞬时 ERROR、`locks/` 每个历史名字留一个空 tombstone；copy 模式 overlay 删除会丢 fd/rg 缓存。

---

## 7. 未验证边界

1. **真实 TUI**：`/resume` 列表降级为根节点、改名后 TUI 内 `/trust`/`/model` 行为未在真实 TUI 里点过（只在源码和 headless 层验证）。
2. **跨文件系统 rename**：`renameSync` 同树内是原子的；未验证 `employees/` 被 bind-mount 到其它设备（会 `EXDEV`）。计划范围外。
3. **NFS/SMB 锁**：`FifoLock` 的 `mkdir`/`readdir` 语义在 WSL2 ext4 上验证；网络文件系统的异常未测。
4. **并发 `rename` + `fire --purge`**：两者都取 company→employee，顺序一致；未做双进程真机对撞（只用单进程模拟 + 代码顺序核对）。
5. **真实模型下的 compaction 频率**：compaction usage 占单文件 cost 约 5–12%（deepseek 4 代），其它 provider/更长会话的比例未知。
6. **`usage` 条目 / `toolResult.usage`**：真实数据中为 0，只有合成 fixture 验证；pi 的 `cache_warm` 在什么条件下写入未追。
7. **`provider` 侧账单差异**：`cost.totalFromProvider` 只对部分 provider 为 true，未逐一核对。
8. **改名后旧名字被复用**（`recruit <old>`）：tombstone 锁作用域会被复用，只验证了“空 tombstone 可正常获取”，未验证真实 delegate 全链路。
