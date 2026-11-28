# 调查报告：`rteam chat` 为什么在有项目 extensions 时始终 untrusted，`/trust` 重启也无效

> 调查对象：`rteam` 当前源码 + 已安装 pi 1.7.0 (`~/.pi/agent/install/releases/1.7.0/...`)。
> 方式：pi docs/dist 代码 + 现场只读检查 + `/tmp` 受控代码级复现。未启动 TUI，未做真实网络/模型调用。
> 时间盒内完成；未进入实现、未提交。

---

## 1. 结论先行

**根因不是 extensions 写错，也不是 `/trust` 没写入，而是 `rteam chat` 在启动 pi 时硬编码了 `-na`（`--no-approve`）。** pi 的 trust 解析顺序中，命令行 `trustOverride` 最优先；`-na` 直接把它设为 `false`，所以：

- 项目 `.pi/settings.json`、`.pi/extensions`、`.pi/skills` 等**永远不会被加载**；
- 不会弹出内置 trust 提示（TUI 里只显示 “This project is not trusted … Use /trust … then restart pi” 的警告）；
- `/trust` 保存的决定会被忽略，重启后仍然 `-na` → 仍然 untrusted。

**第二层原因（即使去掉 `-na` 也会中招）：** `/trust` 把决定写到**当前 agentDir 的 `trust.json`**；`rteam chat` 的 agentDir 是 `.rteam/runtime/chat/<employee>/v1-<hash>` overlay。overlay 每次 chat 重建时，`cleanupStaleTopLevel()` 会删除不属于“生成文件/员工顶层资源”的 `trust.json`（普通员工 profile 没有这个文件）。所以信任决定活不过下一次重建。

一句话：**`rteam chat` 主动用 `-na` 关闭项目 trust，且 `/trust` 写到会被重建删除的 overlay trust store；两者叠加导致“永远 untrusted”。**

---

## 2. 证据表

### 2.1 pi 1.7 的 trust 触发与存储

| 位置 | 证据 | 结论 |
|---|---|---|
| `.../pi-coding-agent/dist/core/trust-manager.js:8-17` | `TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES = ["settings.json","mcp.json","extensions","skills","prompts","themes","SYSTEM.md","APPEND_SYSTEM.md"]` | 项目 `.pi` 下这些资源任一存在即需要 trust |
| `.../dist/core/trust-manager.js:157-175` | `hasTrustRequiringProjectResources(cwd)` 检查 `cwd/.pi/<entry>`，并向上查找 `.agents/skills`（排除用户级 `~/.agents/skills`） | 触发条件；裸 `.pi/` 不触发 |
| `.../dist/core/trust-manager.js:177-207` | `class ProjectTrustStore { constructor(agentDir) { this.trustPath = join(resolvePath(agentDir), "trust.json") } }`；`setMany()` 写该文件 | **trust store 在 `<agentDir>/trust.json`，不是固定全局路径**；`--agent-dir` 会搬走它 |
| `.../dist/core/trust-manager.js:20-55` | 读取时从 cwd 向上查最近一条 `true`/`false`；键是 canonical 路径 | 保存的是目录（含父目录）决策 |
| `.../dist/core/project-trust.js:18-25` | `resolveProjectTrusted()` 第一行：`if (options.trustOverride !== undefined) return options.trustOverride;` | **命令行 `-a`/`-na` 压倒保存的 trust 决定** |
| `.../dist/project-trust.js:38-58` | 只有没有 override 时才看 saved decision；再按 `defaultProjectTrust`（默认 `ask`）决定；无 UI 时 `ask` → `false` | 保存的决定不是最高优先级 |
| `.../dist/cli/args.js:266-271` | `--approve`/`-a` → `projectTrustOverride = true`；`--no-approve`/`-na` → `false` | `-na` 的真实语义 |
| `.../dist/main.js:642` | `const trustStore = new ProjectTrustStore(agentDir);` | trust store 使用当前 agentDir |
| `.../dist/main.js:668-672` | `shouldResolveProjectTrust = parsed.projectTrustOverride === undefined && ...`；`projectTrusted = ... ?? parsed.projectTrustOverride ?? trustStore.get(cwd) ?? ...` | 传了 `-na` 就跳过解析，直接 false |
| `.../dist/modes/interactive/interactive-mode.js:4613-4640` | `/trust` → `new ProjectTrustStore(this.runtimeHost.services.agentDir)` → `trustStore.setMany(...)`，并显示 “Restart pi for this to take effect” | `/trust` 写当前 agentDir 的 `trust.json` |
| `.../dist/modes/interactive/interactive-mode.js:3625` | 未信任时显示 “This project is not trusted… Use /trust to save a trust decision, then restart pi.” | 用户看到的提示；但 `-na` 下重启仍无效 |
| `.../dist/modes/interactive/interactive-mode.js:2794` | `/trust` 打开 `showTrustSelector()` | 交互命令存在 |
| `docs/security.md:37-45` | 受保护资源列表；裸 `.pi` 不需要 trust | 与代码一致 |
| `docs/security.md:59-75` | 顺序：CLI override → extension `project_trust` → saved decision → `defaultProjectTrust`；保存位置 `~/.pi/agent/trust.json` | **文档里的 `~/.pi/agent/trust.json` 是默认 agentDir 的情况；`--agent-dir` 会改变它** |
| `docs/cli.md:244,304` | `-na/--no-approve` 忽略 trust-gated project-local config/resources；“trusts/ignores project-local files for one command” | 命令行语义 |

### 2.2 rteam chat 实际传参

| 位置 | 证据 | 结论 |
|---|---|---|
| `src/chat.ts:186-200` | `runTui()` 的 args 以 `...prefixArgs, "-na", "--agent-dir", agentDir, ...` 开头 | **每次 `rteam chat` 都强制 `--no-approve`** |
| `src/rpc.ts:266-276` | RPC 启动同样带 `-na` | delegate/consult/compact/status 也忽略项目 `.pi`；这是全局设计 |
| `README.md:727-743` | 示例参数含 `-na`；明确写 “`-na` / `--no-approve` prevents workspace `.pi` extensions, settings, and skills from being trusted or loaded.” | 这是 rteam 的既定隔离策略，不是意外 |
| `README.md:262` | “rteam-managed commands add `-na` …” | 文档确认 |
| `src/chat.ts:278-312` | 每次 `chatEmployee()` 在锁内构建一次 presentation，再循环启动 TUI | 每次新的 chat 进程都会重建 overlay |
| `src/chat-presentation.ts:205-211` | `GENERATED_ENTRIES = { settings.json, keybindings.json, themes, meta.json }` | `trust.json` 不在生成条目 |
| `src/chat-presentation.ts:222-245` | `listEmployeeTopLevel()` 动态列出员工顶层资源；员工有 `trust.json` 才会被纳入 expected | 普通员工没有 `trust.json` |
| `src/chat-presentation.ts:714-752` | 员工顶层资源 symlink 到 overlay，`expected.add(entry.name)` | 只有员工有 `trust.json` 时才 link |
| `src/chat-presentation.ts:801, 993-999` | `cleanupStaleTopLevel(overlayDir, expected)` 删除不在 expected 且不以 `.` 开头的顶层项 | **overlay 里的 `trust.json` 会被删除** |
| `src/chat-presentation.ts:56-82` | `PRESENTATION_SETTING_KEYS` 明确排除 `defaultProjectTrust`（注释第 53 行） | 全局 `defaultProjectTrust` 不会进入 overlay settings |
| `README.md:786-788` | “Not inherited … `defaultProjectTrust` …” | 与代码一致 |

### 2.3 现场只读证据

当前仓库：

```text
$ ls -la .pi
drwxrwxrwx ... .
drwxrwxrwx ... npm
-rwxrwxrwx ... settings.json

$ cat .pi/settings.json
{
  "packages": [
    "npm:pi-web-access"
  ]
}
```

即使没有 `.pi/extensions`，仅 `.pi/settings.json` 也满足 `hasTrustRequiringProjectResources()`，所以 `rteam chat` 会显示 untrusted 警告。用户所说的项目 extensions 也属于同一触发集合。

全局 trust：

```text
$ cat ~/.pi/agent/trust.json
{
  "/mnt/d/Project/ByTime/D-2026Q1/5-NTE/4-drift": true,
  "/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam": true,
  ...
}
```

全局 trust 已经包含当前仓库 `true`，但 `rteam chat` 的 agentDir 是 overlay，且 `-na` 覆盖一切，所以这个全局记录不会被使用。

overlay/员工 trust：

```text
$ find .rteam/runtime/chat -maxdepth 3 -name trust.json -printf '%y %p -> %l\n'
l .rteam/runtime/chat/planner/v1-15cf9430/trust.json -> .../.rteam/employees/planner/trust.json

$ cat .rteam/employees/planner/trust.json
{
  "/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam": true
}
```

- `planner` 员工 profile 恰好有 `trust.json`，overlay 通过 symlink 复用它；`/trust` 可能写到了员工 profile，所以文件能活下来。
- 其他员工（`investigator`、`net-researcher`）没有 `trust.json`，overlay 里也没有；如果 `/trust` 在它们的 chat 中写入，会写到 `<overlay>/trust.json`，下一次重建被删。
- **但无论文件在不在，`-na` 都让这次及以后 chat 的 `projectTrusted` 为 false**。

### 2.4 代码级复现（`/tmp`，未改仓库）

**A. 验证 `-na` 覆盖 saved trust：**

```text
$ cat /tmp/rteam-trust-probe/project/.pi/settings.json
{"packages":["npm:pi-web-access"]}

$ node --input-type=module -e '... ProjectTrustStore / resolveProjectTrusted ...'
trust requiring: true
initial saved: true
trust file: /tmp/rteam-trust-probe/agent/trust.json {
  "/tmp/rteam-trust-probe/project": true
}
resolve no override: true
resolve -na override false: false
resolve -a override true: true
```

说明：保存了 `true`，但 `trustOverride:false` 时 `resolveProjectTrusted()` 直接返回 `false`；`-a` 时返回 `true`。这正是 `rteam chat` 的情况。

**B. 验证 overlay 重建删除 `trust.json`：**

```text
$ node /tmp/rteam-trust-overlay-repro.mjs
first overlay: /tmp/.../.rteam/runtime/chat/alice/v1-47d37c43
after simulated /trust, trust.json exists: true {
  "/tmp/...": true
}
second overlay same path: true
after next chat rebuild, trust.json exists: false
employee trust.json exists: false
```

- overlay 路径稳定，但 `/trust` 写入的 `trust.json` 在第二次 `buildPresentationOverlay()` 后消失。
- 这与上一个 fd/rg 调查的 `bin/` 清理是同一类 bug：`cleanupStaleTopLevel()` 只保留 generated entries 和员工顶层资源。

---

## 3. trust 机制、`/trust` 与 overlay 生命周期

### 3.1 何时需要 trust

从 cwd 起，若 `.pi/` 下存在以下任一项，就需要项目 trust：

- `.pi/settings.json`
- `.pi/mcp.json`
- `.pi/extensions`、`.pi/skills`、`.pi/prompts`、`.pi/themes`
- `.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md`
- 当前目录或祖先的 `.agents/skills`（用户级 `~/.agents/skills` 除外）

**裸 `.pi/` 目录本身不需要 trust**；`AGENTS.md`/`CLAUDE.md` 等 context files 仍然加载，不受 trust 限制。

### 3.2 trust 决策顺序

1. 命令行 `-a` / `-na`（`projectTrustOverride`）——最高优先级；
2. 用户/CLI extension 的 `project_trust` handler；
3. 已保存的 trust store（当前 agentDir 的 `trust.json`，从 cwd 向上找最近决策）；
4. `defaultProjectTrust`（默认 `ask`；`always` 信任，`never` 不信任）；
5. 有 UI 时弹内置 trust 选择；无 UI（print/JSON/RPC）时 `ask` 视为 `false`。

`defaultProjectTrust` 只能写在 agent-directory settings 中；rteam 的 overlay 不继承全局 `defaultProjectTrust`（`PRESENTATION_SETTING_KEYS` 排除），员工 settings 若显式设置则会被合并进 overlay，但 `-na` 仍然优先。

### 3.3 `/trust` 行为

- `/trust` 是 pi 内置 slash command（`BUILTIN_SLASH_COMMANDS` 中有 `trust`）。
- 执行 `showTrustSelector()`；选择后 `new ProjectTrustStore(agentDir).setMany(selection.updates)`。
- 写入 `<agentDir>/trust.json`，key 是 canonical cwd；还提供 “Trust parent folder” 选项。
- 在 `rteam chat` 中，`agentDir` 是 overlay，所以：
  - 普通员工：写 `<overlay>/trust.json`（真实文件；下次重建被删）；
  - 员工 profile 已有 `trust.json`：overlay 是 symlink，写入会落到员工 profile（能活下来）；
- 无论写到哪里，**`rteam chat` 每次启动的 `-na` 都会让本次进程不信任项目**；`/trust` 的提示 “Restart pi for this to take effect” 在 rteam 下不成立。

### 3.4 overlay 生命周期

- 路径：`.rteam/runtime/chat/<employee>/v1-<sha256(realpath(source))[:8]>`，稳定；同一次 chat 的 generation restart 复用。
- 构建：每次 `chatEmployee()` 进程启动构建一次；退出不删除；`fire --purge` 才删整个 overlay root。
- 生成条目：`settings.json`、`keybindings.json`、`themes/`、`meta.json`。
- 链接条目：员工的顶层资源（`AGENTS.md`、`extensions/`、`sessions`、`trust.json`（若有）、`bin/`（若有）等）。
- 清理：其余顶层条目全部删除。
- 项目 `.pi/extensions` 不在 overlay 的链接范围内；它只能通过项目 trust 后由 pi 从 cwd 加载，而 `-na` 禁止。
- 员工自己的 `extensions/` 通过 overlay symlink 加载，**不受 `-na` 影响**（它是 agentDir 资源，不是项目本地资源）。

---

## 4. 复现步骤与结果

### 4.1 已完成

1. **trust 解析复现**（§2.4A）：在 `/tmp` 创建含 `.pi/settings.json` 的项目；用 pi 的 `ProjectTrustStore` 保存 `true`；调用 `resolveProjectTrusted()`：
   - 无 override → `true`；
   - `trustOverride:false`（等价 `-na`）→ `false`；
   - `trustOverride:true`（等价 `-a`）→ `true`。
2. **overlay 删除 trust.json 复现**（§2.4B）：`/tmp` 临时公司 + 员工 + operator display settings；构建 overlay；写入 `<overlay>/trust.json`；再次构建；文件消失，而 overlay 路径不变。
3. **现场检查**：当前仓库 `.pi/settings.json` 存在；全局 `~/.pi/agent/trust.json` 对当前仓库是 `true`；`planner` 员工/overlay 的 trust 记录存在；其他员工没有；`rteam chat` args 中确实有 `-na`。

### 4.2 失败/未做

- 未启动真实 TUI，因此没有实际输入 `/trust` 的交互截图；结论来自 pi `interactive-mode.js` 的 `/trust` 代码路径 + `ProjectTrustStore` 代码。
- 未做真实 `pi --print` 模型调用（需要 provider/auth，且不是必要证据）；当前证据已足以证明 trust override。
- 未在 live `.rteam/` 上执行 overlay 重建（会修改用户数据）；只在 `/tmp` 复制结构。
- 未在 Windows/macOS 验证 symlink/junction 下 trust store 的写入行为。
- 用户所说的 “当前目录底下有 Extensions” 具体目录未确认；本次仓库现场是 `.pi/settings.json` 触发（同样属于 trust 集合），若用户目录还有 `.pi/extensions`，触发条件相同。

---

## 5. 方案候选（只分析，不实现）

### 方案 A（推荐的最小产品改动）：显式 opt-in `rteam chat --trust-project`，把 `-na` 换成 `-a`

**改动点**：
- `src/chat.ts` 的 `runTui()`：根据 `options.trustProject` 选择 `-a` 或 `-na`；
- CLI `rteam chat` 增加 `--trust-project`（或 `--approve-project`）；默认仍 `-na`；
- 文档写清楚：该 flag 会让项目 `.pi` settings/extensions/skills/MCP/packages 生效；
- 可选：启动前打印 warning，要求二次确认。

**兼容性**：pi 1.7 已支持 `-a`/`-na`；不改 pi 源码；不影响 delegate/consult 的默认隔离。
**安全/并发**：`-a` 等价于“本次运行信任项目本地代码”，项目 extension 可以执行任意代码、读凭证、改文件；不能默认开启。每个 chat 仍是单进程/员工锁，无新增并发问题。
**验证**：`rteam chat --trust-project` 时 args 为 `-a`，TUI 不再显示 untrusted warning，项目 extension 日志出现；不加 flag 时行为不变。

### 方案 B：移除 `rteam chat` 的 `-na`，恢复 pi 正常 trust 流程，并让 trust store 稳定

**改动点**：
1. `runTui()` 不再传 `-na`（RPC 是否保留另议）；
2. overlay 的 `trust.json` 要能跨重建保留：
   - 把 `trust.json` 纳入 preserved/generated 清理规则；或
   - 构建 overlay 时把 `<globalAgentDir>/trust.json` 合并/链接到 `<overlay>/trust.json`；
3. 同时处理 `defaultProjectTrust`（overlay 不继承全局值；需要在 employee/overlay settings 中显式设置，或把全局值纳入 overlay behavior settings）；
4. README 更新隔离语义。

**兼容性**：不改 pi；pi 1.7 原生支持 `/trust` 与 `defaultProjectTrust`。但这是**行为/安全策略变更**：默认 `-na` 被移除后，项目 `.pi` 资源在用户 trust 后会加载。
**安全/并发**：项目 extension 任意代码执行；与 rteam “员工只用自己 profile”的隔离目标冲突；多个 chat 共享全局 trust store 时写入需 pi 的 lock（pi 已有 proper-lockfile），但 symlink/全局写入的并发和权限需测试。
**验证**：TUI 中 `/trust` → 退出 → 再 `rteam chat`；`<overlay>/trust.json` 保留；项目 extension 加载；`defaultProjectTrust:"always"` 在员工 settings 中生效。

### 方案 C（无代码、立刻可用）：把项目 extension 放进员工 profile 的 `extensions/`

**改动点**：不修改 rteam；把项目 `.pi/extensions/<x>` 复制或 symlink 到 `.rteam/employees/<employee>/extensions/`。员工自己的 extensions 是 agentDir 资源，`-na` 不会阻止；overlay 会把它链接进去。
**兼容性**：当前 rteam 已支持；无需 pi 改动；需要 per-employee 操作（可用脚本/符号链接）。
**安全**：extension 仍执行任意代码，但这是员工 profile 的显式配置，不是“项目自动加载”；范围是单个员工。
**验证**：`rteam chat` 启动后确认 extension 注册的工具/命令存在；不修改 `.pi`。

### 方案 D：仅文档/操作说明

**改动点**：在 README / 启动 warning / `doctor` 中说明：“`rteam chat` 总是传 `-na`；项目 `.pi` trust 被禁用；`/trust` 不会生效；请把 extension 放进员工 profile，或直接用 pi 打开项目。”
**优点**：零行为变更、无安全回归；解释用户困惑。
**缺点**：不满足“我要在 chat 里用项目 extensions”的诉求，只是避免误操作。
**验证**：文档审阅；`rteam chat` 启动 warning 中包含 `-na` 原因。

### 方案 E：只做 trust store 持久化（保留 `-na`）

**改动点**：把 overlay `trust.json` 固定/链接到全局或员工 profile，避免重建删除。
**问题**：**单独无效**。`-na` 仍然在 `resolveProjectTrusted()` 第一行返回 false；`/trust` 保存了也不会生效。只能作为方案 B 的配套，不能单独解决。
**验证**：保留 `-na` 时即使 trust.json 存在，`resolveProjectTrusted({ trustOverride:false })` 仍为 false（§2.4A）。

### 方案 F：直接运行 pi 或 `--no-user-settings`

- `rteam chat --no-user-settings` 仍走 `runTui()`，仍带 `-na`，**不能解决**；
- 直接 `pi --agent-dir .rteam/employees/<name> --session ...` 不带 `-na`，会使用员工 agentDir 的 trust store（如果员工有 `trust.json` 或弹 prompt），但不是 `rteam chat` 的产品行为，也绕过了 rteam 的会话/锁管理。仅作为诊断/临时绕行。

---

## 6. 推荐

**如果 rteam 的隔离策略是产品意图（README 当前明确如此）：**

1. **推荐方案 C 作为立即 workaround**：需要项目 extension 的用户，把 extension 放进/链接到 `.rteam/employees/<name>/extensions/`；`rteam chat` 会加载，且不破坏 `-na` 隔离。
2. **推荐方案 A 作为最小产品增强**：增加 `rteam chat --trust-project`（显式 opt-in，单次 `-a`），默认保持 `-na`；让用户自己承担项目 extension 执行代码的风险。
3. 同时做方案 D 的文档/启动提示，明确 `/trust` 在 rteam chat 下为什么不生效，避免用户反复 `/trust`。

**如果产品决定要让 `/trust` 真正生效：**

采用 **方案 B**：移除 chat 的 `-na`（RPC 可继续隔离），并让 overlay trust store 稳定（链接/合并全局 `trust.json` 或保留 overlay `trust.json`），再处理 `defaultProjectTrust` 的继承/员工设置。此方案安全影响最大，需要明确 README 安全说明和验收。

**根因在 rteam 而非 pi。** 如果类似问题出现在 pi 本身，pi 1.7 的 `-na` 是文档化行为；应使用 `-a` 或 saved trust，而不是修改 pi 源码。rteam 侧不需要改 pi，只需决定是否传 `-na`、以及 trust store 放在哪里。

---

## 7. 风险与未验证项

### 风险

1. **信任项目 extensions = 任意代码执行**：extension 在 pi 进程内运行，可读凭证、文件、会话，执行系统命令；`--trust-project`/`-a` 不能当作 sandbox。
2. **默认行为变更风险**：方案 B 移除 `-na` 后，用户一旦 trust 项目，项目 `.pi/settings.json` 可改变工具/包/技能等资源；与 rteam 的“员工只用自己 profile”隔离目标冲突。
3. **trust store 共享**：把 overlay `trust.json` 链接到全局会让不同 operator/员工共享信任决定；路径 key 是 canonical 目录，工作区移动/符号链接可能造成“信任了错误路径”或“移动后失效”。
4. **并发写入**：pi 的 trust store 使用 `proper-lockfile` 锁；如果 rteam 通过 symlink 让多个 agentDir 指向同一个 trust.json，多进程写入的锁路径/realpath 行为需要实测。
5. **overlay 清理**：保留 `trust.json` 需要像 `bin/` 一样把它加入 preserved 集合；否则每次重建删除。若员工 `trust.json` 被删除，overlay symlink 可能 dangling，需要修复。
6. **`defaultProjectTrust` 不继承**：全局设置为 `always` 不会进入 overlay；需要员工 settings 或改合并逻辑，否则移除 `-na` 后仍可能是 `ask`/headless false。
7. **`/trust` 提示误导**：pi 的提示假设没有 CLI override；rteam 下 `-na` 使其永远不生效，用户会误以为命令坏了。

### 未验证项

- 未启动真实 TUI 输入 `/trust`；未观察真实 warning 文案和重启行为（只读代码路径 + 现场文件）。
- 未做真实 `pi --print`/RPC 模型调用；未验证 `--approve` 在 headless 下项目 extension 的具体加载顺序。
- 未在 live `.rteam/` 上重建 overlay（避免修改用户数据）；`/tmp` 复现使用 fake 员工/设置。
- 未验证 Windows junction/symlink、macOS 路径、不同 pi 1.7 小版本。
- 未验证用户具体项目路径和 extensions 内容；现场仓库是 `.pi/settings.json` 触发（同样受 trust 保护），不是 `.pi/extensions`。
- 未验证 extension 的 `project_trust` handler 是否会覆盖 rteam 的 `-na`（代码显示 `trustOverride` 优先，理论上不会；未跑真实 extension）。
- 未验证 `fire --purge` 删除 overlay 后旧 `trust.json`/resume 行为。

---

## 8. 合规声明

- **没有调用任何 rteam 工具**，没有反向委派。
- **没有 commit**。
- **没有修改 `src/`、`test/`、员工 profile、`.rteam/` 或现有计划文件**；仓库内仅新增本报告 `plan/rteam-chat-trust-investigation.md`。
- 实验脚本与临时项目全部在 `/tmp/`（`/tmp/rteam-trust-probe`、`/tmp/rteam-trust-overlay-repro.mjs`、`/tmp/rteam-trust-overlay-*`）；对 live `.rteam/runtime/chat/**`、`.pi/**`、`~/.pi/agent/trust.json` 只做 `ls/cat/find/stat` 只读检查。
