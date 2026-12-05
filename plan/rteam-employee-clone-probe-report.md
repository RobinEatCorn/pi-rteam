# rteam 员工克隆现状探查报告

> 状态：只读调查，未实现、未 commit、未修改 `.rteam/` 或 `../pi`。
> 工作区：`/mnt/d/Project/ByTime/D-2026Q1/7-pi-coding-agent/rteam`
> 任务描述基线：HEAD `993cd2f`；**实际工作树 HEAD 为 `a46d8bc`**（`feat: allow manage employees to write company files`），两者不一致，以实际工作树为准。
> pi：`1.7.0`
> 临时实验：`/tmp/rteam-clone-probe/`（`rteam init` + `rteam recruit`，未启动 TUI）

---

## 1. 新建员工目录的真实构成

### 1.1 实验命令与结果

在 `/tmp/rteam-clone-probe` 执行：

```text
rteam init
rteam recruit alice --description 'Alice source' \
  --model deepseek/deepseek-flash --thinking medium \
  --permission delegate=true --permission consult=true \
  --global-agent-dir /tmp/rteam-clone-probe/global --json
```

生成的员工目录（`find` 结果）：

```text
.rteam/
  company.json                                 600
  employees/
    alice/                                    755
      employee.json                           600
      settings.json                           600
      AGENTS.md                               600
      auth.json -> /tmp/.../global/auth.json  symlink
      models.json -> /tmp/.../global/models.json symlink
      sessions/
        gen-0001.jsonl                        600
      skills/
        .gitkeep                              600
      extensions/
        .gitkeep                              600
        rteam-agent.ts                        600
  locks/.company/queue/                       （company 锁惰性创建）
```

`employee.json` 实际内容（节选结构，完整字段如下）：

```json
{
  "schemaVersion": 1,
  "name": "alice",
  "description": "Alice source",
  "createdAt": "…",
  "updatedAt": "…",
  "active": true,
  "generation": {
    "current": 1,
    "currentFile": "sessions/gen-0001.jsonl",
    "generations": [{ "index": 1, "file": "sessions/gen-0001.jsonl", "status": "current", "reason": "initial", "parentFile": null, "compactionId": null }]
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
  "runtime": { "lastActiveAt": null }
}
```

`settings.json`：

```json
{
  "defaultTools": ["read", "bash", "edit", "write", "codemode"],
  "compaction": { "enabled": false },
  "defaultProvider": "deepseek",
  "defaultModel": "deepseek-flash",
  "defaultThinkingLevel": "medium"
}
```

`AGENTS.md` 是 `renderAgentsMd("alice")` 的生成模板，包含员工名、agentDir 说明和 `.rteam/` 写保护说明。`extensions/rteam-agent.ts` 的首行是 `// @rteam-generated`，并嵌入 `employee`、`workspaceRoot`、`companyDir`、`employeeDir` 四个身份字段。

### 1.2 实际老员工的额外文件

工作区现有员工并非只有 recruit 生成的固定文件。例如：

```text
.rteam/employees/planner/
  AGENTS.md
  employee.json
  settings.json
  auth.json -> ~/.pi/agent/auth.json
  models.json -> ~/.pi/agent/models.json
  models-store.json
  trust.json
  bin/fd
  bin/rg
  sessions/gen-0001.jsonl ... gen-0005.jsonl
  skills/manager/SKILL.md
  skills/macro-iterative-planner/SKILL.md
  extensions/rteam-agent.ts

.rteam/employees/engineer/
  ...
  models-store.json
  pi-web-access/last-seen-version.json
```

这些文件说明“员工目录”同时包含三类内容：rteam 生成的身份/元数据、pi 运行时缓存、以及 operator/员工自行安装的 profile 资源。克隆不能简单 `cp -a` 整个目录。

### 1.3 分类

| 条目 | 性质 | 默认克隆建议 |
|---|---|---|
| `employee.json` | rteam 身份/权威元数据；含名字、generation 指针 | **不复制字节**，重新生成新名字、新 generation、新时间戳 |
| `settings.json` | 行为配置 + 可能含 pi 全局/运行时键 | **复制行为配置并过滤/改写 host 相关键**，见 §3 |
| `AGENTS.md` | operator 可编辑的员工指令 | 默认：生成模板则重生成；自定义内容按 §3 决定复制/警告 |
| `extensions/rteam-agent.ts` | 生成 wrapper，嵌入身份和绝对路径 | **必须重新生成**；自定义版本默认拒绝 |
| `extensions/*.ts`（其他） | 自定义扩展/插件 | 可选复制；需白名单和警告 |
| `skills/` | 员工技能；可能含绝对路径/旧名字 | 复制技能目录（支持文件一并复制），空目录可接受 |
| `sessions/` | 历史 generation；含消息、成本、父路径 | **排除**，只创建新的 `sessions/gen-0001.jsonl` header |
| `sessions/handoff.json` | 临时 chat 交接 | **排除** |
| `sessions/compact-request.json` | 临时 compact 请求 | **排除** |
| `auth.json` / `models.json` | operator 凭据/模型配置 symlink | **不复制字节**；按 `recruit` 规则重新链接 `globalAgentDir` |
| `bin/` | pi 下载的 fd/rg 缓存，平台相关 | 默认排除；可显式选择复制，不推荐 symlink |
| `models-store.json` | pi 模型缓存 | 排除，让 pi 重新生成 |
| `trust.json` | 项目信任决策，worker 不应继承 | 排除；信任由 operator 全局 store 决定 |
| `pi-web-access/`、`web-search-cache/` | 插件缓存/状态 | 排除 |
| `keybindings.json`、`themes/`、`prompts/`、`SYSTEM.md` 等 | 可选 profile 资源 | 默认只复制白名单；额外资源显式 opt-in |
| `locks/`、`runtime/chat/` | company 级锁和 chat overlay | 不属于员工目录，不复制 |

---

## 2. 可复用 API 与 clone 的构造方式

### 2.1 API 盘点

| API/位置 | 能力 | 对 clone 的价值/限制 |
|---|---|---|
| `recruitEmployee`（`src/scaffold.ts:407-505`） | 创建目录、`sessions/`、`skills/`、`extensions/`、生成 wrapper、初始 generation、`AGENTS.md`、`settings.json`、`employee.json`，链接 auth/models，失败时删除新目录 | **应作为 clone 的基座**；但它不接受“复制任意额外文件”或“从既有员工派生”的参数，需要 clone 适配层 |
| `recruitEmployeeLocked`（`src/management.ts:100-116`） | 只获取 **company 锁** 后调用 recruit | 不能直接用于 clone 的 source lock 需求；且若先拿 source 锁再拿 company 锁会违反锁顺序 |
| `buildInitialSettings` / `buildPermissions` / `buildTools`（`src/scaffold.ts:209-224`） | 把输入合并为 settings/permissions/tools，并做 tool allowlist 校验 | 可复用为 clone 的输入构造和校验 |
| `ensureRteamAgentExtension`（`src/scaffold.ts:106-122`） | 按新 identity 生成/刷新 wrapper；自定义文件不覆盖 | clone 应传新员工 identity |
| `isGeneratedAgentExtension`（`src/scaffold.ts:96-104`） | 判断 wrapper 是否 rteam 生成 | 可直接用于“自定义 wrapper 拒绝”判断 |
| `createInitialGeneration`（`src/generation.ts:150-180`） | 创建空 `sessions/gen-0001.jsonl` v3 header | clone 的唯一 session 生成入口；不要复制 source sessions |
| `installSkillFromDir`（`src/scaffold.ts:357-386`） | 通过临时目录 + rename 复制技能目录，保留 `SKILL.md` 和支持文件 | 可用于复制非空 `skills/<name>/`；空 skills 不应报错 |
| `linkOrCopyResource`（`src/scaffold.ts:254-343`，私有） | auth/models 优先 symlink，失败时 copy（有明文凭据警告） | recruit 内部已使用；clone 应复用 recruit 而不是复制 source 的凭据 |
| `loadEmployee`（`src/employee.ts:350-390`） | 读 metadata/settings/generation，**缺 current generation 时会修复并写 `employee.json`**（`recoverCurrentGeneration`，`:287-348`） | clone 读取 source 时要小心：它可能修改 source；建议用只读函数或在锁内接受修复 |
| `readEmployeeMetadata`（`src/employee.ts:258-266`） | 只读校验 metadata | clone source 的推荐读取入口 |
| `readEmployeeSettings`（`src/scaffold.ts`） | 只读 settings object | clone source settings 的推荐入口 |
| `readAgentsFile` / `readAgentsFileOrThrow`（`src/employee.ts`） | 读取 `AGENTS.md` | 用于 AGENTS 决策 |
| `writeEmployee` | **不存在** | 不能依赖；使用 `writeJsonAtomicSync` / `writeFileAtomicSync` 或 recruit/update |
| `updateEmployee`（`src/operations.ts:124-250`） | 修改已有员工的 description/权限/tools/settings/AGENTS/skills | 不能用于 clone：它不会复制 source，也不创建新 generation |
| `renameEmployee`（`src/rename.ts:63-130`） | 目录移动 + metadata/wrapper 重写 + 回滚；自定义 wrapper 拒绝 | 可借鉴其“拒绝自定义 extension + rollback + company/source lock”模式，但 clone 不做移动，且要排除 sessions |

### 2.2 推荐构造路径

**推荐：以 `recruitEmployee` 为基座，不做原始目录复制。**

1. 在 company 锁内校验 source/new；source 必须存在、active、`source !== new`，new 不存在。
2. 获取 source 员工锁（推荐 `tryAcquire`，见 §5），读取 source 的 metadata/settings/AGENTS/extension 状态。
3. 若 `rteam-agent.ts` 是自定义文件，默认失败（`EMPLOYEE_EXTENSION_CUSTOM`）；缺失或 generated 则继续。
4. 构造 `RecruitEmployeeInput`：
   - `name: newName`
   - `description: source.description`（可覆盖）
   - `permissions: source.permissions`（是否保留 `manage` 见 Q）
   - `tools: source.tools`
   - `settings: filteredSourceSettings`（见 §3）
   - `agentsMd: chosenAgents`（见 §3）
   - `skills: source skills directories`（通过 `installSkillFromDir` 或 clone 复制层）
5. 调用 `recruitEmployee` 创建新目录；它负责 auth/models links、初始 generation、generated wrapper、默认 metadata。
6. 在 clone 专属 copy 层复制白名单资源：非 generated 的 `extensions/*`、可选 `bin`、可选 profile extras；写入/校验新 `employee.json` 的 tools/extensions 一致性。
7. 失败时删除新目录（或发布前删除 staging 目录）；source 不受影响。

### 2.3 为什么不能直接 `cp -a`

- 会复制 source `sessions/`（历史、成本、parent paths、敏感任务内容）。
- 会复制 `employee.json` 中的 `name`、generation array/current 指针，导致新员工指向旧 generation。
- 会复制 `extensions/rteam-agent.ts` 中的 source identity，启动后可能重新创建/指向 source 目录。
- 会复制 `auth.json`/`models.json`（可能是凭据副本）、`trust.json`、`bin/`、`models-store.json`、`pi-web-access/` 等缓存或安全敏感内容。
- 会复制 `.rteam` 外的 symlink、旧锁/overlay 引用和绝对路径。
- 目录复制绕过了 `computeToolAllowlist`、`validateEmployeeMetadata`、wrapper 生成和初始 generation 校验。

---

## 3. 复制 / 排除 / 转换边界

### 3.1 默认语义表

| 内容 | 默认 | 转换/排除规则 |
|---|---|---|
| `description` | 复制 | 可用 `--description` 覆盖；空值保持空 |
| `permissions` | 复制 | 建议保留 source 的权限；`manage=true` 需要提示（Q2）；可用 `--permission` 覆盖 |
| `tools` | 复制 | 保留 `allow/deny/extensions`；复制自定义 extensions 后校验 tool names；`rteam` 仍强制存在 |
| `settings` | 复制行为配置 | 保留 `defaultTools`、`compaction`、`defaultProvider`、`defaultModel`、`defaultThinkingLevel` 及安全的 custom keys；过滤/警告 host/runtime keys（见 3.2） |
| `AGENTS.md` | 条件复制/重生成 | 与 `renderAgentsMd(source)` 完全一致时生成新名字模板；自定义内容复制字节并警告旧名字/旧路径（Q1） |
| `skills/**` | 复制 | 保留 `SKILL.md` 和支持文件；空 skills 允许；对 symlink 做 containment 检查 |
| `extensions/rteam-agent.ts` | 重新生成 | 不复制 source wrapper；新 identity/新路径 |
| `extensions/*`（其他） | 可选复制 | 默认不复制；白名单/`--copy-extension` opt-in，复制后警告可能含旧身份/绝对路径 |
| `sessions/**` | 排除 | 新建 `gen-0001.jsonl`，新 session id/timestamp/cwd；不复制历史/handoff/compact request |
| `auth.json`/`models.json` | 重新链接 | 通过 `globalAgentDir` 创建 symlink；不复制 source 文件；缺失只警告 |
| `bin/` | 排除（默认） | `--copy-bin` 可选；仅普通文件，平台相关；不建立共享 symlink |
| `models-store.json` | 排除 | pi 缓存，重新生成 |
| `trust.json` | 排除 | 项目信任来自 operator 全局 store；不继承 source 决策 |
| `pi-web-access/**`、web/npm/git cache | 排除 | 插件/网络/安装缓存 |
| `keybindings.json`、`themes/**`、`prompts/**`、`SYSTEM.md` 等 | 默认排除，显式 opt-in | 可复制但需白名单；路径/旧名字要检查 |
| 未知 top-level 文件/目录 | 默认排除 | `--copy-extra <name>` 显式 opt-in；拒绝绝对路径/越界 symlink |

### 3.2 settings 的转换细节

`recruitEmployee` 的 `buildInitialSettings` 会以默认 settings 为底，合并 `model`、`thinking`、`input.settings`（`src/scaffold.ts:209-213`）。因此可以直接把筛选后的 source settings 传入，但建议：

- **保留**：`defaultTools`、`compaction`、`defaultProvider`、`defaultModel`、`defaultThinkingLevel`、以及 operator 自定义的纯行为键。
- **过滤**：`lastChangelogVersion`（pi 运行/升级状态）、`sessionDir`、`defaultProjectTrust` 等项目/全局运行键；来源见 `src/chat-presentation.ts:54-55` 对这些 key 的分类。
- **处理路径键**：`themes`、`skills`、`extensions`、`prompts`、`packages` 若包含 source employee 或 source workspace 的绝对路径，应重写到新员工/保留原全局路径需提示；不能静默把旧路径带入 clone。
- **不要复制** `auth/models` 的凭据内容；只使用 `globalAgentDir` 链接。

### 3.3 AGENTS 的推荐默认

`renderAgentsMd(name)`（`src/scaffold.ts:139-160`）是生成模板，包含员工名和 `.rteam/` 说明。推荐：

1. 如果 source `AGENTS.md` 与 `renderAgentsMd(source)` **逐字节一致**，clone 自动使用 `renderAgentsMd(new)`，避免旧名字。
2. 如果 source `AGENTS.md` 是自定义内容，默认**逐字复制**并给出 warning：检测 source 名字、source employeeDir、绝对路径；不自动替换，因为可能破坏命令/代码/技能引用。
3. 提供 `--agents <file>` 覆盖和/或 `--regenerate-agents`，让 operator 明确选择。
4. 若自定义 AGENTS 出现旧名字，clone 仍继续但 warning 必须出现在 CLI stderr/JSON warnings 中。

---

## 4. 特殊文件处理

### 4.1 `extensions/rteam-agent.ts`

- generated marker 存在：clone 用 `ensureRteamAgentExtension` / recruit 重新生成新 identity（`src/scaffold.ts:83-122`）。
- 文件缺失：`isGeneratedAgentExtension` 视为 true，clone 生成新 wrapper；不应拒绝。
- 自定义（无 marker）：**推荐默认拒绝**，复用 `EMPLOYEE_EXTENSION_CUSTOM` 和 rename 的提示逻辑（`src/rename.ts:89-100`）。原因是文件嵌入旧 `employee`/`employeeDir`，原样复制会在 clone 中指向 source，或在后续 compact/handoff 中产生 source 目录。
- 若用户确实要自定义扩展，建议 `--copy-extension`/`--custom-extension` 只复制**非 wrapper** 的扩展文件，并要求用户提供新的 wrapper 或显式确认；不要静默复制自定义 wrapper。

### 4.2 缺失 generated extension

- 视为可生成；不要因为 source 没有 `extensions/rteam-agent.ts` 拒绝 clone。
- 新 profile 必须生成 wrapper；否则 chat/RPC 不会加载 rteam 工具。

### 4.3 空 skills

- 允许；recruit 会创建 `skills/.gitkeep`。不要因 source 只有 `.gitkeep` 而报错。
- 有技能时复制每个含 `SKILL.md` 的目录；空目录/临时文件/`.tmp-*` 应忽略或清理。
- 保留支持文件；**不要**自动改写技能里的路径/旧名字，只产生 warning。

### 4.4 额外文件

建议默认白名单，而不是“复制所有不认识的文件”：

- 默认复制：`AGENTS.md`、`settings.json`、`skills/**`、非 generated 的 `extensions/**`（若允许）、可选 `keybindings.json`/`themes/**`。
- 默认排除：`sessions/**`、`bin/**`、`models-store.json`、`trust.json`、`pi-web-access/**`、缓存目录、`handoff.json`、`compact-request.json`。
- 未知 top-level：`--copy-extra <name>`（可重复）显式加入；复制前做 `realpath` containment，拒绝指向员工目录外的 symlink。
- 所有文件复制使用 `cpSync`/原子写，不复制 mode 777 或特殊设备；建议普通文件 0600、目录 0755。

### 4.5 auth/models symlink

- clone 应接受 `--global-agent-dir`，用 recruit 的 `linkOrCopyResource` 逻辑重新创建 auth/models symlink。
- 不复制 source 的 `auth.json`/`models.json` 字节；即使 source 是普通文件也不继承。
- source 的 symlink target 与 `globalAgentDir` 不同：默认使用 `globalAgentDir`，并在 warnings 中说明未保留 source 自定义 target；不要静默指向 source 的内部路径。
- symlink 不可用时 recruit 会复制明文凭据并 warning（`src/scaffold.ts:318-328`）；clone 应保留此警告，不能吞掉。

---

## 5. 锁、一致性与失败回滚

### 5.1 推荐锁策略

**推荐：company 锁 + source employee `tryAcquire`（非阻塞），锁顺序 company -> employee。**

理由：

- `management.ts` 明确规定所有管理路径锁顺序 company -> employee（`src/management.ts:72-94`）；clone 是管理写操作，必须遵守，避免与 rename/fire/update 死锁。
- `renameEmployeeLocked` 已采用 company lock + source `tryAcquire`，busy/queued 立即 `EMPLOYEE_BUSY`（`src/management.ts:201-235`）；clone 应复用同一策略。
- source 的 `delegate`/`chat`/`compact` 只持有 employee 锁（`src/runtime.ts:307-324`、`src/chat.ts:347-355`）；clone 若等待 source 完成，可能长时间阻塞管理；`tryAcquire` 更符合“只读快照”语义。
- queued delegation：`tryAcquire` 会看到 queue ticket，返回 undefined，因此直接 `EMPLOYEE_BUSY`，不需要猜测锁状态。
- source `inactive`：`loadEmployee`/`readEmployeeMetadata` 检查 `metadata.active`；推荐 clone 默认拒绝 `EMPLOYEE_INACTIVE`（与 chat 的 inactive 行为一致）。

**不推荐只拿 company 锁**：source 可能在复制期间被 delegate/compact/update 修改，尤其是 AGENTS/settings/extensions；虽然 clone 只读，但会得到不一致的混合快照。

**不推荐先 employee 再 company**：与 rename/fire/update 的 company -> employee 顺序相反，有死锁风险。

### 5.2 并发场景

| source 状态 | 结果/建议 |
|---|---|
| idle | 获取 company + source 锁，执行 clone |
| 正在 delegate/chat/compact | source `tryAcquire` 失败，`EMPLOYEE_BUSY`（提示等待） |
| queued 等待锁 | `tryAcquire` 看到 queue，失败，`EMPLOYEE_BUSY` |
| inactive | 默认 `EMPLOYEE_INACTIVE`；若要允许，需显式 `--allow-inactive` 并确认“复活”语义（Q5） |
| 正在 rename/fire/recruit/update | company 锁串行；clone 等 company 锁；拿到后重新读 source，若已改名/删除则 `EMPLOYEE_NOT_FOUND` 或按新名 |
| new 名字冲突 | 在 company 锁内检查 `existsSync`，`EMPLOYEE_ALREADY_EXISTS` |
| invalid source/new | `EMPLOYEE_NOT_FOUND` / `INVALID_NAME` / `INVALID_INPUT`（source === new） |

### 5.3 原子性与回滚

推荐使用 staging 目录：

1. company + source 锁获取；
2. 在 `.rteam/employees/.clone-<random>/`（点目录不会被 `listEmployeeNames` 当作员工）构建完整 profile；
3. 校验新 `employee.json`、生成的 wrapper、settings/tools allowlist、session header；
4. 最后 `renameSync(staging, employees/<new>)`；
5. 失败删除 staging；source 不变；
6. 释放 source/company 锁。

现成 `recruitEmployee` 直接写最终目录，只能在失败时删除最终目录（`src/scaffold.ts:488-495`）；若之后复制 extras 失败，需要外层清理，仍存在短暂可见的部分 profile。若实现不引入 staging，至少必须在 clone 外层捕获所有错误并 `rmSync(newDir)`，且不能留下 `employee.json` 指针/新锁。建议在计划中明确采用 staging。

### 5.4 错误码

复用现有 `RteamErrorCode`（`src/errors.ts:4-41`）：

- `INVALID_NAME`：source/new 名字不合法。
- `INVALID_INPUT`：source === new、target 数组、source 缺失/空参数。
- `EMPLOYEE_NOT_FOUND`：source 不存在。
- `EMPLOYEE_ALREADY_EXISTS`：new 已存在。
- `EMPLOYEE_BUSY`：source 正在运行或排队。
- `EMPLOYEE_INACTIVE`：source inactive（默认）。
- `EMPLOYEE_EXTENSION_CUSTOM`：自定义 wrapper。
- `INVALID_SETTINGS`：复制出的 settings/tool allowlist 不合法。
- `LOCK_TIMEOUT`：company/source 锁超时（默认 30s，CLI `--lock-timeout`）。
- `PERMISSION_DENIED`：agent action 调用者无 `manage`。

无需新增错误码，除非要区分“自定义 companion extension”与 wrapper。

---

## 6. CLI / agent API 形态

### 6.1 CLI

最小形态：

```text
rteam clone <source> <new> [--json]
```

推荐完整选项（与 recruit/rename 保持一致）：

```text
rteam clone <source> <new> \
  [--description <text>] \
  [--permission <name=true>] \
  [--agents <file> | --regenerate-agents] \
  [--copy-extension <name>] \
  [--copy-extra <name>] \
  [--copy-bin] \
  [--global-agent-dir <dir>] \
  [--lock-timeout <seconds>] \
  [--json]
```

校验：

- 必须恰好 2 个 positional：source/new；多/少参数都是 `UsageError`（CLI 退出 2）。
- `source` 与 `new` 都用 `validateEmployeeName`（`src/names.ts:7-21`）。
- source === new → `INVALID_INPUT`（参考 rename `src/rename.ts:70-73`）。
- new 已存在 → `EMPLOYEE_ALREADY_EXISTS`；source 不存在 → `EMPLOYEE_NOT_FOUND`。
- `--json` 输出 clone result；非 JSON 输出新员工目录、session、source、warnings。
- `--lock-timeout` 与 recruit/rename 一样调用 `parseManagementLockTimeout`；默认 30s。
- 帮助文本加入 HELP command list（`src/cli.ts:1059-1077`）和 usage 常量。

建议的 JSON 结果：

```text
{
  source: string,
  name: string,
  employeeDir: string,
  sessionFile: string,
  resources: ResourceLinkResult[],
  warnings: Diagnostic[],
  copied: string[],
  excluded: string[]
}
```

### 6.2 agent action

建议：

```json
{ "action": "clone", "target": "<source>", "name": "<new>" }
```

- 在 `ACTIONS` 中加入 `"clone"`（`src/agent-extension.ts:193-204`），`RTEAM_TOOL_SCHEMA.action.enum` 同步。
- `assertPermission(caller, "manage")`（与 recruit/update/rename/fire 一致，`src/agent-extension.ts:957-957`、`:1003-1003`、`:1053-1054`）。
- `target` 必须恰好一个；数组应拒绝（`oneTargetOf` 已有逻辑，`src/agent-extension.ts:309-317`）。
- `name` 作为新员工名，必填；空/非法 → `INVALID_INPUT`/`INVALID_NAME`。
- **推荐禁止 clone self**（`target === identity.employee` → `INVALID_INPUT`），与 rename 的 self 拒绝一致（`src/agent-extension.ts:1061-1063`）；即使理论可行，调用者自身通常正持有 employee 锁，实际必然 `EMPLOYEE_BUSY`，显式拒绝更能给出清晰提示。
- `manage` 调用者可 clone manage 员工；默认复制权限需要 warning（见 Q2）。
- agent action 不涉及 delegate progress；不应调用 progress UI（`progress` 只对 delegate 创建）。

### 6.3 参数一致性

| 场景 | 现有参考 | clone 建议 |
|---|---|---|
| 两个名字校验 | rename `validateEmployeeName` | 一致 |
| source === dest | rename `INVALID_INPUT` | 一致 |
| 冲突 | recruit/rename `EMPLOYEE_ALREADY_EXISTS` | 一致 |
| 锁超时 | management `--lock-timeout` | 一致 |
| 自定义 wrapper | rename `EMPLOYEE_EXTENSION_CUSTOM` | 一致 |
| 管理权限 | recruit/update/rename `manage` | 一致 |
| CLI `--json` | global `parseCommand` | 一致 |
| agent target/name | rename 用 target + name | clone 复用 target(source) + name(new) |

---

## 7. 测试矩阵

当前仓库静态计数为 **317 tests**（`grep -R '^test(' test/*.test.ts`）；本调查未实现代码，未跑全量。建议新增：

| 测试文件/类别 | 必测点 |
|---|---|
| `test/clone.test.ts` | 基本 profile 文件集合；`employee.json` name/description/active/timestamps/generation=1；新 session 只有 header；source sessions 不出现 |
| `test/clone.test.ts` | source 目录 hash 前后不变（尤其 `loadEmployee` 不触发 repair/write） |
| `test/clone.test.ts` | settings 保留 model/thinking/defaultTools/compaction；过滤 `lastChangelogVersion`/sessionDir/trust；路径键处理 |
| `test/clone.test.ts` | permissions/tools 逐字段复制；`manage` warning/override；tool allowlist 校验 |
| `test/clone.test.ts` | AGENTS：生成模板重生成；自定义内容逐字复制 + warning；`--agents` 覆盖 |
| `test/clone.test.ts` | skills：空 skills、含支持文件、非法目录、symlink containment |
| `test/clone.test.ts` | generated `rteam-agent.ts` 身份替换；缺失时生成；自定义 wrapper 拒绝 |
| `test/clone.test.ts` | 其他 custom extension 的 opt-in/拒绝、复制后 tool config 一致 |
| `test/clone.test.ts` | auth/models 新 symlink 指向 globalAgentDir；source copy 不复制；缺失警告 |
| `test/clone.test.ts` | `bin`/`models-store`/`trust`/`pi-web-access`/未知文件默认排除；显式 opt-in |
| `test/clone.test.ts` | source busy/queued → `EMPLOYEE_BUSY`；inactive → `EMPLOYEE_INACTIVE`；source 不存在 |
| `test/clone.test.ts` | new 冲突、source===new、非法名字；错误后无新目录 |
| `test/clone.test.ts` | 复制失败/rollback：staging 清理，source 不变，不留下 employee.json/lock |
| `test/cli-clone.test.ts` | help、缺少/多余 positional、`--json` 形状、`--lock-timeout`、错误退出码 |
| `test/cli-clone.test.ts` | busy/inactive/冲突/自定义 wrapper 的 stderr/hint；成功输出目录/session |
| `test/agent-extension.test.ts` | clone action manage=false → `PERMISSION_DENIED`；self clone 拒绝；target 数组拒绝；name 必填 |
| `test/agent-extension.test.ts` | clone 不触发 progress widget（非 delegate action） |
| `test/management-lock.test.ts` | company 锁串行化 clone/recruit/rename/fire；source tryAcquire 不死锁、不等待；锁超时 |
| 现有 `test/scaffold.test.ts`/`rename.test.ts`/`operations.test.ts` | 作为回归基线，确保 recruit/update/rename 不因 clone 重构回归 |

建议将 clone 核心放 `src/clone.ts`（或 `scaffold.ts` + `management.ts` 的组合），新增 `cloneEmployee`/`cloneEmployeeLocked`；测试使用 `makeWorkspace`、真实 `recruit`、临时 source 文件，不依赖 TUI。

---

## 8. 风险与开放问题

### 8.1 风险

1. **旧名字/旧路径**：AGENTS、skills、custom extensions、settings 绝对路径可能继续指向 source。必须 warning/过滤，不能静默复制。
2. **权限提升**：复制 `manage=true` 会让 clone 成为另一个管理员工；agent 调用者可能通过 clone 扩大管理面。需要 Q2 决策。
3. **自定义扩展执行任意代码**：`extensions/*.ts` 会在新员工启动时执行；默认白名单/显式 opt-in，避免“看起来是复制配置，实际是复制插件代码”。
4. **凭据泄漏**：不能复制 auth/models 字节；symlink 失败时 recruit 的明文 copy fallback 必须保留 warning；不要把 source 私有 auth 文件带入。
5. **symlink/越界**：`skills/`、extensions、extra files 中的 symlink 可能指向 source 外（甚至 `/etc`）。复制前 `realpath` containment，拒绝或跳过。
6. **source 被 `loadEmployee` 修复**：`loadEmployee` 可能写 `employee.json`（`src/employee.ts:287-348`）；clone 必须用 `readEmployeeMetadata`/`readEmployeeSettings` 或明确接受“修复 source”。
7. **不完整 clone**：`recruitEmployee` 直接创建最终目录；extra copy 失败会留下半成品。建议 staging + rename；至少外层 rm + 保留错误。
8. **锁/死锁**：只拿 company 锁会得到不一致快照；先 source 后 company 会与 rename 死锁；必须 company -> source tryAcquire。
9. **磁盘/缓存**：复制 sessions/bin/cache 会增加体积且无意义；默认排除。
10. **cache 前缀**：clone 的 system prompt/model/skills 是新路径，不能期待 source cache；修改 AGENTS/settings/skills 会再次使前缀失效；文档应说明 clone 不是“热缓存复用”。
11. **自定义 wrapper 语义**：若用户有自定义 `rteam-agent.ts`，默认拒绝可能让部分合法 profile 无法 clone；需要显式 override 设计。

### 8.2 需要用户拍板的问题

- **Q1 AGENTS.md**：默认自定义内容逐字复制并 warning，还是默认重新生成中性模板？（推荐逐字复制 + warning；生成模板自动重生成。）
- **Q2 permissions/manage**：默认复制 source 权限并在 `manage=true` 时 warning，还是默认强制 `manage=false`？（推荐复制 + warning + `--permission` 覆盖。）
- **Q3 settings**：默认过滤 host/runtime keys、重写路径，还是完整复制 source settings 并 warning？（推荐过滤 + 路径重写/warning。）
- **Q4 custom extensions**：默认拒绝 `rteam-agent.ts` 自定义 wrapper，是否允许 `--copy-extension` 复制其他 `*.ts`？（推荐拒绝 wrapper，其他扩展白名单 opt-in。）
- **Q5 inactive source**：默认拒绝，还是允许 `--allow-inactive`？（推荐拒绝。）
- **Q6 busy source**：默认 `EMPLOYEE_BUSY` 快速失败，还是等待 source idle？（推荐快速失败，复用 rename 语义。）
- **Q7 bin/cache**：是否提供 `--copy-bin`？（推荐默认排除，保留 opt-in。）
- **Q8 clone manage 员工**：agent `manage` 调用者是否允许 clone 另一个 `manage=true` 员工？（推荐允许但 warning，或要求显式 `--permission manage=true`。）

---

## 9. 结论与进入实现的判断

### 9.1 推荐默认语义（一句话）

**用 `recruitEmployee` 生成新 profile，而不是复制目录；company 锁 + source `tryAcquire` 获取一致快照；复制 description/permissions/tools/settings 的安全行为配置、AGENTS（按模板/自定义规则）、skills 和白名单 extensions；重新生成 wrapper 和 gen-0001；排除 sessions/history、locks/overlay、trust、bin/models-store/pi caches、凭据字节和未知文件；staging 后原子发布。**

### 9.2 是否足以进入计划/实现

**足以进入计划。** 现有 `recruitEmployee`、`ensureRteamAgentExtension`、`createInitialGeneration`、`installSkillFromDir`、`readEmployeeMetadata` 和 management 锁模式可以支撑 clone；主要缺口是：

- clone 专属的 source 读取/白名单复制/staging 事务；
- CLI `clone` 和 agent `clone` action；
- 对 AGENTS/settings/custom extension/额外文件的默认语义拍板。

实现前需要先确认 §8.2 的 Q1–Q8；其中 Q1（AGENTS）、Q2（manage）、Q3（settings 路径）和 Q4（custom extensions）会影响测试断言和用户可见行为。

### 9.3 合规

- 未修改任何仓库文件、未 commit、未修改 `.rteam/` 或 `../pi`。
- 未调用任何 rteam 工具。
- 未启动 TUI；临时实验只在 `/tmp/rteam-clone-probe`，未执行 `pi` 命令。
