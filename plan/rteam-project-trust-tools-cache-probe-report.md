# TG1 技术探查报告：项目 trust 继承、`/trust` 桥接与动态工具

> 对应计划：`plan/rteam-project-trust-tools-cache.md`（TG1）
> 前置调查：`plan/rteam-chat-trust-investigation.md`、`plan/rteam-chat-fd-ripgrep-investigation.md`
> 方式：真实 pi 1.7.0 RPC + 项目/agentDir 临时扩展 + pi dist 代码审阅。未启动 TUI，未做模型调用。
> 时间盒内完成；停在 TG1，未进入实现、未提交。

---

## 1. 结论先行

### 1.1 Trust 桥接（A/B）

**推荐：overlay 的 `trust.json` 直接 symlink 到 operator 全局 `<globalAgentDir>/trust.json`；overlay 重建时把 `trust.json` 纳入 preserved 集合，不要删除/替换这个 symlink。**

- `ProjectTrustStore.setMany()` 使用 `writeFileSync(trustPath, ...)`，**不会临时文件 rename**，所以写入会穿透 symlink，symlink 本身保留；实测通过。
- 但 pi 的 trust 文件锁路径是 `<trustPath>.lock`，不同 overlay symlink 的锁路径不同；多个员工同时 `/trust` 时**不是同一把锁**，存在并发覆盖/写坏的残余风险。TG2 需加 rteam 级全局锁或采用“退出后写回”替代方案。
- 全局 trust 读取 helper 可以直接镜像 `ProjectTrustStore.get(cwd)`：读 `<globalAgentDir>/trust.json`，按 canonical cwd 向上匹配。实测 `--agent-dir` 的 trust store 只读该 agentDir 的 `trust.json`；全局 `~/.pi/agent/trust.json` 不会被 overlay 自动读取。

### 1.2 动态工具（C）

**推荐：trusted 模式不再传静态 `--tools`，只传 `--exclude-tools`（deny 列表）；项目 extension 注册的 direct 工具会自然 active。**

- 静态 `--tools read,bash` 会把扩展工具从 **`getAllTools()` 注册表整体过滤掉**，不是只过滤 active；此时 `setActiveTools()` 也无法激活（工具根本不在 registry）。
- 不传 `--tools` 时：`probe_tool` 自动出现在 `getAllTools()` 且 active；`--exclude-tools probe_tool` / `probe_*` 能阻止注册和激活，满足 deny 需求。
- 不传 `--tools` + extension 在 `session_start` 调用 `setActiveTools()`：可精确控制 active 集合；实测 project extension 的 `session_start` 先于 agentDir extension 的 handler 执行，因此 agentDir 的 rteam extension 可以看到项目工具并设置最终集合。作为“需要精确白名单”时的备选方案可行，但比 `--exclude-tools` 复杂。
- 额外发现：`--tools '*'`（通配）也会让项目工具 active，但同时激活所有 builtins/codemode/tool_search，属于“全开”方案，不建议作为 trusted 默认。

### 1.3 status 隔离（D）

**PASS。** `status` 走 RPC `-na`，项目 extension 不执行（probe log 完全不出现）；同一项目 `-a` 时 extension 会在 `session_start` 执行。保持 status `-na` 必要且有效。

---

## 2. 证据表

### 2.1 pi trust 机制

| 位置 | 证据 | 结论 |
|---|---|---|
| `dist/core/trust-manager.js:8-17` | trust-requiring 列表：`settings.json`、`mcp.json`、`extensions`、`skills`、`prompts`、`themes`、`SYSTEM.md`、`APPEND_SYSTEM.md` | 项目 `.pi` 任一存在即触发 |
| `dist/core/trust-manager.js:157-175` | `hasTrustRequiringProjectResources(cwd)` 检查 cwd/.pi 及祖先 `.agents/skills` | 裸 `.pi` 不触发 |
| `dist/core/trust-manager.js:177-207` | `ProjectTrustStore(agentDir)` → `this.trustPath = join(resolvePath(agentDir), "trust.json")`；`setMany()` 走 `writeTrustFile` | trust store 在**当前 agentDir**，不是固定 `~/.pi/agent` |
| `dist/core/trust-manager.js:101-110` | `writeTrustFile`：`mkdirSync(dirname(path))` + `writeFileSync(path, ...)` | **直接写，不 rename**；symlink 会被穿透，symlink 保留 |
| `dist/core/trust-manager.js:112-120` | `acquireTrustLockSync(path)` 使用 `lockfilePath: `${path}.lock`` | 锁按 trustPath 命名；不同 overlay symlink 路径 = 不同锁 |
| `dist/core/project-trust.js:18-25` | `if (options.trustOverride !== undefined) return options.trustOverride;` | `-a`/`-na` 优先于 saved trust |
| `dist/core/project-trust.js:38-58` | 无 override 时读 saved decision，再按 `defaultProjectTrust`（默认 ask） | 保存决策 + 无 UI 下 ask 为 false |
| `dist/cli/args.js:266-271` | `-a` → true；`-na` → false | 命令行语义 |
| `dist/main.js:642,668-672` | `new ProjectTrustStore(agentDir)`；有 override 时 `shouldResolveProjectTrust=false` | 确认 agentDir 与 override 的优先级 |
| `dist/modes/interactive/interactive-mode.js:4613-4640` | `/trust` → `new ProjectTrustStore(services.agentDir).setMany(...)` | `/trust` 写当前 agentDir 的 trust.json |
| `dist/core/agent-session.js:1204-1211` | `_isAllowedTool(name)`：先 `_excludedTools`，再 `_allowedTools` | 静态 `--tools` 是硬过滤 |
| `dist/core/agent-session.js:2989-2991,3021,3033` | registry 构建和 active 计算都先 `.filter(_isAllowedTool)` | 被 `--tools` 排除的 extension tool 连 `getAllTools()` 都不出现 |
| `dist/core/mcp-servers.js:22-25` | `createToolNameMatcher`：无 `*` 精确匹配，有 `*` 按 glob | `--exclude-tools` 支持名称/pattern |
| `dist/core/agent-session.js:1229-1234` | `_getCallableTools` = active direct + 所有 codemode/deferred | codemode 可调用的工具集合语义 |
| `dist/extensions/codemode/tool.js:83-84` | `getCodemodeCallableTools(tools)` 过滤掉 codemode 自身 | codemode 的 nested tools 来自可调用集合 |

### 2.2 rteam 传入的 trust 参数

| 位置 | 证据 | 结论 |
|---|---|---|
| `src/chat.ts:186-200` | args 固定以 `-na` 开头 | 当前所有 chat 都禁用项目 trust |
| `src/rpc.ts:266-276` | RPC args 也固定 `-na` | 所有 RPC 都禁用项目 trust |
| `src/runtime.ts:858` | `getEmployeeStatus` 用 `rpcOptions(...)` 启动状态 RPC | status 同样走 `-na`，隔离 |
| `README.md:727-743` | 明确 `-na` 阻止 workspace `.pi` extensions/settings/skills | 当前设计意图 |

### 2.3 动态工具实测命令

所有实验目录：`/tmp/rteam-probe/`；项目 `.pi/extensions/probe.ts` 是真实 pi 项目扩展（不是 fake-pi）：

```text
/tmp/rteam-probe/project/.pi/settings.json      {"defaultProjectTrust":"ask"}
/tmp/rteam-probe/project/.pi/extensions/probe.ts
/tmp/rteam-probe/agent-trusted/trust.json       {"/tmp/rteam-probe/project":true}
/tmp/rteam-probe/agent-trusted/extensions/setter.ts
```

统一命令形态（`stdin` 关闭，不调用模型）：

```bash
cd /tmp/rteam-probe/project
PROBE_LOG=... timeout 20s pi --mode rpc -a \
  --agent-dir /tmp/rteam-probe/agent-trusted \
  --session /tmp/rteam-probe/session-X.jsonl \
  [--tools ... | --exclude-tools ...] < /dev/null
```

`probe.ts` 在 factory load 时 `registerTool("probe_tool")`，在 `session_start` 写 `getAllTools()` / `getActiveTools()` 快照，可选注册 `probe_session_tool`、调用 `setActiveTools()`。

---

## 3. A/B/C/D 逐项结果

### A. 全局 trust 继承 — PASS

| 场景 | 命令 | 结果 |
|---|---|---|
| `-a` | `pi --mode rpc -a --agent-dir agent-trusted ...` | log 出现；`probe_tool` 在 `getAllTools()` 且 active；项目 extension 在 `session_start` 执行 |
| 无 override + saved trust true | `pi --mode rpc --agent-dir agent-trusted ...` | log 出现；`probe_tool` active；saved trust 生效 |
| `-na` | `pi --mode rpc -na --agent-dir agent-trusted ...` | **没有 log**；项目 extension 未加载 |
| 空 agentDir（无 saved trust） | `pi --mode rpc --agent-dir agent-empty ...` | 没有 log；无 UI 的 `ask` → false |
| 全局 trust 只影响自身 agentDir | 代码 `ProjectTrustStore(agentDir)` + 上述空/有 trust 对比 | `agent-trusted/trust.json` 生效；`agent-empty` 不读 `agent-trusted` 或 `~/.pi/agent` |

**PASS**：`-a`、saved trust、`-na` 行为符合预期；trust 权威是当前 agentDir 的 `trust.json`。计划中“全局 trust=true 时传 `-a`”成立。

### B. `/trust` 桥接 — PASS（symlink 可行），并发锁有风险

`/tmp/rteam-trust-bridge.mjs`：

```text
before: isSymlink=true, global false
store = new ProjectTrustStore("/tmp/rteam-trust-bridge/overlay")
overlay/trust.json -> global/trust.json (symlink)
store.set(project, true)
after set via symlink:
  isSymlink: true
  linkTarget: still symlink
  global: {"/tmp/.../project": true}
  overlayRead: {"/tmp/.../project": true}
  lockExists: false
  globalLockExists: false
second overlay symlink -> same global; store2.set(project,false)
  both symlinks still true; global updated to false
```

**结论**：
- `writeFileSync` 穿透 symlink，`linkTarget` **没有**被 rename 替换；symlink 方案可行。
- `overlay/trust.json` 是 overlay 顶层文件，当前 `cleanupStaleTopLevel()` 会删除它；TG2 必须把 `trust.json` 纳入 preserved（或在每次 build 时重新创建 symlink）。
- `ProjectTrustStore` 的锁是 `<overlay>/trust.json.lock`，不是全局 target 的锁。两个 overlay 共享 target 时锁不互斥，并发 `/trust` 仍可能互相覆盖/写坏。若要严格串行，TG2 需要：
  1. rteam 在 chat 退出后读取 overlay trust，使用统一全局锁合并写回全局；或
  2. 所有 overlay 不各自 symlink 到同一路径，而是使用一个共享 trust store 文件 + rteam 自己加锁的桥接层。
- 若选择“退出后写回”，注意 pi 的 `/trust` 只写当前 overlay；rteam 需要在退出时识别 workspace 决策并写全局，且处理并发 chat。

### C. 动态工具 — 三种方案结果

#### C1. 静态 `--tools read,bash` — **FAIL**

```text
--tools read,bash -a
probe.ts loaded (log exists)
all:    [read, bash]
active: [read, bash]
PROBE_SET_ACTIVE=1 requested [read,bash,probe_tool,probe_session_tool]
after_set_active: all [read,bash], active [read,bash]
```

**FAIL**：`probe_tool` 不在 `getAllTools()`；`setActiveTools()` 无法激活它。静态 allowlist 是 hard filter（`agent-session.js:1204`、`:2989`），不是“仅 active 过滤”。计划中“先传 `--tools`，再让 extension 激活”不可行。

#### C2. 不传 `--tools`，只用 `--exclude-tools` — **PASS（推荐）**

```text
(no --tools)
all:    [read,bash,powershell,edit,write,grep,find,ls,probe_tool,codemode,tool_search]
active: [read,bash,edit,write,probe_tool]

(no --tools, --exclude-tools probe_tool)
all:    [read,bash,powershell,edit,write,grep,find,ls,codemode,tool_search]
active: [read,bash,edit,write]

(no --tools, --exclude-tools 'probe_*')
all 同样不含 probe_tool；active [read,bash,edit,write]

(no --tools, PROBE_REGISTER_SESSION=1, --exclude-tools 'probe_*')
session_start 注册 probe_session_tool 后 all/active 仍不含任何 probe_* 工具
```

**PASS**：
- 项目 extension 的 direct 工具自动注册并 active，无需硬编码名称。
- `--exclude-tools` 精确名和 `probe_*` glob 都生效；即使 extension 在 `session_start` 晚注册，排除仍在 registry 层过滤。
- 不传 `--tools` 时默认 active 是 `read,bash,edit,write`，符合 pi 默认；`codemode`/`tool_search` 注册但 inactive（除非 settings `defaultTools` 包含它们）。
- 与计划“trusted 模式用 deny-only”吻合。

#### C3. 不传 `--tools` + `session_start` 调 `setActiveTools()` — **PASS（备选）**

```text
(no --tools, register probe_session_tool defaultActive=false, then setActiveTools([
  ...active, "probe_tool", "probe_session_tool"
]))
before: all includes probe_tool; active [read,bash,edit,write,probe_tool]
after_register_session: all adds probe_session_tool; active unchanged
after_set_active: active [read,bash,edit,write,probe_tool,probe_session_tool]
```

跨 extension 顺序（agentDir `setter.ts` 与 project `probe.ts`）：

```text
project probe session_start_before / after_register_session / session_start_after
then setter_session_start: all 包含 probe_tool + probe_session_tool
setter_after_set: active [read,bash]  // 精确白名单成功
```

**PASS**：project extension 的 `session_start` 先执行，agentDir extension 的 `session_start` 后执行；后者能看到全部项目工具并调用 `setActiveTools()` 精确设置 active。若 TG3 需要“非 allowlist 的精确策略”，此路可行；但需处理：
- 注册发生在 `session_start` 之后（迟到工具）时的 refresh/再次 set；
- `rteam` 工具必须保留；
- codemode 的 active 状态要按员工策略决定；
- 与 project extension 也可能在 `session_start` 再次注册/修改工具的顺序冲突。

#### C4. `--tools '*'`（额外发现）— **PASS，但过宽**

```text
--tools '*'
active: [read,bash,powershell,edit,write,grep,find,ls,probe_tool,codemode,tool_search]
```

- 通配 allowlist 能包含未来工具，但会激活所有 builtins、grep/find/ls、codemode、tool_search，且不再尊重默认 `defaultTools`。不建议作为 trusted 默认；若需要“全开”可作为显式开关。

#### C5. codemode 可见性 — **部分 PASS（源码级），运行时未实际执行**

- `--tools +codemode`（modifier 不是 allowlist）结果：`probe_tool` 仍 active，`codemode` active：
  ```text
  active: [read,bash,edit,write,codemode,probe_tool]
  codemode: model-only, source builtin:codemode
  ```
- `agent-session.js:1229-1234`：codemode 可调用集合 = active direct + 所有 codemode/deferred；`probe_tool` 是 active direct，因此**源码语义上** codemode 可以通过 `tools.probe_tool(...)`/`ALL_TOOLS` 看到它。
- 未实际运行 codemode 脚本（需要模型调用），因此 `ALL_TOOLS` 的运行时输出标记为 **INCONCLUSIVE**；但 `getAllTools` 已证明 `probe_tool` 在 registry，且 direct-active。

#### C6. `--exclude-tools` 对 `employee.tools.deny` 的承载

- pi：`createToolNameMatcher` 支持 exact + `*` glob（`dist/core/mcp-servers.js:22-25`）；实测 `probe_*` 生效。
- rteam 当前 `employee.tools.deny`：`src/tools.ts:84-96` 的 `applyEntries` 只做精确 `indexOf`；虽然 `validateEntry` 允许 plain `*` 字符串，但当前语义不是 glob。
- 若 TG3 把 `deny` 原样传给 `--exclude-tools`，**deny 的语义会从精确名扩展为 glob**；这是行为变化，需要文档化（可能正是想要的“deny pattern”）。若要保持旧语义，需要先在 rteam 侧区分“exact deny”和“pattern deny”或做转义。

### D. status 隔离 — PASS

- `src/runtime.ts:858`：`getEmployeeStatus` 通过 `RpcProcess(rpcOptions(...))` 启动，`src/rpc.ts:272` 固定带 `-na`。
- 真实 pi 实测：`-na` + 项目 extension → **probe log 不出现**；`-a` 同项目 → log 出现并在 `session_start` 执行。
- **PASS**：status 保持 `-na` 能避免只读检查执行项目 extension；不要给 status 加 `-a`。

---

## 4. 三种动态工具方案对比

| 方案 | 机制 | 项目工具自动可用 | 精确控制 | 兼容/风险 | 结论 |
|---|---|---|---|---|---|
| 静态 `--tools read,bash` | allowlist 硬过滤 registry | ❌（工具不在 getAll） | 强，但只能已知工具 | 无法支持未来插件；`setActiveTools` 也无效 | **FAIL，不能用于 trusted** |
| 不传 `--tools` + `--exclude-tools` | 默认选择 + deny 注册层过滤 | ✅ direct 扩展工具自动 active | 只能 deny，不能白名单 | 最简单；依赖 defaults；deny pattern 语义变化 | **推荐主方案** |
| 不传 `--tools` + `session_start setActiveTools` | 先注册全部，再精确设 active | ✅（需正确计算集合） | 强，可算最终白名单 | 需要处理迟到注册、rteam/codemode 顺序、重载；复杂度高 | **备选/增强** |
| `--tools '*'` | 通配 allowlist | ✅ | 过宽 | 激活所有 builtins/codemode/tool_search，忽略 defaults | 仅显式“全开”选项 |

---

## 5. 对 TG2–TG4 的影响

### TG2（trust 继承/`/trust` 桥接）

- **成立**：全局 trust 为真时传 `-a`；未 trust 时 chat 不传 `-na` 让 `/trust` 生效；RPC 默认 `-na`；status 始终 `-na`。
- **需修正/明确**：
  - `trust.json` symlink **可行**，但必须加入 overlay preserved（否则 cleanup 删除）；并且注意 pi 的 lock 路径按 overlay 而非全局 target，若要严格并发安全，TG2 应增加全局写回锁。
  - 全局 `defaultProjectTrust` 不在 `PRESENTATION_SETTING_KEYS` 中，overlay 不会继承；如果未 trust 且无 UI，`ask` → false，符合 RPC 默认；chat 有 UI 才能弹。
  - 旧员工 `planner` 的 trust.json 可作为兼容输入，但权威应是 global；不要依赖 overlay 里的旧文件。

### TG3（动态工具）

- **成立**：trusted 模式不传静态 `--tools`；项目扩展工具自动 active。
- **推荐实现**：trusted 模式传 `--exclude-tools <deny>`；deny 支持 exact + `*`（若计划接受扩展语义）。如果必须保留 `employee.tools.allow` 硬白名单，则 `--exclude-tools` 不足，需要 `setActiveTools()` 方案。
- **需要修正的假设**：
  - “静态 `--tools` + `setActiveTools()` 可激活 allowlist 外工具”不成立；不要采用。
  - “`--tools '*'` 只加扩展工具”不成立；它会打开所有 builtins/codemode/tool_search。
  - 不传 `--tools` 时默认 tools 来自 settings（overlay 中已合并 employee `defaultTools`）；老员工若没有 codemode，需要确认这是否符合“trusted 模式默认”。
  - `rteam` 工具由员工 extension 注册；无 `--tools` 时会 active；若 deny 命中 `rteam`，需要在 rteam 侧强制保留（当前 `computeToolAllowlist` 有 `rteam-tool-forced` 语义，但 `--exclude-tools rteam` 会真正移除，必须保护）。
  - 项目 extension 可以注册与 `rteam` 同名的工具；pi 的重复工具处理/替换行为需要在 TG3 防护，不能仅依赖 deny。

### TG4（fd/rg 缓存）

TG1 未重新验证缓存，但 B 的结论与 `bin` 同属 overlay 顶层清理：`trust.json` 和 `bin` 都应纳入 preserved；注意 `bin` 若来自员工 symlink，target 消失时要清理 dangling link。

### TG1 结论是否阻塞 TG2？

**不阻塞。** Trust 桥接 symlink 可行；动态工具推荐方案（无 `--tools` + `--exclude-tools`）已验证。可以进入 TG2/TG3，但需接受 TG2 的并发锁硬化、TG3 的 deny 语义/rteam 工具保护两个明确事项。

---

## 6. 风险与未验证项

### 风险

1. **项目 extension = 任意代码执行**：`-a`/trust 后项目 extension 在员工 pi 进程内运行，可读凭证/文件/会话、执行命令；必须显式警告。
2. **trust symlink 并发**：不同 overlay 的 `trust.json.lock` 不同，多个 `/trust` 并发写同一全局 target 可能覆盖/损坏；需要 rteam 级锁或写回方案。
3. **trust.json 被 overlay 清理**：必须 preserved；否则 `/trust` 仍“重启失效”。
4. **deny 语义变化**：把 `employee.tools.deny` 原样交给 `--exclude-tools` 会把 exact deny 变成 glob；需要文档/兼容策略。
5. **`rteam` 工具保护**：`--exclude-tools rteam` 会移除 rteam 工具；必须强制保留或拒绝 deny。
6. **项目扩展命名冲突**：项目 extension 可能与 `rteam`/codemode 注册同名工具，导致替换/冲突；TG3 需测试并防护。
7. **`setActiveTools` 迟到注册**：项目扩展若在 `session_start` 之后动态注册工具，需要在注册时机再次 set 或使用 `refreshTools`；否则可能漏掉。
8. **`--tools '*'` 过宽**：会激活所有 builtins/codemode/tool_search，不建议默认。
9. **无 UI 的 trust**：RPC/print 下 `ask` 为 false；chat 未 trust 时必须不传 `-na` 才能让 TUI 弹 selector；TG2 要区分 chat 与 RPC。
10. **cwd/符号链接**：trust key 是 canonical path；工作区移动或 symlink 可能改变匹配。

### 未验证项

- 未启动真实 TUI 输入 `/trust`；B 的 symlink 用 `ProjectTrustStore` 直接验证，未观察 TUI 写入。
- 未做真实模型调用；`probe_tool` 的模型可见性只通过 `getAllTools`/`getActiveTools` 验证，未真正让模型调用。
- codemode 的 `ALL_TOOLS`/nested call 未实际执行，只做源码 + active 状态推断，标记 INCONCLUSIVE。
- 未测试项目 **npm package** 扩展；本次项目扩展是 `.pi/extensions/probe.ts`，但 trust gate 相同（packages 也由 `.pi/settings.json` 触发）。
- 未测试 Windows junction/权限、macOS。
- 未测试 `employee.tools.deny` 现有 glob 输入在旧代码中的实际行为（只读代码确认 `applyEntries` 精确）。
- 未测试多员工并发 `/trust` 的真实竞态；只从锁路径源码推断。
- 未测试 rteam 实际 agentDir extension 与项目 extension 的完整加载顺序（本次用 agentDir 的 `setter.ts` 模拟 rteam 工具 extension；结果倾向于 agentDir handler 后执行，但不等于真实 `rteam-agent.ts` 的所有 handler）。

---

## 7. 合规声明

- **没有调用任何 rteam 工具**，没有反向委派。
- **没有 commit**。
- **没有修改 `src/`、`test/`、员工 profile、`.rteam/` 或现有计划文件**；仓库内仅新增本报告 `plan/rteam-project-trust-tools-cache-probe-report.md`。
- 实验全部在 `/tmp/rteam-probe/`、`/tmp/rteam-trust-bridge/`（`/tmp/rteam-trust-bridge.mjs`）；对 repo `.pi`、`.rteam` 只做只读检查。
- 未启动裸 TUI；pi RPC 命令均有 `timeout 20s` 并关闭 stdin，无模型调用。
