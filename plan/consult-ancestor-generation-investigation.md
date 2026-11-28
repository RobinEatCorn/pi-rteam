# 调查报告：`rteam consult` 能否指定祖先代际？

> 调查方式：静态代码路径 + 现有测试审阅 + `/tmp` 临时公司 fake-pi 实验。
> 结论基于仓库当前 `src/` 与已编译 `dist/`（`dist` 时间戳晚于 `src`，抽查关键函数一致）。
> 时间盒内完成；未进入实现、未提交。

---

## 1. 结论先行

**否（不支持按代际/指定 session 咨询）。** `rteam consult`（CLI）、员工侧 `rteam` 工具 `action=consult`、内部 `consultEmployee()` 三层都没有 `generation` / `session` / `history` 参数，全部固定读取目标的**当前代际文件** `employee.currentGenerationPath` 并做临时快照；因此不能指定祖先代际。

需要区分两点：

- **祖先内容可能“间接”出现在当前代里**：compaction 生成的新代包含压缩摘要和保留的近期消息，且新 session header 的 `parentSession` 指向旧代文件；但这是当前代文件自带的内容/元数据，不是 consult 能选择旧代。
- **self-consult 实际读当前代**：目标允许是调用者自己（没有像 delegate 那样的 self 拒绝），读的是调用者**当前正在使用的 generation**，不是上一代；compact 之后 self-consult 读新代（gen N），不是 gen N-1。

---

## 2. 证据表

### 2.1 API 与解析层

| 位置 | 证据 | 结论 |
|---|---|---|
| `src/cli.ts:618-636` | `CONSULT_USAGE` 只有 `--question` / `--from` / `--concurrency` / `--timeout` / `--json`；`runConsult()` 的 option 表同样只有这四项 | CLI 没有 `--generation` / `--session` |
| `src/cli.ts:58-72` | `parseArgs({ ..., strict: true })`，解析失败直接 `usageError` | 未知参数不是“忽略”，而是报错退出 |
| `src/cli.ts:652-657` | `consultMany(root, targets, { question, from }, { timeoutMs, concurrency })` | 下层输入只有 question/from |
| `src/agent-extension.ts:168-211` | `RTEAM_TOOL_SCHEMA` 的 `properties` 无 `generation` / `session` / `history`；第 170 行 `additionalProperties: false` | 工具 schema 不接受代际参数 |
| `src/agent-extension.ts:791-813` | `action === "consult"` 只读 `target`、`question`、`concurrency`、`runnerOptions`；**没有** self 检查 | 无目标代际选择；self-consult 未被拒绝 |
| `src/agent-extension.ts:761-764` | delegate 有 `"An employee cannot delegate to itself"` | 对比：consult 没有对应逻辑，self-consult 是允许的 |
| `src/runtime.ts:65-68` | `ConsultInput { question: string; from?: string }` | 内部函数没有 generation/session 字段 |
| `src/runtime.ts:661-718` | `consultEmployee()` 开头 `loadEmployee`、`assertActive`，随后 `snapshotSession(employee.currentGenerationPath)` | 固定读 `currentGenerationPath` |
| `src/runtime.ts:673-680` | `const snapshot = snapshotSession(employee.currentGenerationPath)`；`new RpcProcess({ ...rpcOptions(...), sessionFile: snapshot.file })` | 即便 `rpcOptions()` 默认给当前代，这里也被显式覆盖为当前代的快照 |
| `src/runtime.ts:184` | `rpcOptions()` 返回 `sessionFile: employee.currentGenerationPath` | 默认 session 来源也是当前代 |
| `src/runtime.ts:646-659` | `snapshotSession()` 复制源文件，`lastIndexOf("\n")` 截断残缺尾行 | 快照只来自单一源文件；无祖先合并 |
| `src/runtime.ts:721-730` | `consultMany()` 逐目标调用 `consultEmployee()` | 无额外 generation 透传 |
| `src/rpc.ts:254,275-276` | `this.sessionFile = resolve(options.sessionFile)`；spawn 参数包含 `--session <sessionFile>` | RPC 的 `--session` 完全由调用方传入；consult 传入的是快照文件 |
| `src/employee.ts:338,361-369` / `src/types.ts:58-78` | `currentGenerationPath` 由 `metadata.generation.currentFile` 解析；`generations: GenerationRecord[]` 记录 index/file/status/parentFile | 祖先记录存在，但 consult 不消费 `generations` |
| `src/generation-builder.ts:140` | 新代 session header 写入 `parentSession: oldSessionPath` | 当前代文件里确实有祖先**路径**，但不是内容选择 API |
| `src/employee.ts:395-402` | `getEmployeeHistory()` 只返回 `GenerationInspection[]`（record/path/exists/valid/entryCount/compactionCount…） | `history` 能列旧代，不能把旧代交给 consult |

### 2.2 README 与现有测试

| 位置 | 证据 | 结论 |
|---|---|---|
| `README.md:391-405` | consult 选项无代际参数；“copies a trimmed snapshot of the target's **current session**” | 文档承诺就是当前 session |
| `README.md:819-822` | `consult` 和 `status` 不取写锁 | consult 无锁，快照读取 |
| `README.md:190-191` | delegate/consult/chat/model change 不创建 generation | consult 不切换代际 |
| `test/runtime.test.ts:273-303` | consult 快照临时路径 `/rteam-consult-/`，原 target session hash/mtime 不变；**没有** compact 后 consult 的断言 | 只验证“不写目标”，未验证代际选择（因为不存在） |
| `test/runtime.test.ts:324-344` | consultMany 失败隔离/并发 | 无 generation 参数 |
| `test/agent-extension.test.ts:266-272` | consult 只测 `target: ["bob"]` | 无 self-consult / generation 覆盖 |
| `test/cli.test.ts:135-138` | CLI consult 基础 happy path | 无 `--generation` 覆盖 |

### 2.3 实测命令

**CLI 层：**

```text
$ node dist/cli.js consult --help
Usage: rteam consult <name...> --question <text> [options]
Options:
  --question <text> ...
  --from <name> ...
  --concurrency <n> ...
  --timeout <seconds> ...
  --json

$ node dist/cli.js consult alice --question q --generation 1
rteam: Unknown option '--generation'. ...
exit=2

$ node dist/cli.js consult alice --question q --session sessions/gen-0001.jsonl
rteam: Unknown option '--session'. ...
exit=2
```

**目标名不能编码代际：**

```text
$ node dist/cli.js consult 'alice@1' --question q
rteam: alice@1: Invalid employee name "alice@1". ...
exit=1
```

**`/tmp` 临时公司实验（fake-pi）：**

实验流程：`init` → `recruit alice` → 在 gen-0001 写 `GEN1-ONLY-MARKER` → `compactEmployee()` 生成 gen-0002 → **在 compact 之后手动向已归档的 gen-0001 追加** `GEN1-ARCHIVED-AFTER-COMPACT` 作为判别标记 → 执行 `consultEmployee(root, "alice", { from: "alice" })`。

输出（摘要）：

```text
compact: { old: 1, next: 2, oldFile: 'sessions/gen-0001.jsonl', newFile: 'sessions/gen-0002.jsonl' }
current after compact: 2 sessions/gen-0002.jsonl
gen records: [
  {"index":1,"file":"sessions/gen-0001.jsonl","status":"archived","parentFile":null},
  {"index":2,"file":"sessions/gen-0002.jsonl","status":"current","parentFile":"sessions/gen-0001.jsonl"}
]
self-consult text: CONSULT-REPLY
snapshot ... {
  equalsGen2: true,
  hasGen1Marker: true,                       // gen2 保留了原 gen1 的消息
  hasArchivedAfterCompactMarker: false,      // 没有读取 compact 后写入 gen1 的新内容
  hasCompactionSummary: true,
  headerParentSession: '/tmp/.../sessions/gen-0001.jsonl'
}
starts: [
  { mode: 'rpc', session: '/tmp/.../sessions/gen-0001.jsonl' },       // compact 读 gen1
  { mode: 'rpc', session: '/tmp/rteam-consult-.../session.jsonl' }    // consult 读快照
]
```

判别点：consult 快照与 gen-0002 **逐字节相同**（`equalsGen2: true`），且不含“compact 后追加到 gen1”的标记。说明 consult 只读 `currentGenerationPath`，不读祖先文件。

**员工工具 self-consult 实测：**

直接调用已编译 extension 的 `tool.execute`（临时公司同一 gen2，identity=alice，`target: "alice"`）：

```text
self-consult isError: undefined
text: alice: AGENT-SELF-OK
tool schema properties: [ action, target, name, task, expectedOutput, question, ... ]  // 无 generation
additionalProperties: false
latest snapshot: ... { hasArchivedAfterCompactMarker: false, hasCompactionSummary: true }
```

并且该次快照与 gen-0002 逐字节相同（`cmp` 返回 0）。额外传入 `generation: 1` 时，直接 `execute` 不报错但也完全忽略它；在真实 pi 中该参数会先被 `additionalProperties: false` 的 schema 拒绝。

**`history` 只给元数据：**

```text
$ node dist/cli.js history alice --json
gen-0001: archived; present; valid; entries=4; compactions=1
gen-0002: current;  present; valid; entries=3; compactions=1
```

`history` 能列出旧代文件路径、条目数、compaction 数，但没有把旧代内容送入 consult 的 API。

**pi 侧父 session 行为（排除“parentSession 自动合并”）：**

`parentSession` 在 pi 1.7.0 中是 session header 元数据，用于 session selector 的树形展示；加载 session 时 `SessionManager._setSessionFile()` 只 `loadEntriesFromFile(this.sessionFile)` 读取**当前文件**，不会递归读取 `parentSession`（`.../pi-coding-agent/dist/core/session-manager.js:556` 仅读取 header 字段，`:682` 只加载本文件）。因此 consult 快照里保留的 `parentSession` 路径不会让 pi 自动把祖先内容并入上下文。

---

## 3. 两种“上一代”含义分别回答

### 3.1 能否让 consult 读取目标员工的祖先 generation（gen 3 咨询 gen 1/2）？

**不能（受支持 API 范围）。**

- CLI：未知 `--generation`/`--session` 直接 exit 2；也没有目标名后缀语法（`alice@1` 被员工名校验拒绝）。
- agent tool：schema 无该字段且 `additionalProperties: false`；consult 分支只读 target/question/concurrency/timeout。
- 内部 `ConsultInput`：只有 `question` / `from`。
- `consultEmployee()` 无条件使用 `employee.currentGenerationPath`；`consultMany()` 只做并发映射。
- `rpc.ts` 的 `--session` 虽然可以由调用方传入任意路径，但 rteam 内部 `consultEmployee()` 固定传快照文件；CLI/agent 没有任何入口把路径传进来。

**技术上可绕过（但不是 consult API）：**

1. 用 `read`/`bash cat` 直接读取 `.rteam/employees/<name>/sessions/gen-XXXX.jsonl`（guard 允许读 `.rteam`；测试 `test/agent-extension.test.ts` 也确认 `cat .rteam/company.json` 不被 block）。
2. 手动修改 `employee.json` 的 `generation.current/currentFile` 指向旧代，再 consult；这会改变“当前代”语义，且需要写 profile，不是只读/受支持的 consult 选择。
3. 手动用 pi `--session` 打开旧 session；这是绕过 rteam，不是 `rteam consult`。

这些都不应被表述为“consult 支持祖先代际”。

### 3.2 self-consult 允许吗？实际读的是当前代还是上一代？

- **允许。** agent tool 的 consult 分支没有 self 检查；delegate 有 `cannot delegate to itself`，consult 没有。CLI 没有真正的“调用者身份”，只有自由文本 `--from`，因此 CLI 的“self”只是“目标名字恰好是自己”，也不阻止。
- **读当前代。** `consultEmployee()` 对目标（包括自己）只取 `currentGenerationPath`。实测 self-consult 的快照与 gen-0002 完全一致；gen-0001 在 compact 后追加的标记没有出现。
- **compact 之后**：当前代是 gen N，self-consult 读 gen N（包含 compaction summary + 保留消息），不是 gen N-1。
- **运行中 self-consult**：当前 session 正在被自己的 RPC 进程写入；consult 无锁，`snapshotSession()` 只读到最后一个完整换行（会丢掉未写完的尾行），但仍然是当前代，不是上一代。没有证据表明会读到“上一代”。

---

## 4. API 边界

| 层 | 能指定代际？ | 能指定 session 路径？ | self-consult | 实际读取 |
|---|---|---|---|---|
| CLI `rteam consult` | 否（`--generation` 报 Unknown option，exit 2） | 否（`--session` 报 Unknown option） | 无身份概念；可指定任意目标名，包括自己的名字 | 目标 `currentGenerationPath` 快照 |
| agent tool `action=consult` | 否（schema 无字段，`additionalProperties: false`） | 否 | 允许（无 self 拒绝） | 目标的 `currentGenerationPath` 快照 |
| 内部 `consultEmployee()` | 否（`ConsultInput` 无字段） | 否（`sessionFile: snapshot.file` 硬编码） | 是（传自己的 name 即可） | 同上 |
| `consultMany()` | 否 | 否 | 同上 | 逐目标 `consultEmployee()` |
| `history`（CLI/tool） | 只列旧代元数据/路径 | 否 | 可查自己 | 不进入模型上下文 |
| 手动 `pi --session gen-0001.jsonl` | 可打开旧 session | 可 | 可 | 但这是绕过 rteam，不是 consult |

补充：`consult` 不加员工写锁，`compact`/`delegate` 加锁；因此 consult 读到的是“调用瞬间的当前代快照”，不是某个被锁保护的稳定代际。归档代文件正常情况下不再被写，若未来支持按代 consult，归档代反而比当前代更安全。

---

## 5. 现状的实际行为

1. **仅有当前代**：`consultEmployee()` → `snapshotSession(employee.currentGenerationPath)` → `RpcProcess({ sessionFile: snapshot.file })`。没有遍历 `metadata.generation.generations`。
2. **compact 前**：读 gen-0001 快照。
3. **compact 后**：`compactEmployee()` 把 `current` 指向新代（gen-0002）并归档 gen-0001；consult 自动读 gen-0002。实测快照与 gen-0002 逐字节相同。
4. **旧代是否可读**：文件仍在 `sessions/`，`history` 能看到路径/条目数；但没有 consult 入口。理论上模型可用 `read` 工具直接读文件，或人工用 pi 打开，但这不是受支持的 consult 代际选择。
5. **代际内容继承**：gen N 含 compaction summary、`firstKeptEntryId` 之后的保留消息、以及 `parentSession` 路径；所以“问当前代”可能间接得到上一代的摘要/部分消息。这是内容继承，不是“按代咨询”。
6. **半写 session**：consult 无写锁；`snapshotSession()` 会截掉最后一个不完整行（`test/runtime.test.ts:305-322` 有覆盖），但这只影响当前代快照的完整性，不改变“不能选祖先代”的结论。
7. **不创建代际**：consult 正常完成不会修改 `employee.json` 或生成新 session；README 与 `docs/acceptance.md` 均如此声明。

---

## 6. 若要做“按代咨询”：高层最小改动方向与风险（不实现）

### 最小改动方向

1. **输入模型**
   - `src/runtime.ts` 的 `ConsultInput` 增加可选 `generation?: number`（建议只接受**已存在的 generation index**，默认当前代）。
   - `ConsultResult` 增加实际使用的 `generation`（便于 CLI/agent 回报与审计）。
2. **解析与校验（只按 index，不接受任意路径）**
   - 在 `consultEmployee()` 中：
     - 默认仍用 `currentGenerationPath`；
     - 若传了 `generation`，从 `employee.metadata.generation.generations` 找到 `index === generation` 的 `GenerationRecord`；
     - 校验 `exists` + `valid`（可复用 `inspectGeneration`/`inspectSessionFile`），用 `join(employee.employeeDir, record.file)` 作为快照源；
     - 找不到/已删除/无效时返回 `GENERATION_MISSING` 或 `INVALID_INPUT`，不要静默回退到当前代。
   - 明确禁止 `--session <path>`、`../`、绝对路径，避免路径穿越和绕过 guard。
3. **CLI**
   - `CONSULT_USAGE` 增加 `--generation <n|current>`（默认 `current`）；`runConsult()` 解析后透传 `consultMany`。
4. **agent tool**
   - `RTEAM_TOOL_SCHEMA` 增加 `generation: { type: "integer", minimum: 1 }`；consult 分支读取并透传；结果文本/`details` 里回报 consulted generation。
5. **测试**
   - compact 出 gen1/gen2 后，`consult --generation 1` 的快照应等于 gen-0001、`--generation 2`/默认等于 gen-0002；不存在的 index 报错；self-consult `--generation 1` 读旧代（若产品允许）。
6. **文档**
   - README consult 选项、agent tool 表、`docs/acceptance.md` 增加“代际选择”语义与错误码。

### 主要风险

- **信息边界/权限语义变化**：`consult` 权限从“读当前上下文”变成“可读该员工全部历史代际”，包括已 compact 掉的敏感内容；self-consult 更会绕开 compaction 的上下文收敛目的（无限回忆旧上下文）。建议默认关闭按代读取，或新增独立权限/显式 `--generation` 才生效。
- **旧代文件不再“当前”**：可能缺失、损坏、被人工清理；`history` 的 `valid` 检查必须前置，否则快照会把坏文件交给 pi。
- **旧 session 的工具/模型状态陈旧**：旧代可能记录了旧工具集、旧 system prompt、旧 model_change；按代 consult 得到的行为/答案可能与当前配置不一致，需要在报告中标注 consulted generation 与 source file。
- **路径安全**：只能按 `generations[].index` 解析并校验 `record.file` 仍在 `sessions/` 下；绝不能把 CLI/agent 传入的路径直接塞给 `snapshotSession()` 或 `--session`。
- **并发/锁**：归档代不可变，快照安全；但当前代仍可能被 delegate/chat 半写，现有“截断残缺尾行”只保证 JSONL 可解析，不保证语义一致。若支持 `current` 选择，保留现有行为并在文档说明。
- **代际编号变化**：repair/fallback 可能改变 `current` 指针（`recoverCurrentGeneration`），按 index 读取需要明确“按记录 index”还是“按文件”；建议 index 为唯一键并要求记录存在。
- **审计与可观测性**：`ConsultResult` 若不记录实际代际，CLI/agent 无法证明读的是哪一代；应把 `generation` 和源文件加入结果/JSON。

---

## 7. 未验证 / 不确定项

1. **真实 pi + 真实模型**：实验使用 `test/fixtures/fake-pi.mjs` + 包装脚本，不验证真实 provider 在读取旧代内容后的回答质量/行为；只验证 rteam 传给 pi 的 `--session` 来源和快照内容。
2. **并发 self-consult**：未在真实 delegate/chat 运行中实测“同时 self-consult”；静态代码显示 consult 无锁、快照截断尾行，但未做时序实验。
3. **真实 pi 的 parentSession 行为**：只审阅了 pi 1.7.0 `dist/core/session-manager.js`，确认加载只读当前文件；未启动真实 TUI/真实 session 验证 selector 的树形展示与 `newSession({ parentSession })` 的其他路径。
4. **dist 与 src 一致性**：抽查了 `dist/runtime.js`、`dist/cli.js`、`dist/agent-extension.js` 的关键分支与 src 一致，但未逐行 diff 全部 dist。
5. **Windows 路径/权限**：未验证 Windows 下 `sessions/` 路径、`snapshotSession` 临时目录和 `--session` 传参。
6. **实验对归档 gen-0001 的人为追加**：为了判别“是否读了旧代”，在 `/tmp` 临时公司里 compact 后修改了归档 gen-0001；这不影响仓库，也不代表正常运维行为。

---

## 8. 合规声明

- **没有调用任何 rteam 工具**（未使用 `rteam` action=list/show/history/consult/delegate/compact/...；本报告中的“实测”均为 `node dist/cli.js` 或直接导入 `dist/*.js` 的只读/临时实验）。
- **没有反向委派**。
- **没有 commit**。
- **没有修改 `src/`、`test/`、员工 profile 或 `.rteam/`**；仓库内仅新增本报告 `plan/consult-ancestor-generation-investigation.md`。
- 实验产物全部在 `/tmp/rteam-ancestor-exp/` 与 `/tmp/rteam-ancestor-*` 临时目录。
