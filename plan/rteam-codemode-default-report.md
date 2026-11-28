# Codemode 默认开启执行报告

> 计划：`plan/rteam-codemode-default.md`（用户已批准）。
> 状态：**TG1 / TG2 / TG3 全部完成；未 commit。**
> 结论：新招募员工默认获得 `codemode`；现有员工不回填；真实 pi 1.7 冒烟 **PASS**（含 codemode 脚本调用 `read`/`bash`）。

---

## 1. 宏观决策落实

| 决策 | 落实 |
| --- | --- |
| 只影响以后新招募的员工 | ✅ `defaultEmployeeSettings()` 改为 5 项；无迁移代码、无回填逻辑 |
| 默认落点 = `settings.defaultTools` | ✅ `["read","bash","edit","write","codemode"]` |
| 关闭/覆盖用现有机制 | ✅ `--tool-deny codemode` 关闭；`--tool-allow codemode` 旧员工 opt-in；未新增 CLI flag |
| `codemode.mode` 不写 | ✅ settings 中无 `codemode` 键 → pi 默认 `on`；未用 `only` |
| 不动 Phase 3 overlay 隔离 | ✅ 仅更新了两处 overlay 测试期望值（含义变为“员工自身设置生效、不继承 operator”） |

`employee.json.tools` 仍为 `{ allow: [], deny: [], extensions: ["rteam"] }`：codemode 是 pi built-in extension tool，不放进 `extensions`。

---

## 2. 改动文件

| 文件 | 变更 |
| --- | --- |
| `src/scaffold.ts` | +13/−2：新增 `DEFAULT_EMPLOYEE_TOOL_NAMES = [...DEFAULT_TOOLS, "codemode"]`；`defaultEmployeeSettings()` 使用它（返回新数组）；`neutralToolDefaults` 保持 4 项并加注释说明它是中性基线 |
| `test/scaffold.test.ts` | +37/−1：recruit 后 `settings.defaultTools` 为 5 项、`tools.extensions` 仍为 `["rteam"]`；新增契约测试（`DEFAULT_EMPLOYEE_TOOL_NAMES` 5 项 / `neutralToolDefaults` 4 项 / 默认设置是独立副本 / allowlist 无 `tool-unknown`） |
| `test/operations.test.ts` | +2/−2：默认 allowlist 期望含 `codemode` |
| `test/runtime.test.ts` | +72：`launchedTools()` helper；delegate/consult/status 的 fake-pi start 日志 `--tools` 含 codemode 且 `read/bash/edit/write/rteam` 仍在、且无 `--codemode`/`--no-codemode`/`--model`/`--thinking`；旧员工（手写 4 项）与 `--tool-deny codemode` 员工不含 codemode |
| `test/cli-codemode.test.ts` | 新增（2 测试）：recruit→`show`/`show --json` 含 codemode 且零 allowlist 警告；deny 后有效 allowlist 移除（settings 仍含）；allow 让旧员工开启且不改其 `settings.json`；显式 `--setting defaultTools=[...]` 仍然优先（不注入） |
| `test/chat-presentation.test.ts` / `test/chat-presentation-integration.test.ts` | 各 +2/−2、+3/−1：overlay `settings.json` 的 `defaultTools` 期望由“4 项”改为“员工自身的 5 项”，语义仍是“operator 的 `defaultTools: ["+codemode"]` 不被继承” |
| `README.md` | +48：`defaultTools` 语义补 recruit 默认值；新增 **“### Codemode”** 小节（模式、关闭、旧员工 opt-in、显式覆盖优先、能力边界）；Known limitations 加 2 条 |
| `docs/acceptance.md` | +83：新增 **§10 Codemode default**（自动化表、真实 pi 冒烟表、5 项 ⏳ 手工 TUI 项、边界说明） |
| `dist/scaffold.*` | 由 `npm run compile` 重新生成（计划 §5 TG3 要求），`check-dist` 通过 |

工作区未包含：`.rteam/`、员工 profile、`plan/rteam-codemode-default.md`（未改）、`plan/want.txt`（非本次产物，原本就是未跟踪文件）。

---

## 3. 测试与检查（真实结果，按顺序）

```
$ npm run typecheck
（无诊断）                                                    → exit 0

$ npx tsx --test test/*.test.ts
ℹ tests 151   ℹ pass 151   ℹ fail 0   ℹ duration_ms 55236      → exit 0

$ npm run compile
> tsc -p tsconfig.json && chmod +x dist/cli.js                → exit 0

$ npm run check-dist
check-dist: dist/ matches a clean build of src/.              → exit 0

$ npm run acceptance
acceptance: PASS                                              → exit 0
```

测试数 146（Phase 4 结束）→ **151**（+5：scaffold 契约 1、runtime 2、cli-codemode 2；operations/scaffold 期望同步更新）。

`dist` 构建产物冒烟：

```
$ node dist/cli.js recruit d1 --global-agent-dir ./ga && node dist/cli.js show d1 | grep '^Tools:'
Tools: read, bash, edit, write, codemode, rteam
```

未运行 `npm test`（pretest 会重写已跟踪 dist，按规则避免）。

---

## 4. 真实 pi 1.7 冒烟证据

方式：`/tmp/cm-smoke` 临时公司 + 临时 agent profile（`auth.json`/`models.json` 为只读符号链接），投放一个只在 `session_start` 记录 `pi.getActiveTools()` / `pi.getAllTools()` 的探针扩展；无裸 TUI。探查产物位于 `/tmp`，任务结束后已删除。

### 4.1 注册/声明（无需模型）

| 场景 | 启动 | 观测 |
| --- | --- | --- |
| 新员工（`rteam status` 真实启动，`--tools read,bash,edit,write,codemode,rteam`） | real pi 1.7 RPC | `activeTools = [read, bash, edit, write, codemode, rteam]`；`codemode` 已注册，exposure `model-only`（声明给模型、不可原生调用）；`read/bash/edit/write/rteam` 仍为 `direct` → `codemode.mode` 为默认 `on`，非 `only` |
| 旧员工（手写 4 项 `defaultTools`） | 同上 | `activeTools = [read, bash, edit, write, rteam]`，`codemode` **未注册** |
| `--tool-deny codemode` | 同上 | `activeTools = [read, bash, edit, write, rteam]`，`codemode` **未注册** |

`settings.codemode` 在员工 settings 中不存在，因此 pi 使用内置默认 `{ mode: "on", inlineBudget: 3000 }`（`pi/packages/coding-agent/src/core/settings-defaults.ts:61-64`）。

### 4.2 脚本执行（真实模型，PASS）

```
pi --agent-dir /tmp/cm-smoke/agent -na --tools read,bash,edit,write,codemode \
   --print --model deepseek/deepseek-v4-flash "<要求用 codemode 调用 bash/read>"
```

- 用例 A：模型调用 `codemode`，脚本 `const r = await tools.bash({command:"echo CODEMODE_SMOKE_OK"}); return r.output;` → 记录到嵌套 `bash` tool_call → 两者 `isError:false` → 回复 `CODEMODE_SMOKE_OK`，exit 0。
- 用例 B：脚本内 `Promise.all([tools.read(...), tools.bash({command:"wc -l < sample.txt"})])` → 记录到嵌套 `read` + `bash` tool_call → `isError:false` → 回复 `3`，exit 0。

结论：**PASS** —— codemode 在 rteam 的 strict `--tools` 下可激活、可执行脚本、脚本可调用 `read`/`bash`；未列出时完全不注册。

### 4.3 无新增启动参数

真实启动参数断言见 `test/runtime.test.ts`：所有 launch 都只有 `--tools <csv>`，不存在 `--codemode`/`--no-codemode`/`--model`/`--thinking`。

---

## 5. 风险与已知限制

1. **能力面扩大**：codemode 脚本可调用所有 active 工具，包括 `rteam`。“不得调用 rteam 工具”仍是提示级约束；权限系统与 allowlist 才是边界（README/acceptance 已写明）。
2. **上下文成本**：codemode 工具声明占用系统提示 token，属于用户明确选择的默认行为。
3. **新旧员工不一致**：旧员工保持 4 项是刻意选择；文档给出 `--tool-allow codemode` opt-in。
4. **关闭时的 warning**：`--tool-deny codemode` 会产生 `tool-conflict` 警告（“deny wins”），因为 `settings.defaultTools` 仍列出 codemode。这与 `--tool-deny bash` 的既有行为一致（已实测确认），不是本次引入的回归；已在 README/acceptance 说明。
5. **overlay 的 `defaultTools` 随员工设置变化**：Phase 3 overlay 合并员工自身 settings，所以新员工的 overlay 也带 codemode；隔离语义（不继承 operator 的 `defaultTools`）未改变，两处测试期望已按其真实语义改写，而非放宽断言。
6. **`employee.json.tools` 未变**：`show` 同时展示 settings 与有效 allowlist，deny 后两者不一致是预期（文档已说明）。

### 未做 / 未覆盖

- 未运行裸 TUI，5 项手工 TUI 验收在 `docs/acceptance.md` §10.3 标 **⏳ pending**。
- 未做现有员工批量迁移（计划明确不做）。
- 未验证 Windows 平台行为（与以往阶段一致）。
- 未提交 commit（等待用户确认）。
