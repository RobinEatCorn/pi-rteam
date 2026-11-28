# rteam 项目信任、动态工具与 fd/ripgrep 缓存计划

> 状态：**TG1–TG5 已完成（182/182 测试，typecheck/compile/check-dist/acceptance 通过）；真实 TUI/manual 项 pending；未 commit。**
> 前置调查：
> - `plan/rteam-chat-trust-investigation.md`
> - `plan/rteam-chat-fd-ripgrep-investigation.md`
> 目标：让 rteam chat/RPC 在操作者信任当前项目时，所有员工都能使用项目 `.pi` 的 packages/extensions/插件工具，而不是为每个插件硬编码工具名；同时修复每个 chat 重复下载 fd/rg。

## 1. 当前阶段目标与宏观共识

### 已确认决策

| 决策 | 结论 |
| --- | --- |
| 项目 trust 权威 | **操作者全局 trust 是权威**；操作者信任当前工作区后，所有员工继承该信任 |
| trust 生效范围 | chat + RPC（delegate/consult 等）使用项目信任；`status` 等只读路径仍保持隔离，避免只读检查执行项目扩展代码 |
| 动态工具 | **trusted project mode 使用动态工具策略**：不再要求为每个未来插件硬编码工具名；按 deny/安全策略激活项目扩展注册的工具 |
| 非 trusted 模式 | 继续使用现有严格静态 `--tools` allowlist 与员工隔离 |
| fd/rg 缓存 | **per-overlay 保留 `<overlay>/bin/`**；员工已有 `bin/` 时继续 symlink；员工 `bin` 消失时清理 dangling symlink；不改 pi 源码 |
| `/trust` | 在 chat 中应最终落到操作者全局 trust（或等价持久化），使下一次/其他员工继承；具体写入路径由 TG1 验证 |
| 现有员工/旧 overlay | 不做批量迁移；下一次启动自然生效；旧 overlay 首次仍可能下载/trust 一次 |

### 明确不做

- 不针对 `pi-web-access` 特判，不硬编码 `web_search`/`web_fetch` 等工具名。
- 不修改 `../pi` 源码、不提高最低 pi 版本。
- 不改变非 trusted 模式的严格 allowlist 语义。
- 不为每个员工单独维护一套项目插件副本（除非后续选择员工级安装方案）。
- 不在 `status` 等只读路径加载项目扩展代码。
- 不改变 fd/rg 的下载器；只保证 agentDir 的 `bin` 不被 rteam 清理。

## 2. 调查结论摘要

### 2.1 插件形态

当前项目插件是 **npm 安装的实体副本**，不是软链接：

```text
.pi/settings.json              packages: ["npm:pi-web-access"]
.pi/npm/node_modules/pi-web-access   # 真实目录，npm 安装
.pi/npm/package.json           dependency
```

员工 profile 的 `extensions/` 目前没有链接项目 package；rteam chat overlay 也不会链接项目 `.pi`。

### 2.2 Trust 根因

- pi 的 trust store 是 `<agentDir>/trust.json`，不是固定 `~/.pi/agent/trust.json`。
- `rteam chat` / RPC 硬编码 `-na`，命令行 override 优先，直接 untrusted；`/trust` 保存的决定被忽略。
- chat overlay 每次重建，`cleanupStaleTopLevel()` 会删除不在 expected 的 `trust.json`；即使去掉 `-na`，普通员工的 `/trust` 也活不过下一次重建。
- 全局 `~/.pi/agent/trust.json` 已信任当前仓库，但员工 agentDir 不会读取它。

### 2.3 fd/rg 根因

- pi 的 fd/rg 固定放到 `<agentDir>/bin`；chat overlay 的 `bin/` 不在 generated/expected 中，重建时被 `cleanupStaleTopLevel()` 删除。
- 下次 TUI `ensureTool("fd"/"rg")` 找不到，重新下载。
- 员工 profile 有 `bin` 时 overlay 会 symlink，能复用；没有时就会每次被删。

### 2.4 TG1 结论（已完成）

报告：`plan/rteam-project-trust-tools-cache-probe-report.md`。

- **Trust 继承 PASS**：全局 trust=true 时传 `-a` 会加载项目 `.pi/settings.json` + extension；saved trust 在无 override 时生效；`-na` 完全阻止。status 保持 `-na` 时项目 extension 不执行。
- **`/trust` 桥接 PASS**：pi 的 `ProjectTrustStore.setMany()` 直接 `writeFileSync`，写入会穿透 `trust.json` symlink 且不会 rename 替换 symlink；推荐 overlay `trust.json` symlink 到 operator 全局 `trust.json`。
  - 残余风险：pi 的锁路径是 `<overlay>/trust.json.lock`，多个 overlay 共享 target 时锁不互斥；TG2 需 rteam 级全局锁或退出后写回。
- **动态工具**：
  - 静态 `--tools` + `setActiveTools()`：**FAIL**。`--tools` 是 registry 级硬过滤，项目工具连 `getAllTools()` 都不出现，无法激活。
  - **推荐**：trusted 模式**不传 `--tools`**，只传 `--exclude-tools`；项目 extension 的 direct 工具自动 active，exact/`*` deny 生效，晚注册工具也被排除。
  - 备选：不传 `--tools` + rteam-agent `session_start` 调 `setActiveTools()`；可精确白名单，但需处理迟到注册/顺序/重载，复杂度高。
  - `--tools '*'` 也会让未来工具 active，但同时打开所有 builtins/codemode/tool_search，仅可作为显式“全开”，不能作为默认。
- **计划修正**：TG3 采用“无 `--tools` + `--exclude-tools`”；`tools.allow` 在 trusted 模式不能作为硬白名单（deny-only 语义），需文档化；`rteam` 工具必须强制保留。

## 3. 设计

### 3.1 Trust：操作者全局权威 + 员工继承

新增一个 trust 读取/桥接层（建议 `src/project-trust.ts`）：

- 解析操作者全局 agentDir：
  - 优先 `--global-agent-dir` / `RTEAM_GLOBAL_AGENT_DIR`；
  - 否则默认 `~/.pi/agent`。
- 读取 `<globalAgentDir>/trust.json`，按 workspace canonical path 及祖先路径匹配（镜像 pi 的 `ProjectTrustStore.get(cwd)` 语义）。
- 结果：`trusted` / `untrusted` / `unknown`。

启动策略：

| 场景 | chat | RPC（delegate/consult/compact） | status |
| --- | --- | --- | --- |
| 操作者全局 trust = true | 传 `-a`，不传 `-na` | 传 `-a` | 保持 `-na` / 严格隔离 |
| 未 trust / unknown | 不传 `-na`，让 pi 走原生 `/trust`；把 overlay `trust.json` symlink 到全局，使决定落到操作者全局 | 传 `-na` | `-na` |
| 显式 `--no-trust-project` | 传 `-na` | 传 `-na` | `-na` |

说明：

- 全局 trust = true 时，用 `-a` 是最简单、可预测的继承方式；不需要依赖每个 agentDir 的 `trust.json`。
- 未 trust 时，chat 去掉 `-na`，让 pi 显示 trust 选择器；`/trust` 的持久化必须桥接到全局：
  - 推荐把 overlay `trust.json` symlink 到 `<globalAgentDir>/trust.json`；TG1 已确认 pi 直接 `writeFileSync` 会穿透 symlink；
  - overlay 重建时必须 preserve `trust.json`，否则下次 chat 会删除；
  - pi 的锁按 overlay 路径，不按 symlink target，多个员工同时 `/trust` 可能竞态；TG2 需 rteam 级全局锁或退出后写回作为硬化。
- 一旦全局 trust=true，所有员工自动加载项目 `.pi` 资源；这是明确的安全边界，必须在启动/README 中警告：项目 extension 可以在员工进程中执行任意代码。
- 现有 `planner` 员工/overlay 的 `trust.json` 可以作为兼容输入，但不再是权威；权威是操作者全局 trust。
- `status` 不进入 trusted mode：它可能执行只读 RPC，不应加载项目扩展代码。

### 3.2 动态工具：trusted project mode

**问题**：项目扩展在运行时注册工具，rteam 静态 `--tools` 无法预知未来工具名；per-tool allowlist 不可持续。

**TG1 结论已定**：trusted 模式 **不传 `--tools`**，用 `--exclude-tools` 承载 deny；项目 extension 注册的 direct 工具自动 active。

- 非 trusted 模式：保持现状，`--tools` 严格 allowlist + `employee.tools` 语义。
- trusted 模式：
  - 不传静态 `--tools`；项目 packages/extensions 先加载并注册工具；
  - 用 `--exclude-tools` 承载 `employee.tools.deny`（exact + `*` glob）；默认允许项目扩展注册的 direct/model-only 工具；
  - `employee.tools.allow` 在 trusted 模式下不能作为硬白名单（no `--tools`）；推荐文档化为 deny-only，必要时 warning；
  - 强制保留 `rteam` 工具：deny 命中 `rteam` 时忽略并 warning；
  - 若后续需要精确白名单，再采用“不传 `--tools` + rteam-agent `session_start setActiveTools()`”备选。

### 3.3 fd/rg 缓存

`src/chat-presentation.ts`：

- overlay `bin/` 作为 pi 管理的稳定缓存，重建时不删除；
- 在 `cleanupStaleTopLevel()` 中把 `bin` 纳入 preserved/expected（`trust.json` 同理）；
- 员工有 `bin` 时继续 `linkDirectory` symlink；没有时保留 overlay 真实目录；
- 员工 `bin` 后来被删除时，overlay 的 symlink 变 dangling：构建时检测并 `removeStaleEntry`，让 pi 重新创建真实 `bin`；
- `fire --purge` 仍删除整个 overlay root；下一次 chat 重新下载属预期。

### 3.4 文档与安全

- README 的 “Isolation and context” 需要重写：
  - 操作者 trust 为权威，所有员工继承；
  - trusted project mode 的动态工具/deny 语义；
  - `--no-trust-project` 逃生门；
  - `/trust` 与全局 trust 的关系；
  - 项目 extension 任意代码执行风险；
  - fd/rg per-overlay 缓存、`fire --purge` 后重新下载。
- `docs/acceptance.md` 新增自动化+手工矩阵；手工 TUI 项标 ⏳ pending。
- 新增 `plan/rteam-project-trust-tools-cache-report.md` 执行报告。

## 4. 微观决策授权范围

执行 AI 可自行决定：

- trust 读取 helper 的文件/函数命名、祖先匹配实现。
- `/trust` 桥接采用 symlink 还是退出后写回（以 TG1 结论为准）。
- trusted 模式最终选择 `--exclude-tools` 还是 `setActiveTools()`。
- 测试 fixture、fake-pi 扩展、文档排版。
- 具体 warning 文案、`--no-trust-project` 的别名。

执行 AI **不得**自行改变：

- 操作者全局 trust 作为权威、所有员工继承的宏观决策。
- 非 trusted 模式保持静态严格 allowlist。
- 不硬编码具体插件工具名。
- `status` 不加载项目扩展代码。
- fd/rg per-overlay 缓存方案。
- 不修改 `../pi` 源码、不提高最低版本。

## 5. ⚠️ 异常与变动汇报机制

**计划赶不上变化。** 如果 TG1 发现：

- pi 无法让 `/trust` 安全写入全局 trust（symlink 被 rename 替换、锁冲突等）；
- pi 1.7 无法在 trusted 模式动态激活未知扩展工具，或 `setActiveTools()` 被 `--tools` 过滤；
- 全局 trust 继承导致 status/只读路径执行扩展代码；
- 项目 package 加载与员工 profile/overlay 冲突；
- 需要修改 pi 源码或牺牲非 trusted 隔离；

**立即停止并汇报**，不要自行扩大方案。用户会转交规划 AI 重新规划。

## 6. 任务分组与难度评级

### ✅ 任务组 1：技术探查（已完成，⭐⭐⭐ 困难）

**目标**：验证 trust 桥接与动态工具激活的可行路径。

**结论**：见 `plan/rteam-project-trust-tools-cache-probe-report.md`。

- [x] 验证全局 trust=true 时 `-a` 加载项目 settings/packages/extensions；**PASS**。
- [x] 验证 `/trust` symlink 到全局 `trust.json`；**PASS**（`writeFileSync` 穿透 symlink），但锁按 overlay 路径，需并发硬化。
- [x] 验证动态工具：静态 `--tools` + `setActiveTools()` FAIL；无 `--tools` + `--exclude-tools` PASS（推荐）；无 `--tools` + `setActiveTools()` PASS（备选）。
- [x] 验证 status `-na` 不加载项目 extension；**PASS**。
- [x] 报告已写；**TG1 完成，不阻塞 TG2/TG3**。

---

### 📦 任务组 2：Trust 继承与 `/trust` 桥接（⭐⭐ 中等）

**目标**：操作者全局 trust 生效于所有员工的 chat/RPC；非 trusted 保持隔离。

**行动项**：

- [ ] 新增 trust 读取/桥接模块；按 TG1 结论实现。
- [ ] chat：trusted → `-a`；untrusted → 不传 `-na`，允许 `/trust`；显式 `--no-trust-project` → `-na`。
- [ ] RPC（delegate/consult/compact）：trusted → `-a`；untrusted/默认 → `-na`；status 始终隔离。
- [ ] 处理 overlay `trust.json` 的持久化/清理：symlink 到全局、加入 preserved，不被 `cleanupStaleTopLevel()` 删除。
- [ ] 并发硬化：TG1 确认 pi 的锁按 overlay 路径，多个 `/trust` 共享 target 时锁不互斥；至少增加 rteam 级全局锁或退出后写回，避免并发覆盖。
- [ ] 测试：
  - 全局 trust true → chat/RPC args 含 `-a`，项目 package/extension 加载；
  - 全局 trust false → RPC `-na`；chat 可触发 `/trust` 并持久化到全局；
  - `--no-trust-project` 强制 `-na`；
  - status 不加载项目扩展；
  - 全局 trust 文件缺失/损坏时安全回退。
- [ ] 警告/文档：项目 extension 任意代码执行。

---

### 📦 任务组 3：Trusted 模式动态工具（⭐⭐⭐ 困难）

**目标**：trusted 模式下项目扩展注册的任意未来工具可用，不需要硬编码工具名。

**行动项**：

- [ ] 按 TG1 结论实现：trusted 模式不传静态 `--tools`，使用 `--exclude-tools` 承载 deny；`setActiveTools()` 方案仅作精确白名单备选，不默认使用。
- [ ] 非 trusted 模式完全保持现有严格 `--tools`。
- [ ] `employee.tools.deny` 原样映射到 `--exclude-tools`（exact + `*` glob）；`allow` 在 trusted 模式下不能作为硬白名单，采用 deny-only 语义并在配置 allow 时给出 warning/文档说明。
- [ ] 保护 `rteam` 必需工具；不破坏 codemode 默认开启。
- [ ] 测试：
  - 项目 extension 注册 `probe_tool`，trusted chat/delegate 可调用；untrusted 不可用；
  - `--tool-deny probe_tool` 在 trusted 模式生效；
  - 无静态工具名配置时未来工具仍可用；
  - 现有 employee 工具 allowlist/deny 测试不回归。
- [ ] 记录 trusted 模式的安全边界：项目扩展工具默认可用，deny 是兜底；不做 per-tool 白名单。

---

### 📦 任务组 4：fd/ripgrep 缓存（⭐⭐ 中等）

**目标**：overlay 重建不再删除 pi 管理的 `bin/`。

**行动项**：

- [ ] `src/chat-presentation.ts`：preserve `bin` 和 `trust.json`；员工有 `bin` 时 symlink，无则保留真实目录；dangling symlink 清理。
- [ ] 测试：
  - 构建 overlay → 写入 `bin/fd`、`bin/rg` → 再次构建仍存在；
  - 员工有 `bin` 时 overlay 为 symlink，员工 `bin` 删除后下一次构建移除外链并允许 pi 建真实目录；
  - `fire --purge` 删 overlay root；
  - generated entries/themes 行为不变。
- [ ] 不修改 pi 下载器；不共享全局 `~/.pi/agent/bin`。
- [ ] 文档：per-overlay 缓存、首次仍下载一次、强制刷新删除 `<overlay>/bin`。

---

### 📦 任务组 5：文档、验收与发布检查（⭐ 简单）

- [ ] README：trust 权威/继承、`--no-trust-project`、动态工具/deny、`/trust` 语义、安全警告、fd/rg 缓存。
- [ ] `docs/acceptance.md`：自动化 + 手工矩阵（手工项 ⏳ pending）。
- [ ] 执行报告 `plan/rteam-project-trust-tools-cache-report.md`。
- [ ] 验证：`npm run typecheck`、`npx tsx --test test/*.test.ts`、`npm run compile`、`npm run check-dist`；必要时 `npm run release:check` / `npm run acceptance`。
- [ ] 不 commit；等待用户确认。

## 7. 验收清单

- [ ] 操作者全局 trust=true → 所有员工 chat/RPC 加载项目 packages/extensions，无需逐员工 `/trust`。
- [ ] 全局 trust=false → chat 可 `/trust` 并持久化到全局；RPC 默认不加载项目扩展。
- [ ] `--no-trust-project` 强制隔离。
- [ ] trusted 模式下项目扩展注册的任意工具可用，不需要硬编码名称；deny 生效。
- [ ] 非 trusted 模式仍使用严格静态 `--tools`。
- [ ] `status` 不执行/加载项目扩展代码。
- [ ] overlay 重建后 `bin/fd`、`bin/rg` 保留；员工 `bin` symlink/dangling 处理正确。
- [ ] `fire --purge` 后缓存清理如预期。
- [ ] 手工 TUI 项明确 pending。

## 8. 风险

1. **信任继承 = 项目扩展代码在所有员工中执行**：这是用户明确选择的模型；必须警告，且 `--no-trust-project` 只是逃生门。
2. **动态工具失去静态白名单**：trusted 模式下未知扩展工具默认可用；deny 是唯一兜底，需要文档和测试。
3. **trust 写入全局的并发/锁**：TG1 已验证 symlink 穿透，但 pi 的锁按 overlay 路径，不按全局 target；需 rteam 级锁或退出后写回。
4. **旧 overlay/员工 trust.json 兼容**：planner 等已有文件可能与全局权威冲突；需要明确“全局优先/合并”规则。
5. **fd/rg 版本陈旧**：pi 不校验版本；保留缓存后可能长期不刷新，需要文档说明删除 `<overlay>/bin`。
6. **Windows symlink/junction**、全局 trust 路径、npm package 拷贝/更新均未验证。
7. **status 隔离**：必须确保只读路径不因全局 trust 执行项目扩展；否则 status 可能产生副作用。

## 9. 建议执行顺序

1. TG1 已完成（报告 `plan/rteam-project-trust-tools-cache-probe-report.md`）。
2. 进入 TG2 → TG3 → TG4 → TG5；全部完成后由用户决定 commit。
