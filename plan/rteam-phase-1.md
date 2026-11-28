# 🚀 阶段性实施计划：rteam Phase 1（探查后修订版）

> 目标目录：`.rteam/`（当前工作区下）
> 计划文件：`plan/rteam-phase-1.md`
> 探查报告：`plan/rteam-phase-1-probe-report.md`（任务组 1 已完成并确认）
> 实施报告（任务组 2/3）：`plan/rteam-phase-1-task-groups-2-3-report.md`
> 实施报告（任务组 4）：`plan/rteam-phase-1-task-group-4-report.md`
> 实施报告（任务组 5）：`plan/rteam-phase-1-task-group-5-report.md`
> 实施报告（任务组 6）：`plan/rteam-phase-1-task-group-6-report.md`
> 当前阶段：任务组 4、5、6 均已完成；Phase 1 文档、示例、验收脚本和真实模型残余验证已完成。

---

## 1. 当前阶段目标与宏观共识 (Phase Objective & Consensus)

### 1.1 阶段目标

构建一个命令行工具 `rteam`，为多个持久化 pi Agent 提供**执行环境隔离**和**通用协作原语**：

- 人类在 shell 中运行 `rteam`，不在 pi TUI 内运行 `/rteam`。
- 每个员工是一个独立的 pi `agentDir` profile，拥有自己的 `AGENTS.md`、模型、工具白名单、技能、扩展和 session。
- 插件**不预设任何组织职责**。谁是主管、谁负责什么、谁能给谁派活，全部由用户通过员工配置决定。
- 员工之间可以派活、咨询、compact；这些能力由权限配置控制，而不是由插件预设角色。
- 员工 session 持久化；compact 时创建新代。默认关闭自动 compact，代际只和 compact 有关。

### 1.2 已确定的宏观决策

1. **工作区与公司目录**
   - 工作区 = 运行 `rteam` 时的当前目录。
   - 公司目录 = 当前工作区下的 `.rteam/`，只作为数据目录，不参与工作区文件操作。
   - `.rteam/` 需要对员工的 `write`/`edit` 工具做保护；`bash` 无法可靠拦截，作为 v1 已知边界写入文档。

2. **员工目录 = pi agentDir profile**
   ```text
   .rteam/
     employees/<name>/
       AGENTS.md          # 员工角色/职责，由用户决定
       settings.json      # 模型、工具白名单、默认关闭自动 compact
       skills/            # 该员工的技能
       extensions/        # 该员工独有的扩展；包含 rteam-agent 薄扩展
       sessions/          # 每一代一个 session 文件
       employee.json      # 名字、描述、当前代指针、权限、工具列表等元数据
       auth.json          # 软链接到全局 auth.json（风险见 1.2.9）
       models.json        # 软链接或复制全局 models.json
   ```
   - 员工身份由员工目录/`employee.json` 决定。
   - 普通派活/聊天不增加代；只有实际发生 compact 才创建下一代。

3. **交付形态：CLI + 员工侧薄扩展**
   - `rteam` CLI：人类入口，负责公司管理、启动子进程、`chat` TUI。
   - `rteam-agent` pi 扩展：安装到每个员工 profile，提供员工侧 `rteam` 工具，负责权限检查、`compact_self` 等进程内能力。
   - 两者共享同一个核心库（数据模型、锁、RPC 运行器、代际管理）。

4. **非交互执行：统一使用一次性 RPC 子进程（任务组 1 后修订）**
   - `delegate`、`consult`、`compact`、`status` 全部通过 `pi --mode rpc` 一次性子进程执行。
   - 每个任务仍然是一个短命进程，不是常驻 supervisor。
   - 统一启动参数：
     - `--mode rpc`
     - `-na` / `--no-approve`：忽略工作区 `.pi` 扩展/settings/skills
     - `--agent-dir <employeeDir>`
     - `--session <absolute-session-file>`
     - `--tools <computed-strict-allowlist>`：严格工具白名单，必须包含 `rteam`
   - `delegate`：打开目标员工当前代 session，发送任务，等待 `agent_settled`，返回最终答复。
   - `consult`：复制目标当前代 session 到临时文件，打开临时 session，提问并取得回答；不写回原 session，结束后删除临时文件。
   - `compact` / `status`：通过 RPC `compact`、`get_state`、`get_session_stats`、`set_auto_compaction` 完成。
   - 取消：统一用 RPC `abort`；RPC 不可用时才退回 SIGTERM，**不使用 SIGINT**。
   - 目标 pi 版本：**>= 1.7.0**；`--agent-dir` 优先，`PI_CODING_AGENT_DIR` 仅作为兼容后备。

5. **派活与咨询语义**
   - 派活（`delegate`）同步等待目标员工完成，返回最终答复。
   - 每个员工一个 FIFO 队列/文件锁；默认串行，不打断当前任务。
   - 咨询（`consult`）是一次性征求意见：
     - 不写入目标员工的 session。
     - 复用目标员工原样的系统提示词和工具 schema，以保持缓存前缀。
     - “一次性、不要用工具探查”的约束放在用户消息里，不修改系统提示词。
     - 可以一次咨询多个员工；使用 session 快照，可并行，不占用目标员工的写锁。
   - 派活时给目标员工的用户消息应包含：调用方身份、任务内容、期望输出、完成后的汇报要求。

6. **compact 与代际（任务组 1 后修订）**
   - 默认关闭自动 compact；可在员工 `settings.json` 中按员工开启。
   - 新员工从第 1 代开始。
   - **每个实际发生的 compact 事件都创建一个新代**；普通派活、咨询、聊天、切换模型都不创建新代。
   - 代际切换采用**安全点重启**：
     - 非交互 RPC 任务：supervisor 检测到 `compaction_end` 后，在安全点（`compaction_end` 本身或最近 `turn_end`）结束当前子进程，用 compact 摘要创建新代 session，再自动续跑同一任务。
     - 交互聊天：员工侧扩展在 `session_compact` 后的最近安全点写 handoff 并退出；`rteam chat` 包装器创建新代并自动重启 TUI。
     - 一次长任务/长聊天可能连续多次 compact、多次重启；wrapper/supervisor 必须有最大代数和最大重启次数保护。
     - 调用方仍只看到一次 `delegate`/`chat`。
   - 代际文件构造采用探查确认的 **B2 方案**：新文件只包含 session header + 保留消息 + compaction entry（删除旧 `systemMessage`）；当前系统提示由新代配置重新生成。
   - 旧代 session 文件保留在 `sessions/` 中，`employee.json` 标记为 archived；默认不删除。

7. **权限默认值**
   - `delegate`：默认开启
   - `consult`：默认开启
   - `compact_self`：默认开启
   - `compact_other`：默认关闭，按员工配置开启
   - `recruit` / `update` / `fire`（管理能力）：默认关闭，按员工配置开启
   - 人类通过 CLI 执行管理操作时拥有完整权限；危险操作需要显式确认或 `--yes`。

8. **工具白名单与资源隔离（任务组 1 后修订）**
   - 启动员工子进程时必须计算并传递严格的 `--tools` allowlist：
     - 包含该员工配置的内置工具；
     - 强制包含 `rteam`；
     - 员工扩展注册的工具必须显式列入配置，否则不会对模型暴露。
   - 员工 `settings.json` 的 `defaultTools` 只作为配置来源之一，不能单独保证严格隔离。
   - 工作区 `.pi` 扩展/settings/skills 通过 `-na` 忽略。
   - 工作区根目录 `AGENTS.md` **仍会加载**，v1 接受员工能看到项目级指令；这属于工作区上下文，不是公司配置。
   - `auth.json` / `models.json` 使用软链接共享；不复制明文密钥。已知风险：员工进程可读取凭据；多员工并发刷新 OAuth token 存在锁不共享的竞争。v1 在 README 明确说明。

9. **`rteam` 操作集（v1）**
   - 人类 CLI：`init`、`list`、`show`、`recruit`、`update`、`fire`、`chat`、`delegate`、`consult`、`compact`、`history`、`status`
   - 员工侧 `rteam` 工具：`list`、`show`、`history`、`delegate`、`consult`、`compact`（self/other）、`recruit`/`update`/`fire`（受管理权限控制）
   - `chat` 只作为人类 CLI 命令；员工工具不打开 TUI，返回“请由人类运行 `rteam chat <name>`”。

10. **v1 不做**
    - 容器/OS 级沙箱隔离
    - Web UI / 图形界面
    - 用 LLM 自动生成员工职责（`recruit` 只做结构化落盘）
    - 多公司切换、跨工作区公司共享
    - 旧 session 自动迁移/压缩清理
    - 常驻 RPC supervisor（先采用每任务短命子进程）
    - 凭据代理/密钥隔离

### 1.3 任务组 1 的关键结论（已确认）

- `--agent-dir` 在 pi 1.7.0 可用，优先级高于 `PI_CODING_AGENT_DIR`；员工 `AGENTS.md`、`settings.json`、`skills/`、`extensions/` 均可加载。
- 必须加 `-na` 才能忽略工作区 `.pi` 资源；工作区根 `AGENTS.md` 仍会加载。
- `auth.json` / `models.json` 软链接可用。
- JSON 模式 provider 错误/长度截断退出码仍为 0，必须解析事件；因此本计划改用 RPC，并继续按事件判断结果。
- RPC `compact`、`get_state`、`get_messages`、`get_session_stats`、`set_auto_compaction` 已验证；RPC 扩展 UI 请求可由客户端自动 `cancelled:true`。
- 代际文件 B2 方案可行：header + 保留消息 + compaction，删除旧 `systemMessage`；新代可被 pi 正常打开、继续、再次 compact。
- `compaction_end` 是安全点；compact 时没有工具正在运行。
- 非交互安全点重启已验证：kill → 建新代 → 继续任务，调用方只收到一次最终答复。
- 交互 TUI 的 compact → handoff → shutdown → wrapper 建新代 → 重启 TUI 已验证。
- JSON 模式下 `ctx.compact()` 会被 dispose/abort 打断；改用 RPC 后，进程在任务期间保持存活，但 `AgentSession.compact()` 本身仍会先 abort 当前 run，因此 `compact_self` 必须在安全点调度，不能从工具里直接同步完成。
- 跨进程 FIFO 锁、stale lock 恢复、咨询快照 trim、`write`/`edit` realpath 路径保护已验证；`bash` 无法可靠保护。

---

## 2. 微观决策授权范围 (Micro-Decision Authority)

执行 AI 可以自行决定以下细节，不必逐项请示：

- CLI 参数解析库、表格/颜色/日志输出格式、错误信息措辞。
- package 目录结构、构建工具、测试框架、lint/format 配置。
- `employee.json`、`settings.json` 的具体字段命名（只要覆盖本文约定的能力）。
- 锁的具体实现（`flock`、原子 `mkdir`、lockfile 等），只要满足：
  - 跨进程有效
  - 同一员工 FIFO 排队
  - 能处理进程崩溃留下的 stale lock
- RPC 客户端实现：JSONL 分帧、id 关联、事件收集、`extension_ui_request` 自动拒绝、`abort`/`compact`/`get_state`/`get_session_stats` 封装。
- 最终 assistant 文本提取、usage 汇总、超时和 abort 处理。
- 派活/咨询消息的具体模板和措辞。
- 咨询的并发上限、临时目录位置和清理策略。
- session 文件命名（建议 `gen-0001.jsonl`）、generation 元数据结构。
- B2 代际构造器的具体实现：优先使用 `SessionManager` 读取/校验；若不可用，使用轻量 session v3 解析器。写入必须原子化。
- `.rteam` 路径保护的实现方式（至少覆盖 `write`/`edit`；`bash` 的限制需在文档中说明）。
- `rteam` 工具 action schema 的具体字段和枚举。
- 子进程环境变量、auth/models 软链接的具体创建方式。
- 自动续跑时“继续任务”提示的具体内容。
- `--tools` allowlist 的计算方式：读取 `settings.json`/`employee.json`，处理 `+`/`-` 条目，合并扩展工具，强制加入 `rteam`。
- 测试数据和示例员工配置（示例不得暗示固定职责分工）。

以下属于宏观决策，执行 AI **不得自行变更**，如遇冲突必须按第 3 节汇报：

- 不使用 pi 扩展替代 CLI；人类入口必须是 `rteam` 命令行。
- 不预设员工角色/层级/汇报关系。
- 不改变“每个 compact 事件创建一代，普通任务不增加代”的规则。
- 不把咨询改成持久化写入。
- 不把派活改成异步后台任务（v1 保持同步等待）。
- 不把非交互运行模式从 RPC 改回 JSON/Print，除非 RPC 被证明不可用并先汇报。
- 不放宽严格 `--tools` allowlist。
- 不把代际切换静默降级为任务边界转生；若安全点方案不可行，先汇报。

---

## 3. ⚠️ 异常与变动汇报机制 (Exception Handling - 核心规则！)

**请执行 AI 注意**：计划赶不上变化。

如果在执行过程中发现以下情况之一：

- 代码环境、pi 版本、CLI 参数或 session 格式与本计划假设明显不符；
- 基础假设被推翻（例如 RPC 无法在指定 session 上 `compact`，或 B2 构造的新代无法被 pi 打开）；
- RPC 模式下 `ctx.compact()` / 安全点重启 / 每个 compact 一代无法按预期工作；
- 严格 `--tools` allowlist 会把 `rteam` 或必要工具排除，导致员工无法工作；
- 员工锁、TUI 子进程、RPC UI 自动拒绝、咨询快照遇到重大阻碍；
- 需要修改 pi 核心代码才能继续；
- 发现计划中的宏观决策之间存在冲突；

**请立即停止后续执行，向用户汇报具体冲突点、已尝试的方案和可选路径。** 用户会把结论转述给规划 AI 重新规划。不要为了“让流程继续”而静默降级宏观决策。

---

## 4. 任务步骤分解 (Task Groups)

### ✅ 任务组 1：探查与原型验证（已完成，报告已确认）

- **难度评级**：⭐⭐⭐ [困难]
- **状态**：已完成，详见 `plan/rteam-phase-1-probe-report.md`。
- **主要结论**：见 1.3。
- **残余验证项**（不阻塞任务组 2，但必须在任务组 3/4/5 实现前完成）：
  - [x] RPC 模式下员工扩展调用 `ctx.compact()` 的真实行为：TUI 真实自动 compaction 已验证 handoff/shutdown/重启；RPC 中按 D2 写 task-boundary request，真实 pi 1.7.0 + flash 已验证 `compactSelf` 成功并创建新代；RPC 自动 supervisor 已真实验证。
  - [x] 严格 `--tools` allowlist 与员工扩展工具的兼容性：1.7.0 真实 delegate 已用生成扩展 + `--tools` 调用 `rteam action=list` 并成功返回；`rteam` 仍由核心强制加入。
  - [x] 每个 compact 事件一代在 TUI 中的多次重启路径：`session_compact` → 最近安全点 handoff → 新代 → 自动继续；真实 TUI 已验证 gen3 → gen4 → gen5。
  - [x] RPC `consult` 临时 session 的最终消息提取、UI 自动拒绝、临时文件清理：真实 flash consult 返回预期文本；真实 UI confirm 被自动取消并记录 warning；目标 session hash 不变；临时目录清理。
  - [x] 没有残余失败项；D2 仍作为已记录的推荐路径，不存在静默降级。

---

### ✅ 任务组 2：核心数据模型与公司脚手架（已完成）

- **难度评级**：⭐⭐ [中等]
- **目标**：建立 `.rteam` 数据模型、员工 profile 脚手架、代际元数据、权限模型和严格工具 allowlist 计算。
- **具体行动项**：
  - [x] 实现核心模块：路径解析、公司初始化、员工加载/校验、generation 元数据、权限、锁接口。
  - [x] 实现 `.rteam/` 自动发现；支持 `rteam init` 显式初始化；缺少公司目录时给出清晰提示。
  - [x] 实现员工目录脚手架：`AGENTS.md`、`settings.json`、`skills/`、`extensions/`、`sessions/`、`employee.json`、`auth.json`/`models.json` 软链接。
  - [x] 实现 `employee.json` schema：
    - 名字、描述、创建时间、active 状态
    - 当前代索引/文件、历史代列表
    - 权限：delegate/consult/compactSelf/compactOthers/manage
    - 工具列表：内置工具、扩展工具、强制 `rteam`
    - 最近活动、最后错误等运行状态（可选）
  - [x] 实现严格工具 allowlist 计算模块：
    - 读取 `settings.json` 的 `defaultTools` / `employee.json` 的 tools；
    - 处理 `+name`/`-name` 条目；
    - 强制加入 `rteam`；
    - 输出可直接传给 `pi --tools` 的列表；
    - 对未知/冲突工具给出诊断。
  - [x] 实现结构化 `recruit` 核心：名字校验、冲突检查、模板落盘、默认权限、第 1 代 session 创建（或惰性创建）。
  - [x] 实现 `update` 核心：模型、工具白名单、技能、`AGENTS.md`、权限；变更时给出缓存失效提示。
  - [x] 实现 `fire` 核心：默认只标记 inactive/归档，不删除 session；`--purge` 如实现必须有二次确认。
  - [x] 实现 `list`/`show`/`history` 的只读数据层。
  - [x] 实现 `.rteam` 路径保护工具函数，供扩展 hook 调用。
  - [x] 为核心数据模型写单元测试。
- **实现位置（2026-11）**：`src/` 下的 `company`、`employee`、`generation`、`scaffold`、`operations`、`permissions`、`tools`、`guard`、`lock`、`cli`；测试在 `test/`。
- **验证**：`npm run typecheck` 通过；`npm test` 39 项通过；`npm run build` 生成 `dist/cli.js`。

- **验收标准**：
  - 可以从零创建公司和一个员工；
  - 员工目录是一个可直接被 pi 使用的 agentDir profile；
  - 严格工具 allowlist 计算结果符合预期，且包含 `rteam`；
  - 修改配置不会破坏已有 session 或 generation 指针；
  - 所有写操作是原子的，进程崩溃不会留下半写 JSON。

---

### ✅ 任务组 3：`rteam` CLI 与 RPC 运行器（已完成）

- **难度评级**：⭐⭐⭐ [困难]
- **目标**：实现人类命令入口、统一 RPC 子进程运行器、锁/FIFO、派活/咨询/compact/chat。
- **具体行动项**：
  - [x] CLI 入口与命令路由：`init/list/show/recruit/update/fire/chat/delegate/consult/compact/history/status`。
  - [x] 实现统一 RPC 运行器：
    - spawn `pi --mode rpc -na --agent-dir <employeeDir> --session <absolute-file> --tools <allowlist>`，cwd=工作区。
    - 自行实现 JSONL RPC 客户端：命令 id、响应关联、事件收集、stdout 背压、stderr 诊断。
    - 支持命令：`prompt`、`abort`、`compact`、`get_state`、`get_messages`、`get_session_stats`、`set_auto_compaction`。
    - 自动处理 `extension_ui_request`：dialog 类立即 `cancelled:true`/`confirmed:false`，fire-and-forget 忽略；记录 warning。
    - 等待 `agent_settled`；从 `message_end` / `get_messages` 提取最终 assistant 文本和 usage。
    - 识别 `compaction_end`、`compaction_start`、`agent_end`、`willRetry`、错误/abort/length。
    - 关闭 stdin 触发优雅退出；超时/取消用 RPC `abort`，grace 后 SIGTERM/SIGKILL。
  - [x] 实现员工锁/FIFO：
    - `delegate`、`chat`、`compact` 获取写锁；
    - 排队等待，不打断当前任务；
    - 支持 stale lock 清理和进程退出清理。
  - [x] 实现 `rteam delegate`：
    - 目标员工当前代 session；
    - 任务消息包含调用方、任务、期望输出；
    - 同步等待，返回最终答复 + 状态/usage；
    - 支持一次派给多个目标时默认串行（如实现）。
  - [x] 实现 `rteam consult`：
    - 复制目标当前代 session 到临时文件；读取到最后一个完整 JSONL 行，避免 torn line；
    - 以员工 `agentDir` + 临时 session 启动 RPC；
    - 用户消息包含“一次性咨询、基于经验一轮回答、不要用工具探查”；
    - 不写回原 session，结束后删除临时文件；
    - 支持多目标并行，带并发上限；失败隔离；不占用目标写锁。
  - [x] 实现 `rteam compact`：
    - 获取目标员工写锁；
    - 启动短命 RPC，发送 `compact`；
    - 保存 compaction 结果，交给代际模块创建新代；
    - 更新 current pointer，输出旧/新代信息。
  - [x] 实现 `rteam chat`：
    - 获取员工写锁；
    - spawn 交互 TUI：`pi -na --agent-dir <employeeDir> --session <current-gen> --tools <allowlist>`，stdio 继承，cwd=工作区；
    - 处理退出码和信号；
    - 若检测到 handoff/marker，创建新代并自动重启 TUI；
    - 支持一次 chat 多次 compact/重启，带最大重启次数保护；
    - 退出后释放锁。
  - [x] 实现 `rteam status`：忙碌/空闲、当前代、最近活动、上下文占用（RPC `get_state`/`get_session_stats`，不加写锁）。
  - [x] 用 fake `pi` 脚本做 CLI/RPC 运行器测试，避免测试依赖真实模型。
- **实现位置（2026-11）**：`src/rpc.ts`、`src/lock.ts`、`src/runtime.ts`、`src/chat.ts`、`src/handoff.ts`、`src/generation-builder.ts`，CLI 路由在 `src/cli.ts`；测试在 `test/rpc.test.ts`、`test/lock.test.ts`、`test/runtime.test.ts`、`test/generation-builder.test.ts`、`test/cli.test.ts`。
- **验证**：`npm run typecheck` 通过；`npm test` 全部通过；真实 pi 1.7.0 RPC `get_state`/`get_session_stats` 验证通过。
- **说明**：B2 代际构造器已提前实现，供 `compact` 和 `chat` handoff 使用；非交互 `delegate` 的自动 compact supervisor 已在任务组 5 完成。

- **验收标准**：
  - 人类可以完成 recruit → delegate → consult → compact → history → chat 的完整闭环；
  - 并发派活不会让同一员工的两个任务交错；
  - 咨询不污染目标 session；
  - 子进程失败时调用方收到明确错误，不挂起；
  - RPC UI 请求不会让任务永久挂起。

---

### ✅ 任务组 4：员工侧 `rteam-agent` 薄扩展

- **难度评级**：⭐⭐⭐ [困难]
- **目标**：让员工在自己的 pi 会话内使用 `rteam` 工具，并在权限控制下派活、咨询、compact。
- **具体行动项**：
  - [x] 实现扩展入口，注册单个 `rteam` 工具，使用 `action` 枚举统一分发：
    - `list` / `show` / `history`
    - `delegate`
    - `consult`
    - `compact`（`target: "self"` 或员工名）
    - `recruit` / `update` / `fire`（受 `manage` 权限控制）
  - [x] 实现调用方身份：
    - 为每个员工生成一个薄 wrapper 扩展，或在员工 profile 中注入员工名/公司目录；
    - CLI 启动子进程时同时设置 `RTEAM_EMPLOYEE` 等环境变量作为辅助；
    - 不信任模型传入的“我是谁”，调用方身份必须来自扩展/进程环境。
  - [x] 实现权限检查：
    - `delegate`/`consult` 默认允许；
    - `compact_self` 默认允许；
    - `compact_other` 默认拒绝，读取调用方配置；
    - `manage` 默认拒绝；
    - 目标员工不存在、inactive、被锁定时返回明确错误。
  - [x] `delegate` / `consult` 复用 CLI 核心 RPC 运行器，避免重复实现。
  - [x] `compact_self` 在安全点执行：
    - 工具调用只做权限校验并写入 compact request（custom entry 或 handoff 请求），返回“将在最近安全点执行”；
    - 扩展监听 `turn_end` / `agent_settled`，在安全点调用 `ctx.compact()`；
    - RPC/TUI 进程保持存活，让 compaction 完成；`session_compact` 后写 handoff；
    - RPC supervisor 或 `rteam chat` wrapper 创建新代并继续任务/重启 TUI；
    - 不假设工具调用内能同步完成 compaction。
  - [x] `compact_other` 通过核心库启动短命 RPC，不直接操作目标 session 文件；目标忙碌时排队。
  - [x] 实现 `tool_call` 路径保护 hook：用 realpath 阻止 `write`/`edit` 写入 `.rteam`（含嵌套 `ctx.executeTool`）；对 `bash` 做尽力检测并在文档说明限制。
  - [x] 确保扩展不会与工作区 `.pi` 扩展冲突；员工 profile 中只加载需要的扩展。
  - [x] 确保 `rteam` 始终在严格 `--tools` allowlist 中。
  - [x] 为权限矩阵、action 分发、路径保护、安全点 compact 写测试。
- **实现位置（2026-11）**：`src/agent-extension.ts`（员工侧工具/权限/安全点/路径 hook）、`src/scaffold.ts`（生成并刷新每员工 wrapper）、`src/compact-request.ts`（RPC 任务边界 compact request）、`src/runtime.ts`（delegate 消费请求并创建新代）、`src/guard.ts`（write/edit realpath + bash 尽力启发式）；测试在 `test/agent-extension.test.ts`、`test/guard.test.ts`、`test/runtime.test.ts`、`test/scaffold.test.ts`。
- **验证**：`npm run typecheck` 通过；`npm test` 71 项通过；真实 pi 1.7.0 员工扩展已通过 RPC 和 TUI 调用 `rteam action=list`，通过真实 `delegate`/`consult` action 完成嵌套调用，并验证 write 到 `.rteam` 被 `tool_call` hook 拦截。TUI 安全点 handoff 由单测覆盖，`rteam chat` 的代际重启由 fake TUI 覆盖。
- **实现说明（D2）**：TUI 中 `compact_self` 在 `turn_end` 调用 `ctx.compact()`，`session_compact` 后写 handoff 并 shutdown；RPC/delegate 中工具只写 `sessions/compact-request.json`，由 `rteam delegate` 在当前任务 settle 后用 RPC `compact` 消费并创建新代。这是任务组 1 D2 的推荐路径（任务边界 compact），不是从 JSON `ctx.compact()` 静默降级；D2 仍需用户最终确认。任务组 5 的 supervisor 已扩展到自动 compact 和任务续跑。
- **验收标准**：
  - 员工可以调用 `rteam delegate/consult` 并拿到结果；
  - 员工可以 `compact_self`，在安全点创建新代，且不会破坏同一个员工的并发任务；
  - 默认无法 `compact_other` 或管理其他员工；
  - 员工无法通过 `write`/`edit` 修改 `.rteam`；
  - 员工工具在严格 `--tools` 下行为符合配置。

---

### ✅ 任务组 5：代际转生与自动续跑

- **难度评级**：⭐⭐⭐ [困难]
- **状态**：已完成（2026-11）。
- **目标**：实现“每个 compact 事件创建一代 + 安全点立即转生”，包括非交互任务续跑和交互 TUI 重启。
- **具体行动项**：
  - [x] 实现 B2 generation 文件构造器（任务组 3 提前完成）：
    - 读取旧 session active branch，找到最新 compaction；
    - 保留 `firstKeptEntryId` 到 compaction 之间的消息，跳过 label/session_info/system；
    - 写入新 header + 保留消息 + compaction（删除旧 `systemMessage`）；
    - `firstKeptEntryId` 指向新文件中实际保留的第一条；retain-none 时指向 compaction 自身；
    - 保留 compaction 之后的条目；
    - 原子写入 `sessions/gen-XXXX.jsonl`，禁止覆盖已有代；
    - 用 `SessionManager.open` 或 pi 实际打开校验。
  - [x] 实现代际元数据更新（任务组 3 提前完成）：
    - 旧代标记 archived；
    - 新代加入 generations 列表；
    - current pointer 原子更新；
    - 失败时回滚，不丢失旧代。
  - [x] 实现非交互 RPC supervisor 代际切换：
    - 监听 `compaction_end`；
    - 判断 `willRetry` / `agent_end` 是否已出现；
    - 在安全点结束当前 RPC 子进程（必要时 `abort` + 关闭 stdin）；
    - 创建新代；
    - 以“session 已 compact，继续原任务”重新 prompt；
    - 合并最终结果，调用方仍只看到一次 delegate 返回；
    - 每个 compact 事件都创建一代；设置最大代数/最大重启次数。
  - [x] 实现交互 chat 代际切换：
    - 扩展在 `session_compact` 后的最近安全点写 handoff；
    - 请求进程退出；
    - `rteam chat` 检测 handoff，创建新代并自动重启 TUI；
    - 每个 compact 事件一代；支持多次重启；
    - 终端状态正确恢复。
  - [x] 处理自动 compact：
    - 默认关闭；
    - 员工配置可开启；
    - 开启后仍走同一安全点转生路径。
  - [x] 处理 overflow recovery 触发的 compact：
    - 探查确认关闭自动 compact 后 `length`/overflow 不触发 compaction；
    - 将其作为失败返回，或在员工开启自动 compact 时走转生路径。
  - [x] 实现崩溃恢复：
    - 半写的 generation 文件不生效；
    - current pointer 指向缺失文件时回退到上一代并报错；
    - stale lock 自动清理。
  - [x] 集成测试：模拟 compact 事件 → 新代创建 → 任务续跑/聊天重启。
- **实现位置（2026-11）**：
  - `src/runtime.ts`：`runSupervisedPrompt`、delegate 代际循环、usage 合并、compact request 与自动 compact 的边界处理；
  - `src/rpc.ts`：`resultSince` 供安全点中断后构造 partial run result；
  - `src/agent-extension.ts`：自动 compaction handoff、`continueWith`、`ctx.abort` 防止连续 compaction 竞态；
  - `src/chat.ts`：读取 handoff、创建新代、把 continuation prompt 作为下一次 TUI 的初始消息；
  - `src/employee.ts`：current generation 缺失时回退并原子修复 pointer；
  - `src/handoff.ts`：`continueWith` 字段；
  - `src/cli.ts`：`delegate --max-generations`。
- **验证**：
  - `npm test` 79 项通过；`npm run typecheck` 通过；`npm run build` 通过。
  - fake-pi 集成覆盖：mid-run compaction → gen2 + continuation；post-run compaction → gen2；overflow `willRetry` → safe-point restart；最大重启上限；TUI 自动 compaction handoff 与 continuation。
  - 真实 pi 1.7.0 + `deepseek/deepseek-flash`：auto compaction 的 RPC delegate 从 gen1 生成 gen2（mid-run），最终 run 的 post-run compaction 生成 gen3；单次 delegate `restarts=1`、最终只返回一次答复。
  - 真实 TUI + `deepseek/deepseek-flash`：`rteam chat` 在一次会话中连续经历 gen3 → gen4 → gen5，每次自动 compaction 都创建一个新代，重启后 continuation prompt 继续任务，`/quit` exit 0。
  - current pointer 缺失测试：删除 gen2 文件后 `loadEmployee` 回退到 gen1，写入 warning 与 `runtime.lastError`，旧代文件保留。
- **说明**：mid-run compaction 在 `compaction_end` 安全点 abort 当前 run，B2 建新代，再用 continuation prompt 重启；post-run compaction 在 `compaction_end` 先捕获已完成的最终答复，再 abort、建代并返回，不重启、不重复答复。TUI 自动 compaction 在 extension 的 `session_compact` 事件写 handoff，并调用 `ctx.abort()` 阻止同一 run 内继续产生多个 compaction；`rteam chat` 根据 handoff 建代并传入 continuation prompt。D2 仍未由用户显式确认，但实现沿用任务组 4 的推荐路径。
- **已知边界**：若同一个 RPC stdout chunk 中已经排队了多个成功的 post-run compaction 事件，supervisor 观察到第一个时只能基于最新 compaction 提交一个新代；真实 pi 的 post-run compaction 是串行且耗时的，正常路径不会触发该竞态。mid-run 路径按每个事件重启。该边界记录在任务组 5 报告中。

- **验收标准**：
  - 每个实际 compact 事件都产生一个新 session 文件，旧文件保留；
  - 新代上下文正确，能继续原任务；
  - 调用方不会收到重复的两次最终答复；
  - 崩溃或中断不会丢失旧代或破坏 current pointer；
  - 连续 compact 不会无限重启（有上限和明确错误）。

### ✅ 任务组 6：文档、示例与验收

- **难度评级**：⭐ [简单]
- **状态**：已完成（2026-11）。
- **目标**：让用户能安装、理解和使用 rteam，并完成端到端验收。
- **具体行动项**：
  - [x] README：
    - 安装/构建/链接 `rteam` 命令；
    - 要求 pi >= 1.7.0；
    - `.rteam` 目录结构；
    - 员工 profile = pi agentDir 的说明；
    - 所有 CLI 命令和示例；
    - 权限模型和默认值；
    - 严格 `--tools` allowlist 的配置方法；
    - `-na` / `.pi` 隔离、工作区 `AGENTS.md` 可见的说明；
    - compact/代际/缓存行为；每个 compact 一代；
    - RPC 非交互执行、RPC abort 取消；
    - 已知限制：
      - `.rteam` 的 `bash` 保护边界；
      - `auth.json` 软链接导致员工可读取凭据；
      - 多员工并发刷新 OAuth token 的竞争；
      - Windows symlink 权限/回退方案；
      - provider 缓存 TTL；
      - 连续 compact 多次重启的行为。
  - [x] 示例员工配置：保持职责中立，只展示“如何配置 AGENTS/模型/工具/技能”，不暗示固定岗位分工。
  - [x] 端到端验收清单：
    - `rteam init`
    - `rteam recruit`
    - `rteam chat`
    - `rteam delegate`
    - `rteam consult`
    - `rteam compact` → 新代
    - 员工自 compact / 员工互 compact 权限
    - 每个 compact 事件创建一代
    - 并发 delegate/chat 的 FIFO 行为
    - 咨询不污染 session
    - 严格工具 allowlist 生效
  - [x] 构建与测试脚本；确保 `rteam` 可执行文件在 PATH 中可用。
  - [x] 在计划/README 中记录任务组 1 的残余验证结果。
- **实现位置（2026-11）**：
  - `README.md`：完整安装、目录、命令、权限、工具、隔离、RPC、compact、缓存和限制文档；
  - `examples/neutral-employee/`：中性 `AGENTS.md`、`settings.json`、示例技能；
  - `examples/README.md`：模型、工具、技能、权限配置示例；
  - `docs/acceptance.md`：端到端验收清单、真实模型记录和任务组 1 残余验证；
  - `scripts/acceptance.sh` + `package.json` 的 `npm run acceptance`：确定性 fake-pi 验收；
  - `src/cli.ts` + `test/cli.test.ts`：修复并测试通过 npm link/symlink 启动 CLI 的入口识别。
- **验证**：
  - `npm test` 80 项通过；`npm run typecheck`、`npm run build`、`npm run acceptance` 通过。
  - `npm link` 后 `rteam --help` 在 PATH 中可用；symlink 入口有回归测试。
  - 真实 pi 1.7.0 + `deepseek/deepseek-flash` 完成 RPC `compact_self`（generation 1 → 2，`compactSelf:true`）、consult 快照哈希不变、真实扩展 UI confirm 自动取消、临时目录清理。
  - 任务组 5 已记录真实 TUI gen3 → gen4 → gen5、RPC supervisor gen1 → gen3。
- **说明**：示例不预设岗位/层级；已知限制包括 bash 保护边界、凭据可读、OAuth 竞争、Windows symlink、provider cache TTL、连续 compact 重启、RPC task-boundary compact 等。
- **验收标准**：
  - 新用户按 README 可以从零创建公司并跑通完整流程；
  - 文档明确说明“插件不预设职责”；
  - 所有宏观决策和已知限制在文档中可追溯。

---

## 5. 建议执行顺序

1. **任务组 1（探查）**：已完成，报告已确认。残余验证项在任务组 3/4/5 开始前完成。
2. **任务组 2（核心数据模型）**：现在可以开始。
3. **任务组 3（CLI 与 RPC 运行器）** 与 **任务组 4（员工扩展）** 可以并行，但共享核心库接口需先冻结。
4. **任务组 5（代际转生）**：依赖任务组 1 的结论和任务组 3/4 的运行器。
5. **任务组 6（文档与验收）**：最后执行，但 README 可在任务组 3 后开始起草。

---

## 6. 关键风险摘要

| 风险 | 影响 | 应对 |
|---|---|---|
| RPC 模式下 `compact_self` 的安全点调度不符合预期 | 员工无法在 RPC 任务中自 compact | 任务组 1 残余验证；失败则按第 3 节汇报，不静默改回 JSON |
| 每个 compact 事件一代导致 TUI/RPC 多次重启 | 任务被截断/无限重启 | 设置最大代数/重启次数；wrapper 自动续跑；测试连续 compact |
| 严格 `--tools` 排除 `rteam` 或员工扩展工具 | 员工无法使用协作工具 | 核心模块强制加入 `rteam`；员工扩展工具显式配置；诊断未知工具 |
| B2 代际文件不符合 pi session 格式 | 新代无法打开或上下文错误 | 任务组 1.3 已验证；实现后仍用 `SessionManager`/真实 pi 打开校验 |
| auth/models 软链接导致凭据可读 | 员工可读取全局凭据 | v1 文档说明；不复制明文；后续凭据代理/OS 隔离 |
| `.rteam` 被员工 bash 修改 | 公司数据损坏 | `write`/`edit` realpath 保护；文档说明 bash 限制 |
| 并发锁不公平或 stale lock | 任务排队混乱/永久阻塞 | 任务组 1.5 原型已验证；实现超时与恢复 |
| RPC 扩展 UI 请求挂起 | 任务永久卡住 | 自动回 `cancelled:true`；记录 warning；测试 |
| 工作区 `AGENTS.md` 影响员工行为 | 员工看到项目级指令，可能与公司配置冲突 | v1 接受并文档说明；未来可用 `--no-context-files` + 显式注入 |
