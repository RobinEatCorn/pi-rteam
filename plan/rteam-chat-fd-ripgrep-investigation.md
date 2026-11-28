# 调查报告：`rteam chat` 为什么每次都重新下载 fd / ripgrep

> 调查对象：仓库 `src/chat*.ts` + 已安装 pi 1.7.0 (`~/.pi/agent/install/releases/1.7.0/...`)。
> 方式：静态代码/文档 + 只读现场检查 + `/tmp` 受控复现。未启动 TUI，未做真实网络下载实验。
> 时间盒内完成；未进入实现、未提交。

---

## 1. 结论先行

**根因一句话：pi 把托管的 `fd` / `rg` 下载到 `<agentDir>/bin/`，而 `rteam chat` 每次启动都会先重建 presentation overlay，`buildPresentationOverlay()` 末尾的 `cleanupStaleTopLevel()` 会把 overlay 根目录中“不属于员工顶层资源、也不是生成文件”的 `bin/` 整个删掉；TUI 启动时又会 `ensureTool("fd")` / `ensureTool("rg")`，于是每次都重新下载。**

不是 pi 全局缓存失效，也不是机器上完全没有 fd/rg：本机 `~/.pi/agent/bin/{fd,rg}` 明明存在，但 overlay 的 `agentDir` 不是 `~/.pi/agent`，pi 只查 `<overlay>/bin` 和系统 `PATH`，不会回退到全局 `~/.pi/agent/bin`。

---

## 2. 证据表

### 2.1 pi 1.7 的下载机制

| 位置 | 证据 | 结论 |
|---|---|---|
| `.../pi-coding-agent/dist/config.js:517-522` | `getAgentDir()` 优先 `PI_CODING_AGENT_DIR`，否则 `~/.pi/agent`；`--agent-dir` 启动时设置该变量 | agentDir 可被 `--agent-dir` 整体搬走 |
| `.../dist/config.js:551-554` | `getBinDir() { return join(getAgentDir(), "bin") }` | 托管二进制固定放在 **`<agentDir>/bin`** |
| `.../dist/utils/tools-manager.js:67-78` | 先查 `getBinDir()/fd`（或 `rg`），再查系统 `PATH`（`fd`/`fdfind`、`rg`）；都没有才下载 | 没有版本/manifest 校验，只看“文件是否存在”或 PATH 命令 |
| `.../dist/utils/tools-manager.js:229-232` | `downloadTool()` 的 `toolsDir = getBinDir()`；下载归档、解压临时目录都在这下面 | 下载目标就是 `<agentDir>/bin/{fd,rg}` |
| `.../dist/utils/tools-manager.js:310-322` | `ensureTool()` 在找不到时输出 `${config.name} not found. Downloading...`，然后 `downloadTool()` | 用户看到的“未下载/下载中”提示来自这里 |
| `.../dist/modes/interactive/interactive-mode.js:876-883` | TUI 挂载后立即并行 `ensureTool("fd")` + `ensureTool("rg")`，注释明确说 “downloads if missing, adds to PATH via getBinDir” | **Chat/TUI 启动阶段就会主动触发两个工具下载**，不必等 grep/find |
| `.../dist/core/tools/grep.js:61` | `const rgPath = await ensureTool("rg")` | RPC/print 模式是首次调用 grep 时才下载 |
| `.../dist/core/tools/find.js:124` | `const fdPath = await ensureTool("fd")` | find 用 fd；TUI 的 `@` 补全也用 fd |
| `.../dist/modes/interactive/interactive-mode.js:624` | autocomplete 使用 `this.fdPath` | fd 同时服务补全，所以 TUI 启动要预取 |
| `.../CHANGELOG.md:4116` | “rg not available in bash tool by downloading it at startup alongside fd” | 启动时同时下载 fd/rg 是 pi 的设计 |
| `.../CHANGELOG.md:5190` | “Managed binaries (fd, rg) now stored in `~/.pi/agent/bin/` instead of `tools/`” | 默认全局目录是 `~/.pi/agent/bin`，但只对默认 agentDir 成立 |

**fd / rg 对应工具：** fd → `find` 工具 + TUI `@` 文件补全；rg → `grep` 工具（以及 pi 注入到 bash/PATH 的使用）。两者都不是 rteam 下载的，rteam 只是决定 pi 的 `agentDir`。

### 2.2 rteam overlay 生命周期

| 位置 | 证据 | 结论 |
|---|---|---|
| `src/chat-presentation.ts:429-445` | `presentationRootFor()` = `<companyDir>/runtime/chat/<employee>`；`overlayPathFor()` = `<...>/v1-<sha256(realpath(source))[:8]>` | overlay 路径稳定、按“员工 + operator profile 源”区分；默认 source 是 `~/.pi/agent` |
| `src/chat-presentation.ts:205-211` | `GENERATED_ENTRIES = { settings.json, keybindings.json, themes, meta.json }` | `bin` 不在生成条目里 |
| `src/chat-presentation.ts:222-245` | `listEmployeeTopLevel()` 动态列出员工顶层文件/目录，跟随符号链接 | 员工有 `bin` 才会把 `bin` 纳入 expected |
| `src/chat-presentation.ts:712-752` | 对每个员工顶层条目做 symlink（目录不可复制，文件可 hardlink/copy），并 `expected.add(entry.name)` | `bin` 只有员工目录存在时才被链接 |
| `src/chat-presentation.ts:801` | `cleanupStaleTopLevel(overlayDir, expected)` | 每次重建都会清理 |
| `src/chat-presentation.ts:993-999` | `for (name of readDirNames(overlayDir)) { if (name.startsWith(".")) continue; if (expected.has(name)) continue; removeStaleEntry(...) }` | **`bin` 不在 expected 且不以 `.` 开头 → 被 `rmSync(..., {recursive:true})` 删除** |
| `src/chat.ts:127-129, 278-312` | 每次 `chatEmployee()` 在锁内只构建一次 presentation，之后 generation restart 复用同一 overlay | 每次 `rteam chat` 进程都会重建；同一次 chat 内重启不会重建 |
| `src/chat.ts:340-365` | TUI 命令为 `pi --agent-dir <overlay> --session <employee current gen> ...`；env 也设置 `PI_CODING_AGENT_DIR=<overlay>` | pi 的 `getAgentDir()`/`getBinDir()` 指向 overlay，下载自然写到 `<overlay>/bin` |
| `README.md:795-803` | overlay 链接员工所有顶层条目；`themes` 是真实目录；`bin` 未特别说明 | 文档没有承诺保存 pi 下载缓存 |
| `test/chat-presentation.test.ts:645-690` | 测试 `dirs = ["sessions","extensions","skills","bin","cache"]`，但 `setup()` 没创建 `bin`，循环里的 `if (!existsSync(...)) continue` 使 `bin` 实际未被覆盖 | **现有测试没有覆盖 `bin` 的下载缓存保留** |
| `test/chat-presentation.test.ts:559-585` / `:698-725` | 只测试“stale-link/leftover 被删除”和“generated entries 保留” | 重建清理行为本身有测试，但未把 `bin` 当缓存 |

### 2.3 现场只读证据（当前仓库，未修改）

```text
$ ls -la ~/.pi/agent/bin
-rwxr-xr-x ... fd      # 全局缓存存在
-rwxr-xr-x ... pi
-rwxr-xr-x ... rg

$ ls -la .rteam/runtime/chat/net-researcher/v1-15cf9430/bin
drwxrwxrwx ... .       # 真实目录，不是 symlink
-rwxrwxrwx ... fd      # mtime 2026-11-07（下载包内时间）
-rwxrwxrwx ... rg      # mtime 2026-11-23
（目录 ctime/mtime：2026-11-29 01:22:45）

$ ls -la .rteam/employees/net-researcher
... 没有 bin/ 目录
... AGENTS.md, auth.json -> ~/.pi/agent/auth.json, employee.json,
    extensions, models-store.json, models.json -> ..., sessions, settings.json, skills
```

对比另一个员工：

```text
$ find .rteam/employees -maxdepth 3 -name bin
.rteam/employees/investigator/bin
.rteam/employees/planner/bin
$ find .rteam/employees/investigator/bin -type f
.../fd
.../rg

$ find .rteam/runtime/chat -maxdepth 4 -name bin -printf '%y %p -> %l\n'
l .rteam/runtime/chat/investigator/v1-15cf9430/bin -> .../employees/investigator/bin
l .rteam/runtime/chat/planner/v1-15cf9430/bin -> .../employees/planner/bin
d .rteam/runtime/chat/net-researcher/v1-15cf9430/bin
```

这解释了“为什么有的员工不重复下载、有的每次都下载”：

- `investigator` / `planner` 的员工 profile 里已有 `bin/`（很可能由 delegate/consult 的 grep/find 下载），overlay 每次把它 symlink 进去，清理时 expected 包含 `bin`，缓存保留。
- `net-researcher` 的员工 profile 没有 `bin/`；overlay 首次 chat 把 fd/rg 下载到真实目录 `overlay/bin`，**下一次 `rteam chat` 重建 overlay 时该目录被删**，于是再次下载。当前 live overlay 正是一个“下一次就会被删掉”的真实 `bin` 目录。

### 2.4 受控复现（`/tmp`，不碰仓库）

脚本：`/tmp/rteam-fd-rg-repro.mjs`。用 `dist` 模块在 `/tmp` 建临时公司 + 员工 + operator display settings，构建 overlay；模拟 pi 在 `overlay/bin` 写入 fd/rg；再重建一次 overlay。

输出：

```text
first overlay: overlay /tmp/rteam-fd-rg-repro-y3aNYx/.rteam/runtime/chat/alice/v1-d0791850
after simulated pi download, overlay bin exists: true files: true true
second overlay: overlay /tmp/rteam-fd-rg-repro-y3aNYx/.rteam/runtime/chat/alice/v1-d0791850
after next overlay build, bin exists: false fd exists: false rg exists: false
employee has bin: false

pi getAgentDir: /tmp/.../.rteam/runtime/chat/alice/v1-d0791850
pi getBinDir:  /tmp/.../.rteam/runtime/chat/alice/v1-d0791850/bin
```

结论：overlay 路径本身稳定（两次都是同一个 `v1-d0791850`），但 `bin` 被第二次 `buildPresentationOverlay()` 删除；pi 下次只能重新下载。

### 2.5 全局缓存不会被 overlay 复用（直接调用 pi 代码验证）

```text
$ PI_CODING_AGENT_DIR=/tmp/rteam-empty-agent-xyz node --input-type=module -e '...getToolPath("fd")/getToolPath("rg")...'
empty agent getToolPath fd: null
empty agent getToolPath rg: null

$ PI_CODING_AGENT_DIR=/home/robineatcorn/.pi/agent node --input-type=module -e '...'
default agent getToolPath fd: /home/robineatcorn/.pi/agent/bin/fd
default agent getToolPath rg: /home/robineatcorn/.pi/agent/bin/rg
```

说明：`getToolPath()` 只查“当前 agentDir 的 bin”与系统 PATH。overlay 的 bin 被删后，即使 `~/.pi/agent/bin` 有 fd/rg，也不会回退过去；本机系统 PATH 中也没有 fd/rg（`which fd fdfind rg` 无输出），所以只能下载。

---

## 3. 下载机制与 overlay 生命周期（合并说明）

### 3.1 下载机制

- **工具映射**：`fd` 服务 `find` 工具和 TUI `@` 补全；`rg` 服务 `grep` 工具（pi 会把 `<agentDir>/bin` 加进 bash 的 PATH）。
- **何时下载**：
  - TUI（`rteam chat` 走的模式）：挂载后立即 `ensureTool("fd")` + `ensureTool("rg")`，所以每次 chat 启动就可能出现下载提示；
  - RPC / print：首次调用 `grep`/`find` 时懒加载；
  - 两者都走同一个 `ensureTool()`。
- **下载到哪里**：`<agentDir>/bin/fd`、`<agentDir>/bin/rg`（Windows 为 `.exe`）。默认全局 agentDir 是 `~/.pi/agent`，但 rteam overlay 用 `--agent-dir` + `PI_CODING_AGENT_DIR` 把它改成了 `.rteam/runtime/chat/...`。
- **如何判断已下载**：仅 `existsSync(<agentDir>/bin/<binary>)`；没有版本文件/manifest 校验。没有本地文件时再 `commandExists("fd"|"fdfind"|"rg")` 查系统 PATH；都没有才下载。
- **离线/不支持平台**：`PI_OFFLINE=1` 会跳过下载；Android/未知架构会提示用系统包管理器。

### 3.2 overlay 生命周期

- overlay 根：`.rteam/runtime/chat/<employee>/`；具体版本目录：`v1-<sha256(realpath(source))[:8]>`。
- `source` 默认是 `~/.pi/agent`（或 `--global-agent-dir` / `RTEAM_GLOBAL_AGENT_DIR`）。
- 路径稳定：同一 operator + 同一员工，每次 chat 都复用同一个 overlay 目录；同一次 chat 的 generation restart 也复用。
- 构建时机：`chatEmployee()` 取得员工锁后构建一次；每次新的 `rteam chat` 进程重新构建。
- 退出**不会**删除 overlay；`rteam fire --purge` 才删除整个 per-employee overlay root。
- 内容：
  - 生成：`settings.json`、`keybindings.json`、`themes/`、`meta.json`；
  - 链接：员工所有其他顶层文件/目录（`sessions` 也链到员工，避免分叉历史）；
  - 清理：overlay 根中不属于上述两类的条目全部删除 —— **包括 pi 写入的 `bin/`**。
- overlay 的 agentDir 与全局 `~/.pi/agent`、员工 `.rteam/employees/<name>` 的关系：
  - 显示配置来自全局 `~/.pi/agent`，但 agentDir 本身被替换成 overlay；
  - 员工数据通过 symlink 暴露；
  - `bin/` 既不是“员工资源”，也不是“生成文件”，成为清理规则的盲区。

---

## 4. 复现步骤与结果

### 4.1 已完成的复现（安全、无网络）

1. `/tmp` 临时公司 + 员工；operator settings 触发 overlay。
2. 调 `buildPresentationOverlay()`，得到稳定路径。
3. 在 `<overlay>/bin` 写入模拟 fd/rg（等价于 pi 首次下载完成）。
4. 再调一次 `buildPresentationOverlay()`（等价于下一次 `rteam chat` 启动）。
5. 结果：overlay 路径不变，但 `bin/fd`、`bin/rg`、整个 `bin/` 都不存在了。
6. 用 pi 的 `config.js` 打印 `getBinDir()`，确认就是 overlay 下的 bin；再用 `tools-manager.js` 的 `getToolPath()` 确认空 agentDir 不会回退全局 `~/.pi/agent/bin`。

### 4.2 现场检查结果

- `~/.pi/agent/bin/fd`、`rg` 存在（全局缓存有效）。
- `net-researcher` 的 overlay 有真实 `bin/fd`、`bin/rg`，但员工目录没有 `bin`；下一次 chat 必然触发删除 + 重下。
- `investigator`/`planner` 的员工目录和 overlay 都有 `bin`（overlay 是 symlink 到员工），因此它们不会重复下载。
- 这区分了“用户看到未下载”与“实际二进制存在”：
  - 提示是 TUI 启动时 `ensureTool` 对**当前 overlay agentDir** 的检查结果；
  - 全局 `~/.pi/agent/bin` 有二进制，但 overlay 看不到；
  - 有的 overlay/员工目录有二进制，只是因为历史上下载到了那里，并非全局共享。

### 4.3 失败/未做的复现

- 没有启动真实 TUI（遵守“不启动裸 TUI”）；
- 没有做真实网络下载，只模拟“下载完成后的文件”并验证下一次重建会删除；
- 没有在 live `.rteam/` 上执行重建（会修改用户数据），只在 `/tmp` 复制结构；
- 没有 Windows/macOS 实测。

---

## 5. 方案对比与推荐

### 方案 A（推荐，最小）：让 overlay 把 `bin/` 当作稳定缓存保留

**改动点（高层）**：在 `buildPresentationOverlay()` 的清理逻辑中保留 overlay 根下的 `bin`（例如给 `cleanupStaleTopLevel()` 增加一个 preserved 集合，或在 `expected` 中加入 `bin`）；不要因为员工目录没有 `bin` 就删除它。
可选细化：
- 继续沿用当前“员工有 `bin` 就 symlink 到员工”的行为，避免重复缓存；
- 如果员工 `bin` 后来被删除，overlay 里指向它的 symlink 变成 dangling，需要把该 symlink 移除，让 pi 重新在 overlay 下创建真实 `bin`；
- 不要把 `bin` 当成员工资源强制创建；只在 pi 下载后保留。

**兼容性**：不修改 pi；pi 1.7 的 `getBinDir()` 继续指向 `<overlay>/bin`，文件保留后 `getToolPath()` 直接命中。对现有 overlay 是向后兼容的（首次修复后下载一次，之后复用）。
**安全/并发**：缓存是 per-overlay（per operator + employee），不扩大权限；chat 已有员工锁，不会并发重建同一个 overlay；下载仍由单个 pi 进程完成。
**风险**：pi 没有版本 manifest，保留的 fd/rg 可能长期不更新（尤其 pi 升级后可能要求新版 fd）；需要提供“删除 `<overlay>/bin` 强制刷新”或后续做版本检查。`fire --purge` 后仍会重新下载一次。
**验证方式**：在 `/tmp` 按 §4.1 复现；修复后断言第二次 build 后 `bin/fd`、`bin/rg` 仍存在；再启动一次真实 chat（非本次调查）确认无 “not found. Downloading...”。

### 方案 B：overlay 直接链接 operator 全局 `bin`

**改动点**：在 overlay 构建时，如果员工没有 `bin`，把 `<overlay>/bin` 指向 `<source.agentDir>/bin`（默认 `~/.pi/agent/bin`）；若全局 bin 不存在，确保创建或回退到方案 A。
**优点**：首次 chat 也不用下载，直接复用已经存在的 `~/.pi/agent/bin/fd`、`rg`；多个员工/overlay 共享同一份缓存。
**兼容性**：不修改 pi；`getBinDir()` 仍解析到 overlay/bin（symlink 后即全局 bin）。Windows symlink/junction 需要验证。
**安全/并发**：把 operator 的整个 bin 暴露给员工 TUI 的 PATH；员工可能写入/覆盖全局 fd/rg 或执行其中的其他二进制（本机 bin 里还有 `pi`）。多个 chat/进程可能并发向全局 bin 下载，pi 的随机解压目录可降低但无法完全消除竞态。还会让 chat 写全局 profile（与 README “changes inside chat not persisted”的表述需对齐）。
**验证方式**：预置全局 bin/fd+rg，构建 overlay 后用 `getToolPath()` 验证返回全局路径；断网启动 chat 确认不下载。

### 方案 C：在员工 profile 中创建稳定 `bin/`，沿用现有 symlink 逻辑

**改动点**：`recruit`/迁移时为每个员工创建空 `<employeeDir>/bin`（或通过 `rteam update` 补建）；overlay 现有的 `listEmployeeTopLevel()` 会自动把它 symlink 进去，`cleanupStaleTopLevel()` 也会保留。
**优点**：改动集中在 scaffold/迁移，overlay 清理逻辑不动；delegate/consult（RPC 用员工 agentDir）也复用同一份缓存。
**兼容性**：不修改 pi；需要处理已有员工（migration/首次 chat 自动补建），否则旧员工仍中招。
**安全/并发**：每个员工独立缓存，互不影响；但会改变员工 profile 布局（多一个 `bin` 目录），且每个员工首次仍下载一次。若员工 `bin` 被 purge/删除，overlay symlink 会 dangling，需要修复。
**验证方式**：新建员工后检查 `<employeeDir>/bin` 存在、overlay 是 symlink；两次 chat 后 fd/rg 仍存在；purge 后行为符合预期。

### 方案 D：把 operator 全局 `bin` 加到 chat 的 PATH

**改动点**：`runTui()` 的 env 中为 overlay 模式注入 `PATH=<globalAgentDir>/bin:<原 PATH>`（仅当目录存在）。pi 的 `getToolPath()` 在 `<agentDir>/bin` 缺失后会查 PATH，因此会直接使用全局 fd/rg。
**优点**：不改 overlay 清理，不创建/链接目录；对已有全局缓存最直接。
**兼容性**：不修改 pi；依赖 pi 的“本地 bin → PATH”查找顺序（1.7 已确认）。
**安全/并发**：PATH 注入会影响员工 shell 和子进程；全局 bin 不在时仍会下载，并因方案 A 未修而继续每次重下。最好与 A 组合。
**验证方式**：`getToolPath()` 在空 agentDir + 注入 PATH 后返回 `fd`/`rg` 命令名；chat 启动日志不再有下载提示。

### 方案 E：预装系统 fd/rg

**改动点**：无 rteam 改动；用户 `apt/brew install fd ripgrep`，确保在 PATH。
**优点**：最简单、跨工具复用；pi 的 `getToolPath()` 会走 PATH，不下载。
**缺点**：不是产品级修复，部署环境不一定有；版本/平台差异；Windows 需要额外配置。可作为用户的临时缓解。
**验证方式**：`which fd rg` + 清空 overlay/bin 后 chat 不下载。

### 方案 F：不用 overlay（`--no-user-settings` 或关闭继承）

**改动点**：无；`rteam chat --no-user-settings` 直接使用员工 agentDir，`bin` 落在员工目录，跨 chat 保留。
**缺点**：放弃 operator 的显示/键位/主题继承，不能作为修复，只能作为对照/临时规避。
**验证方式**：`chat --no-user-settings` 两次，员工目录 bin 保留。

### 推荐

**方案 A 作为主修复**：只调整 overlay 重建时的保留/清理规则，让 `<overlay>/bin` 作为 pi 管理的缓存跨 chat 存活。这是最小、无需改 pi、兼容 pi 1.7 的方案，直接消除“每次 chat 重下”的主症状。

如果还希望“第一次 chat 也不下载”，在 A 之上追加 **方案 B**（链接 operator 全局 `~/.pi/agent/bin`）或 **方案 D**（PATH 兜底）。但 B 涉及共享 operator 目录的安全/并发语义，D 依赖 PATH，二者都建议作为后续增强，而不是第一版。

### 如果根因在 pi 而非 rteam

当前证据表明根因在 rteam overlay 清理，不在 pi。若未来 pi 改成“每次启动都清理/重置 agentDir 的 bin”或把缓存放到不稳定目录，rteam 侧可做的仍是：
- 固定 `PI_CODING_AGENT_DIR` / `--agent-dir` 到稳定 overlay（已经是稳定路径）；
- 通过 PATH 提供系统 fd/rg（方案 D/E）；
- 或向 pi 上游报告“managed tool cache under agentDir is deleted by external agentDir rebuilders”。

不建议修改 pi 源码；rteam 只需保证它交给 pi 的 agentDir 内的 `bin` 不被自己删掉。

---

## 6. 风险与未验证项

### 风险

1. **缓存版本陈旧**：pi 只检查文件存在，不校验 fd/rg 版本。保留 `bin` 后，pi 升级或 find/grep 需要新版 fd（例如 CHANGELOG 提到 fd 10.5.1 的路径匹配修复）时，旧二进制会继续被使用。需要提供刷新方式（删除 `<overlay>/bin`，或未来做版本检查）。
2. **方案 B 的权限/写入面**：全局 bin 含 `pi` 等文件；员工 TUI 的 PATH 会包含它，且 symlink 可写。可能让员工进程修改 operator 的托管二进制。
3. **dangling symlink**：如果保留员工 `bin` 的 symlink，而员工 `bin` 被删除，pi 在 `mkdirSync(overlay/bin)` 时可能遇到 dangling link；修复时必须检测并移除。
4. **并发下载**：多个 chat/员工共享全局 bin 时可能同时下载同一工具；pi 使用随机 `extract_tmp_*` 缓解提取冲突，但最终 rename 到同一路径仍有竞态。
5. **清理语义**：保留 `bin` 后，overlay 根不再严格“只含本 build 的链接 + 生成文件”；需要明确这是 pi 管理的缓存，不是员工资源，避免未来误把 `bin` 当 stale 删除。
6. **`fire --purge`**：会删除整个 overlay root，下一次 chat 会重新下载；这是预期行为，但需文档说明。

### 未验证项

- 未启动真实 TUI，未观察真实网络下载耗时和 UI 提示；结论基于 pi dist 代码 + 模拟下载文件。
- 未在 live `.rteam/` 上重建 overlay（避免修改用户数据）；只读现场 + `/tmp` 受控复现。
- 未验证 Windows（`.exe`、junction/symlink 权限）和 macOS。
- 未验证方案 B 在全局 bin 不存在时的创建/回退行为，也未验证多进程并发下载。
- 未验证 pi 升级后 fd/rg 版本兼容性；未验证方案 A 对 `themes` 等既有 generated entry 的交互。
- 未确认用户具体是哪个员工/overlay；现场用 `net-researcher` 作为“无 employee bin → overlay 真实 bin”的代表，`investigator`/`planner` 作为“有 employee bin → symlink 共享”的对照。
- 未测试 `--no-user-settings`、不同 `--global-agent-dir`、`RTEAM_GLOBAL_AGENT_DIR` 的所有组合。

---

## 7. 合规声明

- **没有调用任何 rteam 工具**，没有反向委派。
- **没有 commit**。
- **没有修改 `src/`、`test/`、员工 profile、`.rteam/` 或现有计划文件**；仓库内仅新增本报告 `plan/rteam-chat-fd-ripgrep-investigation.md`。
- 实验脚本与临时公司全部在 `/tmp/`（`/tmp/rteam-fd-rg-repro.mjs`、`/tmp/rteam-fd-rg-repro-*`）；对 live `.rteam/runtime/chat/**` 只做了 `ls/find/stat` 只读检查。
