# Phase 4 · TG2C 报告：status 的 thinking 展示与只读语义

> 结论：**TG2C 完成**（Phase 4 全部任务组现已实现）。
> `status` 现在同时展示 **actual**（`thinking`，来自 pi `get_state`）与 **configured**（`configuredModel` / `configuredThinking`，来自员工 `settings.json`），人类表格新增 `THINKING` 列；`status` 仍然是**只读**：`applyBehavior=false`（env `RTEAM_APPLY_BEHAVIOR=0`），且不传任何 `--model`/`--thinking`。

- 对应计划：`plan/rteam-phase-4-model-thinking.md` §4 TG2C
- 依赖：TG2A（`readConfiguredBehavior`、`show` 的 configured）、TG2B（ext 应用 + env gate）

---

## 1. 改动

| 文件 | 改动 |
| --- | --- |
| `src/runtime.ts` | `EmployeeStatus` 新增 `thinking?`（actual）、`configuredModel?`、`configuredThinking?`（display-only）；`getEmployeeStatus` 用 `readConfiguredBehavior(employee.settings)` 填充，**仅非空时写入**（保持 JSON 兼容）；只读路径完全不变（仍 `rpcOptions(employee, tools, options, false, false)`） |
| `src/cli.ts` | status 人类表头与行：`NAME ACTIVE BUSY GEN MODEL **THINKING** CONTEXT ACTIVITY`；error 行同步补一列 `-`；`status --json` 自然带出新字段（未加包装） |
| `test/runtime.test.ts` | 既有 status 用例补 `thinking === "off"` + configured 为 undefined；新增 1 个用例：configured 与 actual 不同时两者都能读到，且 fake-pi 日志显示 `applyBehavior=0`、args 无 `--model`/`--thinking` |
| `test/cli-thinking.test.ts` | 新增 1 个 src-based CLI 用例：`status --json` 的 `thinking` + `configured*`、人类表格表头与列位置、fake-pi 日志 gate=0 且无行为 flags |

未改动：`dist/**`、`.rteam/**`、员工 profile、计划文件、`show`（TG2A 已展示 configured，与 status 字段互补不重复）、TG2A/TG2B 的任何语义。

---

## 2. 语义（actual vs configured）

| 字段 | 来源 | 含义 |
| --- | --- | --- |
| `model` | `RpcState.model`（pi `get_state`） | 会话**实际**模型（已有字段，语义未变） |
| `thinking` | `RpcState.thinkingLevel` | 会话**实际**思考级别（新增） |
| `configuredModel` | `settings.defaultProvider/defaultModel` | 员工**配置**的模型（新增，展示用） |
| `configuredThinking` | `settings.defaultThinkingLevel` | 员工**配置**的思考级别（新增，展示用） |

- 未配置时字段**不存在**（不是 `null`/`""`），因此 `status --json` 对既有消费者完全向后兼容。
- `configuredModel` 复用 TG2A 的 `readConfiguredBehavior`：`provider + model` → `provider/model`；只有 `defaultModel` → 裸 id；只有 `defaultProvider` → 不产出（provider 单独不是可用 model spec）；非法 `defaultThinkingLevel` 忽略。
- 更新配置后：`show` 立即反映 configured；`status` 的 actual 保持不变，直到下一次 chat/RPC 启动由扩展应用（TG2B）。这正是 Q1=A + Q2=A 的预期分工。

### 2.1 只读保证（三层）

1. `getEmployeeStatus` → `rpcOptions(..., ensureExtension=false, applyBehavior=false)` → `RpcProcess` 强制 `RTEAM_APPLY_BEHAVIOR=0`；
2. 扩展在 `behaviorApplyEnabled()` 为 false 时**整体 return**（不读 settings、不调 setModel/setThinkingLevel）；
3. `rpcOptions` 从不生成 `--model`/`--thinking`（`grep` 全仓库无此参数）。

测试显式断言第 1、3 层（fake-pi `start` 日志：`applyBehavior === "0"`，args 不含行为 flags）。

---

## 3. 测试

```bash
npm run typecheck                                                    # ✅
npx tsx --test test/runtime.test.ts test/cli-thinking.test.ts        # ✅
npx tsx --test test/*.test.ts                                        # ✅ 145/145 pass (≈45s)
```

- 基线 143 → 现 **145**（+1 runtime status/configured，+1 CLI status 展示与只读）。
- 未跑 `npm test` / `npm run compile`（pretest 会重写已跟踪的 `dist/`）。
- `git status`：仅 `src/cli.ts`、`src/runtime.ts`、`test/runtime.test.ts`、`test/cli-thinking.test.ts` 变更；`dist/`、`.rteam/`、`plan/` 无变更。

> **关于 `test/cli.test.ts`**：该文件执行 `dist/cli.js`（已跟踪的旧构建），本轮按要求不编译 dist，因此“status 表格/字段”的 CLI 断言放在 `test/cli-thinking.test.ts`（用 `node node_modules/tsx/dist/cli.mjs src/cli.ts` 直接跑 TS 源码），既覆盖真实 CLI 路径又不依赖 `dist`。TG3 `npm run compile` 后可在 `test/cli.test.ts` 增补同样的 dist 级断言。

CLI 实际输出（src-based 用例中断言）：

```
NAME	ACTIVE	BUSY	GEN	MODEL	THINKING	CONTEXT	ACTIVITY
alice	yes	no	1	fake/fake-model	off	1.8%	-
```

```json
[{"target":"alice","status":{"model":"fake/fake-model","thinking":"off",
  "configuredModel":"p/m","configuredThinking":"high", "...":"..."}}]
```

---

## 4. 风险 / 未做

| 项 | 说明 |
| --- | --- |
| 表格列顺序变化 | `THINKING` 插在 `MODEL` 之后，`CONTEXT`/`ACTIVITY` 右移一列。任何解析 `rteam status` 人类输出的脚本需要更新（`--json` 不受影响，字段纯新增）。已在报告声明显式提示；TG3 文档需写明 |
| `status` 的 actual 可能“滞后” | 更新配置后、下一次启动前 `status` 仍显示旧 actual，这是设计（只读）；`configured*` 与 `show` 用于回答“配置是什么” |
| 编译 `dist/**` | 未做（按要求）；TG3 负责 `npm run compile` / `check-dist` / `acceptance`，此时 `rteam` bin 才会有本阶段全部改动 |
| `status --all` 多员工 | 复用同一 `getEmployeeStatus`，每行都带 thinking/configured；无额外路径 |
| `rteam` agent tool | tool 的 actions 中没有 `status`，无需同步；`show` 的 configured 字段在 TG2A 已加 |

---

## 5. Phase 4 状态

| 任务组 | 状态 | 报告 |
| --- | --- | --- |
| TG1 探查 | ✅ | `plan/rteam-phase-4-task-group-1-report.md` |
| TG2A 配置/CLI/API/展示入口 | ✅ | `plan/rteam-phase-4-task-group-2a-report.md` |
| TG2B 扩展应用 + env gate | ✅ | `plan/rteam-phase-4-task-group-2b-report.md` |
| TG2C status 展示与只读 | ✅ | 本报告 |
| TG3 测试/文档/验收（含 `dist` 编译、README、`docs/acceptance.md`、真实 TUI 手工验收） | ⬜ 未开始 | — |

验收标准自检（§5）：
1. 已有 session 生效 — TG2B 真实 pi 1.7.0 端到端验证 ✅
2. thinking 生效 — 同上（`thinking_level_change` 落盘、clamp 交给 pi）✅
3. thinking 入口完整（CLI / agent tool / `--clear-thinking` / 校验 / show+status 展示）✅
4. 范围一致（chat/delegate/consult/compact 同配置；status 不传行为 flags）✅
5. status 只读（gate=0；仅 pi 既有“补写 thinking metadata”行为）✅
6. 不破坏 Phase 3（overlay/`--no-user-settings`/handoff/session 路径/tool allowlist/identity 未改）✅
7. 测试/文档 — 测试 145/145；README/`docs/acceptance.md` 待 TG3 ⬜
8. 兼容性（仅依赖 pi 1.7.0 已发布 API，未改 pi 源码）✅
