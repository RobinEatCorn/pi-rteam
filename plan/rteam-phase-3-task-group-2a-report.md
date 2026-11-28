# rteam Phase 3 — TG2A 实施报告（`src/chat-presentation.ts` + 单元测试）

> 计划：`plan/rteam-phase-3-chat-presentation.md`【任务组 2 → TG2A】
> 依据：TG1 报告 `plan/rteam-phase-3-task-group-1-report.md` §7/§8、计划 §1.5/§2。
> 范围：只新增展示层模块与单测。**未修改** `src/chat.ts` / `src/cli.ts` / `src/operations.ts` / README / docs / 员工 profile / `.rteam` / `~/.pi/agent`；未 commit；未改 `dist/`。

---

## 1. 交付物

| 文件 | 说明 |
| --- | --- |
| `src/chat-presentation.ts`（新增） | 展示层来源解析、加载、合并、overlay 构造/重建、purge helper |
| `test/chat-presentation.test.ts`（新增） | 19 个测试，全部通过 |
| `plan/rteam-phase-3-task-group-2a-report.md`（本文件） | 实施报告 |

`git status`：仅 `src/chat-presentation.ts`、`test/chat-presentation.test.ts` 两个未跟踪新文件（外加此前两份未跟踪 plan 文档）；`dist/` 无变化。

---

## 2. 模块导出的 API

常量/类型：

- `PRESENTATION_SETTING_KEYS`：D1 展示键白名单（25 个顶层键）。**不含**任何行为键；`themes` 单独处理（路径合并），避免与行为键混淆。
- `PRESENTATION_RESOURCE_MODE = "symlink"`（类型 `PresentationResourceMode`）。
- `PRESENTATION_OVERLAY_VERSION = 1`、`PRESENTATION_OVERLAY_DIR_NAME = "v1"`。
- `PresentationEmployee`（`LoadedEmployee` 结构上满足）、`PresentationSource`、`GlobalPresentation`、`PresentationOverlay`、`PresentationOverlayMeta`、`PresentationLinkOps`、`BuildPresentationOverlayOptions`。

函数：

| 函数 | 行为 |
| --- | --- |
| `resolvePresentationSource(employee, options?)` | `options.globalAgentDir` > `env.RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`；**从不读 `PI_CODING_AGENT_DIR`**；source 与 employeeDir 互相包含（相等或位于其中）时返回 `{mode:"off"}` + `presentation-source-employee` warning；source 不存在/非目录返回 off + info/warning |
| `loadGlobalPresentation(sourceDir)` | 只挑展示键；`keybindings.json`、`themes/*.json`、`settings.themes`（绝对化）；缺失/损坏 → warnings，不 throw；`hasPresentation` 汇总 |
| `mergePresentationSettings({global, employee, globalAgentDir, employeeDir})` | 展示键为底 + 员工 settings 覆盖（深合并、数组替换、不修改输入）；员工行为键原样保留；`themes` = 员工条目（按原样，symlink 模式可用）+ 全局条目（绝对化，保留 `+ - !` 前缀）去重 |
| `mergeKeybindings(global, employee?)` | 浅合并，员工 action 优先；非对象输入忽略 |
| `absolutizeResourceEntry/Entries(entry, baseDir)` | 相对路径绝对化、`~` 展开、保留 `+ - !`、放行 `npm:/git:/github:/http(s):/ssh:/builtin:` |
| `overlayPathFor(employee, sourceAgentDir)` | `<company>/.rteam/runtime/chat/<employee>/v1-<sha256(realpath(source))[:8]>/` |
| `presentationRootFor/presentationEmployeeName/presentationCompanyDir/ensurePresentationRoot` | 路径 helper（供 TG2B/诊断） |
| `buildPresentationOverlay(employee, source, options?)` | 生成/原地更新 overlay，返回 `{mode, agentDir, resourceMode, failed?, warnings}` |
| `removePresentationOverlay(employee)` | 删除 `.rteam/runtime/chat/<employee>/`，返回 `{path, removed}`（供 `fire --purge`） |

---

## 3. 关键实现决策

1. **D1 边界用“白名单 + 显式 themes”双重保证**：`PRESENTATION_SETTING_KEYS` 不含 `themes`；`mergePresentationSettings` 只从 `global` 白名单取键，员工 settings 全量覆盖（因此员工 `defaultTools`/`compaction`/model 等行为键自然保留，全局同名行为键不会进入）。
2. **来源解析彻底不读 `PI_CODING_AGENT_DIR`**（源码里没有该 env 的引用），并用 `relativeInside` 双向拒绝“source 与 employeeDir 重叠”。
3. **`themes/` 必须是真实目录**：若历史残留是 symlink/文件先删除再 `mkdir` 0700；全局 `*.json` 链入，员工同名文件名覆盖；超过预期集合的 theme 文件（含过期）删除；**从不写员工 themes 目录**（测试用哈希 + 目录列表断言）。
4. **链接策略**：
   - 目录：Unix `dir` symlink；Windows `junction`。**失败即 abort overlay**（`mode:"off"`、`failed:true`、`presentation-overlay-aborted`），绝不 copy（`sessions/` 复制会分叉会话历史）。
   - 文件：`symlink` → `hardlink` → `copy`。hardlink/copy 使用 `realpath(target)`，因为员工的 `auth.json`/`models.json` 本身是指向全局的 symlink——直接 hardlink 链接文件会把 overlay 条目继续留成 symlink（已由测试发现并修复）。
   - copy 到 `auth.json`/`models.json` 时额外给 `presentation-resource-copied`（明文凭据风险）warning。
5. **稳定与幂等**：路径只由 `realpath(source)` 决定；重建保留 `meta.createdAt`、刷新 `updatedAt`；每次重建枚举员工顶层条目并**动态同步**（不是固定清单），只清理“本次未链接且非生成项”的过期顶层项与过期 theme 文件；不整体删除稳定目录。临时文件 + rename 由 `writeJsonAtomicSync` 提供。
6. **权限**：每个员工 overlay 根目录与 `v1-*`、`themes/` 都 chmod 0700（best effort）；`settings.json`/`keybindings.json`/`meta.json` 0600。
7. **`failed` 标志**：区分“操作者没有展示内容（off）”与“构建失败（fallback）”，供 TG2B 生成 `presentation.mode = "overlay" | "fallback" | "off"`。
8. **员工 keybindings**：从 `<employeeDir>/keybindings.json` 读取（与 pi 行为一致），不读 `settings.keybindings`；该文件不链接进 overlay，只合并进生成文件。
9. **版本**：`meta.rteamVersion` 默认从 `../package.json` 读取（`src/` 与 `dist/` 都成立），失败回退 `"0.0.0"`；可用 `options.rteamVersion` 覆盖。
10. **无新依赖**：只用 `node:fs`/`crypto`/`os`/`path`/`url`，复用 `fs-utils.ts`（`ensureDir`、`isPlainObject`、`relativeInside`、`writeJsonAtomicSync`）与 `types.ts#Diagnostic`。

---

## 4. 测试与验证

命令与结果（本机 Linux/WSL2，Node v24.16.0）：

```text
$ npx tsc -p tsconfig.json --noEmit
（无输出，通过）

$ npx tsx --test test/chat-presentation.test.ts
ℹ tests 19
ℹ pass 19
ℹ fail 0
ℹ duration_ms 17242

$ npx tsx --test test/*.test.ts        # 全量（不触发 pretest 编译，避免改 dist）
ℹ tests 109
ℹ pass 109
ℹ fail 0
ℹ duration_ms 35672
```

> 未运行 `npm test`：其 `pretest` 会 `npm run compile` 重写已跟踪的 `dist/`，超出 TG2A 范围。等价的全量测试已用 `tsx --test test/*.test.ts` 跑通。

覆盖点（19 个测试）：

- 常量：展示键不含 32 个行为键；`themes` 不误入白名单；`resourceMode === "symlink"`。
- 合并：展示键继承、员工覆盖、嵌套对象深合并、数组替换、行为键保留、全局行为键不继承、输入不变；themes 顺序/前缀/去重/`~`/远程源；无 themes 时不产生空数组。
- keybindings：浅合并员工优先、非对象输入忽略、无效 JSON warning。
- 来源：flag > env > 默认；`PI_CODING_AGENT_DIR` 被忽略（且不出现在结果 JSON 中）；员工目录/子目录拒绝；缺失目录/普通文件拒绝。
- 加载：空 profile（`hasPresentation=false` + warnings）；只保留展示键；损坏 settings/keybindings 均 warning 不 throw。
- overlay：目录 0700、生成文件 0600、员工项为 symlink 且与源同 inode、settings/keybindings/meta 内容、`settings.themes` 绝对化、themes 为真实目录且全局/员工主题分别链入。
- 不写入：员工 `settings.json`/`employee.json`/`AGENTS.md`/themes 哈希与目录列表不变；操作者 settings/keybindings 哈希不变。
- 幂等重建：同路径、`createdAt` 保留、`updatedAt` 更新、过期顶层 link 与过期 theme 清理、跟随操作者最新设置。
- 同名员工主题覆盖全局主题。
- off 语义：无展示内容不建目录、`failed` 未设置；source off 直接返回员工目录。
- 链接回退：目录链接失败 → abort（`failed:true`，不 copy sessions）；文件 symlink 失败 → hardlink（验证非 symlink 且同 inode）→ 再失败 → copy（内容一致、0600、凭据 warning）。
- `removePresentationOverlay`：删除该员工根目录、员工 profile 保留、二次调用 `removed:false`。
- 路径稳定：同 source 同路径、不同 source 不同路径、`v1-<8hex>` 形状、位于 `.rteam/runtime/chat/<employee>`。

---

## 5. 未覆盖 / 已知限制

1. **Windows 实机未验证**：`junction` 分支只用 `platform: "win32"` 参数存在，但没有 Windows 机器；单测只覆盖 Unix symlink 与失败注入。TG3 需在 Windows 上验证 junction/hardlink/copy 与权限。
2. **真实 TUI 未验证**（TG1 已标注）：本模块只生成文件，不启动 pi；实际 `tuiMode`/theme/keybindings 生效留 TG3 手工验收。
3. **`--json` / CLI 未接线**（TG2B）：`PresentationOverlay` 已含 `mode`/`failed`/`warnings`/`resourceMode`，可直接映射到 `presentation` 摘要。
4. **显式资源 flags 未实现**（计划 §1.5 决定）：employee 相对资源按 symlink 模式原样保留；skill `<location>` 会变成 overlay 路径（TG1 已量化，文档说明即可）。
5. **并发**：overlay 重建假定调用方持有员工锁（TG2B 在锁内、restart 循环前调用一次）。模块本身没有加锁；同一员工两个 chat 并发由既有员工锁串行化。
6. 员工顶层条目全部动态链接（见 §3.4/§8），因此 `prompts`、`trust.json`、`mcp.json`、`SYSTEM.md` 等只在员工实际存在时才出现；不存在时不会为它们建空目录（pi 对缺失目录无副作用，TG1 已实测）。

---

## 6. TG2B 接线注意事项

1. **调用顺序**（拿锁后、restart 循环前，只调用一次）：
   ```ts
   const source = resolvePresentationSource(employee, { globalAgentDir: options.globalAgentDir });
   const overlay = buildPresentationOverlay(employee, source);
   const agentDir = overlay.mode === "overlay" ? overlay.agentDir : employee.employeeDir;
   ```
   restart 循环复用同一个 overlay 对象/路径，不重新生成。
2. **`inheritUserSettings === false`**：完全跳过上面两步，直接用 `employee.employeeDir`，`presentation = {mode:"off", agentDir, resourceMode:"symlink"}`。
3. **`presentation.mode` 映射**：`overlay.mode === "overlay"` → `"overlay"`；否则 `overlay.failed === true` → `"fallback"`；否则 `"off"`。`warnings` 直接 `stderr` 输出（建议前缀 `rteam: warning:`）。
4. **`runTui`**：`--agent-dir <agentDir>` 与 `PI_CODING_AGENT_DIR=<agentDir>` 同时指向 overlay；`--session` 仍是 `employee.currentGenerationPath`（员工绝对路径）；**不要**传 `--session-dir`（保留 pi 默认 = overlay/sessions symlink → 员工 sessions）。
5. **fallback**：`mode !== "overlay"` 时用员工目录；可尽量透传 `--tui-mode`/`--use-theme`（从已加载的展示设置取 `tuiMode`/`theme`），但不要把 overlay 的 warnings 当错误。
6. **purge**：`fireEmployee({purge:true, confirmPurge:true})` 调 `removePresentationOverlay(employee)`，忽略 `removed:false`；普通 `fire` 不调用。
7. **不要**在 chat 退出或 compaction restart 时调用任何清理函数。
8. **测试隔离**：TG2B 的 chat 测试必须显式传 `globalAgentDir`（临时目录），避免读开发者真实 `~/.pi/agent`；也建议在 `test/fixtures/fake-pi.mjs` 记录 `--agent-dir` / `PI_CODING_AGENT_DIR`。
9. 需要新增 `--global-agent-dir <dir>` 与 `--no-user-settings`（`CHAT_USAGE` 同步）；`RTEAM_GLOBAL_AGENT_DIR` 由 `resolvePresentationSource` 自动支持，CLI 不必重复解析。
10. 若 TG2B 要展示 `overlay agentDir` 给用户，注意它是**稳定目录**：删除会让 pi 打印的 resume 命令失效（`--agent-dir` 与 `--session-dir` 都指向它）。

---

## 7. 结论

TG2A 完成：模块可独立单测、类型检查通过、全量 109 个测试通过；无生产代码路径改变（未接线到 chat/CLI/operations）。可以进入 TG2B。

---

## 8. Review follow-up（TG2A 小修复）

Review 指出首版只链接固定清单 `LINKED_FILES`/`LINKED_DIRS`，会漏掉员工顶层资源（`mcp.json`、`SYSTEM.md`、`APPEND_SYSTEM.md`、`AGENTS.override.md`、`CLAUDE.md`、自定义文件/目录、npm/git 缓存等）。已修复；仍只改 `src/chat-presentation.ts` 与 `test/chat-presentation.test.ts`。

### 8.1 动态顶层同步（替代固定清单）

- 删除了 `LINKED_FILES` / `LINKED_DIRS` 常量。
- 新增 `listEmployeeTopLevel(employeeDir)`：`readdirSync(..., {withFileTypes:true})` 枚举员工顶层条目；symlink 用 `statSync` 解析真实类型；broken symlink/特殊文件跳过。
- 跳过生成项：`settings.json`、`keybindings.json`、`themes`、`meta.json`，以及 `.` 开头或含 `.tmp-` 的临时文件（`isGeneratedEntryName`）。
- 目录 → `symlink`（Windows `junction`），失败 abort overlay（`mode:"off"`、`failed:true`、`presentation-overlay-aborted`），**绝不 copy 目录**（尤其 `sessions/`）。
- 文件 → `symlink` → `realpath` 后 `hardlink` → `copy`；`auth.json`/`models.json` copy 时保留 credential warning。
- 记录本次实际链接的名称集合 `expected = GENERATED_ENTRIES ∪ linkedNames`；同步完成后 `cleanupStaleTopLevel(overlayDir, expected)` 删除不在集合中的过期顶层项（含上一次构建留下的自定义项）。
- 因此 overlay 现在会自动包含 `mcp.json`、`SYSTEM.md`、`APPEND_SYSTEM.md`、`AGENTS.override.md`、`CLAUDE.md`、自定义文件/目录、`npm/`、`git/` 等任意顶层资源；生成项与 `themes/` 仍走专用逻辑。

### 8.2 来源解析：拒绝任意员工 profile

`resolvePresentationSource` 现在除“与当前员工目录双向重叠”外，还拒绝任何位于 `<companyDir>/employees/` 下的 source（`companyDir` 即公司的 `.rteam` 目录），避免把 investigator/planner 等其他员工 profile 当成操作者全局源。仍完全不读 `PI_CODING_AGENT_DIR`。

### 8.3 文档注释修正

`presentationRootFor` 的注释改为 `<companyDir>/runtime/chat/<employee>/`（`companyDir` 本身是 `.rteam`）。

### 8.4 新增/更新的测试（21 个，全部通过）

- setup fixture 新增员工顶层资源：`mcp.json`、`SYSTEM.md`、`APPEND_SYSTEM.md`、`CLAUDE.md`、`custom-notes.txt`、`cache/cached.txt`。
- 新增 `buildPresentationOverlay links every employee top-level resource`：断言上述文件/目录在 overlay 中均为 symlink、内容一致、目录同 inode；`settings.json`/`keybindings.json`/`meta.json` 仍是普通文件、`themes` 仍是真实目录（且随后加入的员工主题只作为 `themes/` 内文件链接，不整目录链接）。
- 新增 `rebuild drops top-level entries the employee no longer has`：员工删除自定义项后重建，overlay 对应项被清理；overlay 根目录中的未知残留也被清理；生成项保留。
- 来源测试新增：`<company>/.rteam/employees/other` 与整个 `employees/` 目录作为 source 均被拒绝（`presentation-source-employee`）。

### 8.5 验证结果（follow-up 后）

```text
$ npm run typecheck
（通过；等价 npx tsc -p tsconfig.json --noEmit）

$ npx tsx --test test/chat-presentation.test.ts
ℹ tests 21   ℹ pass 21   ℹ fail 0

$ npx tsx --test test/*.test.ts        # 全量（不触发 pretest 编译，避免改 dist）
ℹ tests 111  ℹ pass 111  ℹ fail 0
```

未运行 `npm test`（其 `pretest` 会重写已跟踪的 `dist/`）。`git status` 仍只有两个新增源文件与 plan 文档；`dist/`、`.rteam`、员工/全局配置未变。TG2B 接线方式不变（见 §6）。
