# 项目信任、动态工具与 fd/ripgrep 缓存执行报告

> 计划：`plan/rteam-project-trust-tools-cache.md`（用户已批准）；TG1 探查：`plan/rteam-project-trust-tools-cache-probe-report.md`。
> 状态：**TG2 / TG3 / TG4 / TG5 完成；未 commit。**
> 结论：操作者全局 trust 成为权威并被所有员工继承；trusted 模式改用 `--exclude-tools` 的动态工具；`status` 始终隔离；chat overlay 保留 `bin/` 与 `trust.json` symlink。

---

## 1. 宏观决策落实

| 决策 | 落实 |
| --- | --- |
| 操作者全局 trust 权威、全员继承 | ✅ `src/project-trust.ts` 读取 `<globalAgentDir>/trust.json`，按 canonical 路径最近祖先匹配（镜像 pi 语义） |
| trust 生效范围：chat + RPC，`status` 隔离 | ✅ chat `-a`/无 flag；RPC `-a`/`-na`；`status` 恒 `-na` + 严格 `--tools` |
| 动态工具：trusted 不传 `--tools`，用 `--exclude-tools` | ✅ `rpc.ts` / `chat.ts` / `tools.ts` 实现 |
| 非 trusted 保持严格静态 allowlist | ✅ 未改动语义；`test/cli.test.ts` 等旧测试全绿 |
| fd/rg per-overlay 缓存 | ✅ `PRESERVED_ENTRIES = {bin, trust.json}` + dangling 清理 |
| `/trust` 桥接 | ✅ overlay `trust.json` symlink 到全局；员工自身 `trust.json` 被忽略 |
| 不硬编码插件工具名 | ✅ 无任何插件名 |
| 不改 pi 源码 / 不提版本 | ✅ |

---

## 2. 改动文件

| 文件 | 行数 | 变更 |
| --- | --- | --- |
| `src/project-trust.ts` | +166（新） | `resolveGlobalAgentDir`（flag > `RTEAM_GLOBAL_AGENT_DIR` > `~/.pi/agent`，忽略 `PI_CODING_AGENT_DIR`）、`globalTrustPath`、`readTrustEntry`（canonical 路径 + 最近祖先、BOM、缺/坏文件回退 `undefined`）、`readProjectTrustState`、`resolveChatTrust` / `resolveRpcTrust` / `resolveReadOnlyTrust` |
| `src/tools.ts` | +86 | `matchesToolPattern`（exact / `*` glob）、`computeTrustedToolPolicy`（deny → `excludeTools`；非空 allow → `trusted-allow-ignored` 警告；deny 命中 `rteam` → `tool-rteam-protected` 警告并丢弃；非法条目仍报错） |
| `src/rpc.ts` | +24/−7 | `RpcProcessOptions` 增加 `trustFlags`（默认 `["-na"]`）与 `trustedTools`；trusted 时不传 `--tools`，改为 `--exclude-tools` |
| `src/runtime.ts` | +50/−5 | `TaskRunnerOptions` 增加 `globalAgentDir`/`noTrustProject`；`rpcOptions` 计算 `resolveRpcTrust`（status 走 `resolveReadOnlyTrust`）并注入 `trustFlags` + `toolStrategy()` |
| `src/chat.ts` | +70/−8 | `ChatOptions.noTrustProject`；`resolveChatLaunchPolicy()`（overlay 模式用 `resolveChatTrust`；`off`/`fallback` 用 `resolveRpcTrust`：trusted `-a`、untrusted `-na`，不写员工 trust）；trusted 时用 `--exclude-tools` 替代 `--tools` |
| `src/cli.ts` | +38/−8 | `chat`/`delegate`/`consult`/`compact` 增加 `--no-trust-project`；后三者增加 `--global-agent-dir`；`trustRunnerOptions()` 透传 |
| `src/chat-presentation.ts` | +133/−6 | `PRESERVED_ENTRIES`（`bin`、`trust.json`）；`syncTrustStore()`（symlink 到全局；旧 overlay 本地文件被替换并警告；symlink 不可用时复制 + `presentation-trust-unlinked` 警告）；`pruneDanglingBin()`；员工 `trust.json` 不再被链接 |
| `test/project-trust.test.ts` | +194（新） | 7 测试：优先级、祖先匹配/canonical、缺失/损坏/非布尔回退、symlink 键匹配、chat 三种 flag、RPC 三种 flag + status 恒隔离、env 来源 |
| `test/trust-launch.test.ts` | +373（新） | 9 测试：RPC `-a`+无 `--tools`+`--exclude-tools`；untrusted/`--no-trust-project` 的 `-na`+`--tools`；`status` 隔离；chat 三种 flag；overlay `trust.json` symlink 跨重建 + 忽略员工 `trust.json`；overlay `bin` 保留 / 员工 `bin` 链接 / dangling 清理 / symlink bin；`fire --purge` 清 overlay；坏 trust store 不阻塞 |
| `test/tools.test.ts` | +61 | 5 测试：glob 语义、deny-only 透传、allow 警告、`rteam` 保护、非法 deny |
| `README.md` | 见 diff | 新增「### Project trust」+ 两个子节（动态工具、fd/rg 缓存）、trust 决策表、`--no-trust-project`/`--global-agent-dir` 选项、Known limitations 4 条、验收指针 |
| `docs/acceptance.md` | +96 | 新增 §12（自动化表、真实 pi 证据表、6 项 ⏳ 手工项、边界） |
| `dist/**` | 重新编译 | 含新增 `dist/project-trust.*` |

未改动：`.rteam/`、员工 profile、`plan/rteam-project-trust-tools-cache.md`、探针报告、两份前置调查计划。

---

## 3. 测试与检查

```
$ npm run typecheck
（无诊断）                                                    → exit 0

$ npx tsx --test test/*.test.ts
ℹ tests 182   ℹ pass 182   ℹ fail 0   ℹ duration_ms 68819      → exit 0

$ npm run compile
> tsc -p tsconfig.json && chmod +x dist/cli.js                → exit 0

$ npm run check-dist
check-dist: dist/ matches a clean build of src/.              → exit 0

$ npm run acceptance
acceptance: PASS                                              → exit 0
```

测试数 161（按代咨询阶段）→ **182**（+21：project-trust 7、trust-launch 9、tools 5）。未运行 `npm test`。

---

## 4. 真实 pi 1.7 证据（headless RPC，`/tmp/tc-smoke`）

项目 `.pi/extensions/probe.ts` 在 factory 注册 `probe_tool`、在 `session_start` 注册 `probe_late_tool`，并记录 `getAllTools()`/`getActiveTools()`。

| 场景 | 观察 |
| --- | --- |
| `-a`，无 `--tools` | all 含 `probe_tool`/`probe_late_tool`；active = `read,bash,edit,write,codemode,probe_tool,probe_late_tool` |
| `-na` | 无任何 probe 记录（项目扩展未加载） |
| `-a --exclude-tools 'probe_*'` | all/active 均无 probe 工具；codemode 保留 |
| `-a --exclude-tools bash` | `bash` 消失，probe 工具仍 active |
| **`rteam delegate alice`（操作者已 trust，真实 pi + 真实模型）** | probe 记录 `probe_tool`、`probe_late_tool`、`rteam`、`codemode` 全部 active；返回 `OK` |
| **`rteam delegate bob`（同项目未 trust）** | 仅员工 profile 扩展记录；项目扩展不出现；工具为严格 allowlist `read,bash,edit,write,codemode,rteam` |
| **`rteam update alice --tool-deny 'probe_*'` 后 trusted delegate** | probe 工具消失，`rteam`/`codemode` 保留；返回 `OK` |

结论：**PASS** —— 无需硬编码插件工具名；trusted 下项目扩展工具自动可用，untrusted 完全不可用，deny（exact/glob）在 trusted 下生效，`rteam` 与 codemode 不被误删。

---

## 5. 并发硬化（TG1 残余风险）

TG1 指出 pi 的锁是 `<agentDir>/trust.json.lock`，多个 overlay symlink 指向同一全局文件时锁不互斥。本阶段处理：

- overlay 的 `trust.json` **保持 symlink**（不再每轮重建），因此并发写入目标一致；
- 坏文件/丢失文件不会让 rteam 崩溃或误 trust（读取侧回退 `unknown` → RPC `-na`、chat 交给 `/trust`）；
- 但 **rteam 无法串行化 pi 的 `/trust` 写入**（写入发生在 TUI 内部，且 pi 用整文件覆盖）。因此并发 `/trust` 仍是「最后一次整文件写入获胜」，可能丢失另一次更新。已在 README Known limitations 与 acceptance §12.3 明确记录，未声称已解决。

如果后续需要严格串行，可选的方案（未实现）：退出后写回合并，或让所有员工共享同一个 trust store 文件并由 rteam 代理写入。

---

## 6. 风险与未覆盖

1. **安全边界变化（最重要）**：trusted 模式会让项目 `.pi` 的 packages/extensions/skills 在员工进程内执行任意代码，可读凭证与会话。README 明确警告；`--no-trust-project` 是单次逃生门。非 trusted 隔离未放宽。
2. **trusted 失去静态白名单**：项目工具默认可用，deny 是唯一工具边界；`tools.allow` 变为 advisory（有警告）。
3. **并发 `/trust` 覆盖**：见 §5，未解决。
4. **`rteam chat --no-user-settings`（off/fallback 模式）没有 trust 桥接**：该模式 agentDir 是员工 profile，不能把 `/trust` 写成员工本地状态；因此 trusted 仍传 `-a`，untrusted/unknown 传 `-na`，不提供 TUI `/trust` 持久化。已文档化。
5. **fd/rg 版本陈旧**：缓存不校验版本，需手工删除 `<overlay>/bin`；`fire --purge` 后重新下载。
6. **Windows**：symlink/junction、全局 trust 路径、`bin` 链接均未验证（仅按平台分支编写代码）。
7. **真实 TUI 的 `/trust` 交互未实测**：symlink 穿透结论来自 TG1 的 `ProjectTrustStore.set()` 直接调用；TUI 输入路径未跑。§12.3 6 项均标 ⏳ pending。
8. **项目 npm package 插件**：只验证了项目 `.pi/extensions/*.ts`；packages 走同一 trust gate，但未实测。
9. **`--exclude-tools` 语义扩展**：`employee.tools.deny` 在 trusted 模式下支持 `*`（非 trusted 仍是精确匹配），这是有意的语义差异，已文档化。

## 7. 未做

- 未 commit（等待用户确认）。
- 未启动裸 TUI、未验证 TUI 内 `/trust` 写入与插件工具调用（⏳ pending）。
- 未验证 Windows/macOS、项目 npm package 插件、并发 `/trust` 时序实验。
- 未新增依赖、未改 pi 源码、未降低非 trusted 隔离。
