# Phase 4 · TG2A 报告：thinking 配置一等公民（配置 / CLI / agent tool / 展示）

> 结论：**TG2A 完成，可进入 TG2B。**
> thinking 现在与 model 对称：类型 + 校验、`recruit --thinking`、`update --thinking` / `--clear-thinking`、`--setting defaultThinkingLevel=…` 校验、agent tool 的 `thinking` / `clearThinking`、`show` 的 configured 展示。
> **未实现**任何行为注入（无 `--model`/`--thinking` 传参、无 `session_start` 应用、无 `RTEAM_APPLY_BEHAVIOR`），未动 `status` 的 actual 语义，未编译/改动 `dist/**`，未 commit。

- 对应计划：`plan/rteam-phase-4-model-thinking.md` §1.3（Q3=A）、§1.4、§2、TG2A、TG2C（展示部分）
- 依据：TG1 报告（已批准“rteam-agent 扩展为唯一权威应用器”）——本组只做配置面，不碰应用面
- 报告路径：`plan/rteam-phase-4-task-group-2a-report.md`

---

## 1. 改动文件

| 文件 | 类型 | 内容 |
| --- | --- | --- |
| `src/thinking.ts` | **新增** | `THINKING_LEVELS` / `ThinkingLevel` / `isThinkingLevel` / `parseThinkingLevel` / `validateDefaultThinkingLevelSetting` / `readConfiguredBehavior` / `formatConfiguredModel` / `formatConfiguredThinking` |
| `src/types.ts` | 改 | `RecruitEmployeeInput.thinking?: ThinkingLevel`；`UpdateEmployeeInput.thinking?: ThinkingLevel \| null`（`null` = 删除键） |
| `src/scaffold.ts` | 改 | `buildInitialSettings()` 合并 `defaultThinkingLevel`；`defaultEmployeeSettings()` **不变**（不默认写 thinking） |
| `src/operations.ts` | 改 | `applyThinkingSetting()`；`validateSettingsPatch()` 校验 `defaultThinkingLevel`；`changed` 增加 `"thinking"`；`cacheInvalidation` 增加行为变更提示 |
| `src/cli.ts` | 改 | `recruit --thinking`、`update --thinking` / `--clear-thinking`、usage、冲突检测、`show` 的 configured 行与 `--json.configured` |
| `src/agent-extension.ts` | 改 | schema 增加 `thinking` / `clearThinking`；recruit/update 透传 + 校验；`formatShow` 增加 `configuredModel` / `configuredThinking`；tool prompt guideline 一行 |
| `src/index.ts` | 改 | `export * from "./thinking.js"` |
| `test/thinking.test.ts` | **新增** | 合法值/非法值/trim/null/configured 解析与格式化（6 个用例） |
| `test/cli-thinking.test.ts` | **新增** | **直接跑 `src/cli.ts`**（tsx）的 CLI 端到端：写入/清除/组合/展示/非法/冲突（2 个用例，共 8 次 CLI 调用） |
| `test/operations.test.ts` | 改 | +3 用例：写入/替换/清除/幂等、非法值与 settings patch 校验、show details |
| `test/scaffold.test.ts` | 改 | +1 用例：recruit 写入 thinking / 不写 / 非法拒绝 |
| `test/agent-extension.test.ts` | 改 | +1 用例：schema 暴露 + recruit/update 透传 + clearThinking + 冲突 + 非法 |

未改动：`dist/**`、`.rteam/**`、员工 profile、`plan/rteam-phase-4-model-thinking.md`、`status` 相关代码。

---

## 2. 语义（实现后的事实）

### 2.1 配置面

| 入口 | 行为 |
| --- | --- |
| `rteam recruit --thinking <level>` | 写入 `settings.defaultThinkingLevel`（在校验通过后） |
| `rteam recruit`（无 `--thinking`） | **不写**该键；pi 继续按 `modelThinkingLevels` → 全局默认解析 |
| `rteam update --thinking <level>` | 写入/覆盖 `settings.defaultThinkingLevel`；同值时为 no-op（不产生 `changed`） |
| `rteam update --clear-thinking` | **删除**该键（`"defaultThinkingLevel" in settings === false`） |
| `rteam update --setting defaultThinkingLevel=<level>` | 仍按通用 settings 深合并，但**写入前校验**；`null` 保留（pi 语义的“显式 unset”，`JSON null` 落在文件里） |
| `rteam update --setting defaultThinkingLevel=banana` | `INVALID_INPUT`，退出码 1，**不写文件** |
| `--thinking` + `--clear-thinking` | usage error，退出码 2：`Use either --thinking or --clear-thinking, not both` |
| `--thinking` + `--model` / `--clear-model` | **允许并行**，互不影响（实测 `update alice --thinking low --clear-model` → 写 thinking、删 model） |
| `--clear-model` + `--clear-thinking` | 允许并行 |

### 2.2 合法值

`off, minimal, low, medium, high, xhigh, max`（pi 1.7.0 全集，`src/thinking.ts` 单一来源）。
- 校验在 **rteam 侧**做，避免依赖 pi 的“warning + 忽略”与静默 clamp（TG1 §3）。
- 大小写敏感（`HIGH` 非法）；输入会 trim。
- 错误统一 `RteamError("INVALID_INPUT")` → CLI 退出码 1；flag 冲突走 usage error → 2。

### 2.3 agent tool（`rteam`）

| 参数 | 用于 | 语义 |
| --- | --- | --- |
| `thinking: string` | `recruit`、`update` | 校验后透传为 `RecruitEmployeeInput.thinking` / `UpdateEmployeeInput.thinking` |
| `clearThinking: boolean` | `update` | 等价 `thinking: null`（删除键）；`recruit` 上使用会报 `INVALID_INPUT` |
| `thinking` + `clearThinking` | `update` | `INVALID_INPUT`：`Use either thinking or clearThinking, not both` |

权限/身份检查完全未改动（仍由 `assertPermission(caller, "manage")` 与 `identity` 决定）。

### 2.4 展示

- `rteam show <name>`（文本）新增两行，放在 `Directory:` 之后：
  ```
  Configured model: deepseek/deepseek-flash   # 或 (not set)
  Configured thinking: high                   # 或 (not set)
  ```
- `rteam show <name> --json` 追加顶层 `configured: { provider?, modelId?, model?, thinking? }`（**纯新增字段**，原有 `employee.settings` 等结构不变 → 兼容）。
- `rteam` tool 的 `show` action 结果增加 `configuredModel` / `configuredThinking`（`null` 表示未设置）。
- **`status` 完全未改**：`MODEL` 仍是实际 session 值，`thinking` 列留给 TG2C。
- `readConfiguredBehavior` 的容错：非法/空值忽略（`defaultThinkingLevel: "banana"`、`defaultProvider: ""` 不会泄漏到展示）；只有 `defaultModel` 时 `model` = 裸 model id；只有 `defaultProvider` 时 `model` 为 undefined（provider 单独不可用）。

### 2.5 `changed` / `cacheInvalidation`

- `changed` 新增 `"thinking"`（仅当值实际变化）；`"model"` 语义不变。
- model 或 thinking 变化时，`cacheInvalidation` 追加：
  `Employee model/thinking override changed; running processes keep the previous value until their next chat/RPC start.`
  → 与计划 §1.4「下一次启动生效」和 TG1 结论（运行中进程不受配置变更影响）一致。
- 未改 `"settings"` 的既有判定逻辑，因此 thinking 变化仍会同时出现 `thinking, settings`（settings 文件确实变了）。

---

## 3. 测试与验证

命令（**未跑 `npm test`**，避免 pretest 重写已跟踪的 `dist/`）：

```bash
npm run typecheck                                        # tsc --noEmit，通过
npx tsx --test test/thinking.test.ts test/cli-thinking.test.ts test/operations.test.ts test/scaffold.test.ts test/agent-extension.test.ts
npx tsx --test test/*.test.ts                            # 全量
```

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | ✅ 无错误 |
| 新增/相关 5 个测试文件 | ✅ 全部通过（thinking 6、cli-thinking 2、operations 10、scaffold 8、agent-extension 10） |
| `npx tsx --test test/*.test.ts`（全量） | ✅ **134 tests / 134 pass / 0 fail**（38s） |

手工冒烟（临时目录 `/tmp/tg2a-check`，已删除，未触碰真实 `.rteam`）：

```
recruit alice --model deepseek/deepseek-flash --thinking high
  → settings: {..., defaultProvider: "deepseek", defaultModel: "deepseek-flash", defaultThinkingLevel: "high"}
show alice            → Configured model: deepseek/deepseek-flash / Configured thinking: high
show alice --json     → configured: {provider, modelId, model, thinking}
update alice --thinking low        → Changed: thinking, settings + cache 提示
update alice --clear-thinking      → 键被删除
update alice --thinking banana     → exit 1, INVALID_INPUT
update alice --thinking low --clear-thinking → exit 2, usage error
update alice --setting defaultThinkingLevel=banana → exit 1, 未写文件
update alice --setting defaultThinkingLevel=null   → 文件里保留 null（pi 语义）
update alice --thinking max --clear-model          → 两者独立生效
recruit bob --thinking banana      → exit 1, 未创建员工
```

> 关于 `test/cli.test.ts`：该文件跑的是现有 `dist/cli.js`（已跟踪的旧构建）。本轮**故意不编译 dist**，所以新 flag 的 CLI 覆盖放在 `test/cli-thinking.test.ts`，它用 `node node_modules/tsx/dist/cli.mjs src/cli.ts …` 直接跑 TypeScript 源码，既覆盖真实 CLI 路径又不依赖/污染 `dist`。TG3 做 `npm run compile` + `check-dist` 后，`test/cli.test.ts` 的 dist 用例会自然覆盖新 flag（届时可选择把 `cli-thinking` 的一部分并入）。

---

## 4. 未做 / 明确留给后续任务组

| 项 | 归属 | 说明 |
| --- | --- | --- |
| `session_start` 内 `pi.setModel` / `pi.setThinkingLevel` | TG2B | TG1 已批准为唯一权威应用器 |
| 不传 `--model` / `--thinking` flags（TG1 结论：与扩展组合会破坏持久化） | TG2B | 本组未加任何 flags |
| `RTEAM_APPLY_BEHAVIOR=0`（status 跳过应用） | TG2B | 本组未引入 |
| `RpcProcess` / `runTui` 行为参数 | TG2B | 未改 |
| `status` 的 `THINKING` 列、`status --json` 的 `thinking` / `configured*` | TG2C | **未改**，`status` 语义保持“实际 session 值” |
| README / `docs/acceptance.md` | TG3 | 未改文档（本报告即变更记录） |
| `dist/**` 编译、`check-dist`、`acceptance` | TG3 | 按任务要求不编译 |
| per-model thinking（`modelThinkingLevels` 的 CLI 入口） | 非目标 | 计划 §1.5；本组只写 `defaultThinkingLevel`，不碰 `modelThinkingLevels` |

---

## 5. 风险与注意事项

1. **`--setting defaultThinkingLevel=null` 与 `--clear-thinking` 语义不同**：前者保留 `null` 键（pi 视作未设置），后者删除键。两者都“不生效”，但文件形态不同。已在 `types.ts` 注释与报告说明；TG3 文档需写清。
2. **`changed` 里 `thinking` 与 `settings` 会同时出现**（settings 文件确实变化）。若 TG2C/TG3 想区分“行为变更”与“其他 settings 变更”，应以 `changed.includes("thinking")` / `"model"` 判断，不要只看 `settings`。
3. **非法值退出码**：`INVALID_INPUT` → 1（与 `parseModelSpec` 一致性）；flag 冲突 → 2（usage）。计划允许“INVALID_INPUT/usage error”两种，实测行为如上；若验收要求“所有参数错误都 =2”，需在 TG3 统一。
4. **agent tool 的 `recruit` 传 `clearThinking` 会报错**（而不是忽略）：这是有意的显式失败，避免调用方误以为清除了什么。
5. **`show` 展示的是配置值，不是运行值**：更新配置后 `show` 立刻变、`status` 不变（TG2B/TG2C 才让 status 反映实际值）。文档必须解释这一对语义，避免用户以为配置没生效。
6. **`dist/` 目前落后于 `src/`**：直到 TG3 执行 `npm run compile` 前，`rteam`（bin → `dist/cli.js`）**不会**有 `--thinking`。`npm test`/`pretest` 会重写 `dist`，本轮按要求未跑。检查 `git status` 可确认 `dist/` 未被修改。
7. 未新增依赖；`src/thinking.ts` 只依赖 `errors.ts`，无循环依赖（`types.ts` 用 `import type`）。

---

## 6. 进入 TG2B 的检查点

- [x] 员工 `settings.json` 已有权威的 `defaultThinkingLevel`，读侧有 `readConfiguredBehavior()` 可直接复用（TG2B 的扩展与 RpcProcess 都可调用）
- [x] 校验入口单一（`parseThinkingLevel`），TG2B 无需重复实现
- [x] `show` 已能展示 configured；TG2B 只负责让实际运行值追上它
- [x] `status` 未被本组污染（无 flags、无行为注入），TG2C 的 actual/configured 分离有干净基线
- [x] typecheck + 全量测试绿（134/134）
- [ ] TG2B 需新增：`agent-extension` 的 `session_start` 应用 + `RTEAM_APPLY_BEHAVIOR` gate + fake-pi 集成断言（**且不要加 `--model`/`--thinking` flags**）

**建议下一步**：TG2B 按 TG1 §5.3 执行——扩展为唯一应用器、`find()`/`setModel()===false` 时 warning + 保持当前模型、status 通过 env 跳过应用。
