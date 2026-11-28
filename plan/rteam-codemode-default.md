# rteam Codemode 默认开启计划

> 状态：**待用户批准执行**。目标：以后 `rteam recruit` / agent `recruit` 生成的新员工默认启用 pi 1.7 的 `codemode` 工具；现有员工不回填。宏观决策已按用户确认的“按推荐”落定。

## 1. 当前阶段目标与宏观共识

### 目标

新招募员工的 `settings.json` 默认工具集从：

```json
["read", "bash", "edit", "write"]
```

变为：

```json
["read", "bash", "edit", "write", "codemode"]
```

这样 `rteam chat` / `delegate` / `consult` / `compact` 启动时，最终 `--tools` allowlist 会包含 `codemode`，pi 1.7 会激活其 built-in codemode extension。

### 已确认的宏观决策（Q1–Q3 = A）

| 决策 | 结论 |
| --- | --- |
| 覆盖范围 | **只影响以后新招募的员工**；不回填、不迁移现有员工 |
| 默认落点 | 写入新员工 `settings.json` 的 `defaultTools`，使用 pi 原生语义 |
| 覆盖/关闭 | 显式自定义 settings 可覆盖；现有/新员工可用 `rteam update <name> --tool-deny codemode` 关闭；**不新增 CLI flag** |
| codemode 模式 | 不写 `codemode.mode`，沿用 pi 默认 `on`；不启用 `only` |
| 旧员工 | 保持原 `defaultTools`；需要时显式 `--tool-allow codemode` |

### 明确不做

- 不做现有员工批量迁移。
- 不新增 `--codemode` / `--no-codemode`。
- 不把 `codemode.mode` 改成 `only`，不隐藏直接工具。
- 不修改 Phase 3 的 chat presentation overlay 工具隔离逻辑（overlay 仍不继承 tools/codemode）。
- 不修改 pi 源码、不提高最低 pi 版本；只支持当前 pi 1.7.0。

## 2. 调研结论（无需独立探查任务组）

已核对 pi 1.7.0 文档与 dist 代码：

- `codemode` 是 built-in extension，默认注册为 inactive。
- `settings.defaultTools` 或 `--tools` 中出现 `codemode` 即可激活；`defaultTools` 的 plain name 列表会替换 base set。
- pi 默认 `codemode.mode = "on"`：其他工具仍直接声明，codemode 额外可用。
- rteam 的 `computeToolAllowlist()` 已将 `codemode` 列入已知 built-in extension tool，不会产生 `tool-unknown` 警告。
- `chat` / `runtime` 已把 allowlist 逐项传给 `--tools`，因此不需要新增启动参数或扩展逻辑。

因此本阶段没有阻塞性的“需要先探查才能决策”的节点。真实 pi 冒烟验证放在 TG2 内完成；如果冒烟发现 codemode 无法在 strict `--tools` 下激活，按异常机制停止并重新规划。

## 3. 微观决策授权范围

执行 AI 可自行决定：

- 具体常量/辅助函数命名（例如是否新增 `DEFAULT_EMPLOYEE_TOOL_NAMES`）。
- 测试用例拆分、断言写法、fixture 组织。
- 文档措辞、README 段落位置、示例命令细节。
- 是否在 `show` / `recruit` 输出中增加非必要的可读性文本。

执行 AI **不得**自行改变：

- 上述宏观决策（范围、落点、关闭语义、mode、旧员工不回填）。
- 现有员工 settings 的自动迁移。
- 新增 CLI 参数或改变 agent tool schema 的兼容性。
- Phase 3 presentation overlay 的隔离语义。

## 4. ⚠️ 异常与变动汇报机制

**计划赶不上变化。** 如果执行过程中发现：

- pi 1.7 无法通过 `defaultTools` / `--tools` 激活 codemode；
- codemode 与 rteam 的 strict `--tools`、rteam-agent 扩展或 presentation overlay 冲突；
- 默认改动会导致现有测试/既有员工行为出现非预期变化；
- 需要新增依赖、提高 pi 版本或修改宏观决策；

**立即停止后续执行，向用户汇报具体冲突点**，不要自行扩大方案。用户会转交给规划 AI 重新规划。

## 5. 任务分组与难度评级

### 📦 任务组 1：默认配置与 allowlist 契约（⭐⭐ 中等）

**目标**：让新员工默认获得 codemode，同时不改变现有员工和 overlay 语义。

**行动项**：

- [ ] `src/scaffold.ts`：将 `defaultEmployeeSettings()` 的 `defaultTools` 改为 `[...DEFAULT_TOOLS, "codemode"]`；保留 `neutralToolDefaults` 为 4 项中性基线（不要顺手改它，它是导出的兼容 API）。
- [ ] 保持 `employee.json` 的 `tools` 默认仍为 `{ allow: [], deny: [], extensions: ["rteam"] }`；codemode 是 pi built-in extension tool，不放进 `tools.extensions`。
- [ ] 确认 `computeToolAllowlist()` 对新员工返回 `read,bash,edit,write,codemode,rteam`，且无 `tool-unknown` 警告。
- [ ] 单元测试：
  - `test/scaffold.test.ts`：默认 settings 的 `defaultTools` 含 `codemode`；`neutralToolDefaults` 仍为 4 项。
  - `test/operations.test.ts`：更新默认 allowlist 期望（原 `read,edit,write,rteam` → 含 `codemode`）。
  - `test/tools.test.ts`：如有必要补一个“默认员工设置 → 包含 codemode”的契约测试。
  - 现有 `test/chat-presentation*.test.ts` 的 overlay 期望保持 4 项；若因默认变化失败，先检查是否误改了 overlay 语义。

**完成标准**：typecheck 通过；TG1 相关测试通过；默认 recruit 的 settings 与 allowlist 断言稳定。

---

### 📦 任务组 2：CLI / agent / runtime 集成与真实 pi 冒烟（⭐⭐ 中等）

**目标**：证明 codemode 不只在单元测试里存在，而是真的进入新员工的启动 allowlist，并在 pi 1.7 下可用。

**行动项**：

- [ ] CLI `rteam show <name>` / `show --json`：新员工 allowlist 含 `codemode`；现有员工不受影响。
- [ ] `test/cli.test.ts` 或新测试：recruit 后 show/allowlist 断言；`update --tool-deny codemode` 后 allowlist 移除该工具。
- [ ] 更新 fake-pi 集成测试（`test/cli.test.ts` / `test/runtime.test.ts`）：
  - recruit 默认员工后，delegate/consult/status/chat 的 fake-pi start 日志里 `--tools` 含 `codemode`；
  - 明确断言旧员工（手工写入 4 项 `defaultTools`）不会被自动补 codemode；
  - `--tool-deny codemode` 后启动日志不含 codemode。
- [ ] **真实 pi 1.7 冒烟**（使用 `/tmp` 临时 profile，不启动裸 TUI）：
  - 用新默认创建的员工启动一次 RPC/`consult` 或等价 headless 路径；
  - 确认启动无 tool 解析错误，且 codemode 可用（例如让脚本调用 `read`/`bash`，或从 RPC 状态/工具声明中确认 codemode 已激活）；
  - 确认 `codemode.mode` 仍为 `on`，read/write/edit/bash 仍直接声明；
  - 记录命令、模型、结果；若模型不稳定导致无法判定，至少验证 pi 启动与工具注册无错误，并明确标注“未证明脚本执行”。
- [ ] 不运行裸 TUI；不修改 `.rteam/`。

**完成标准**：fake-pi 集成断言通过；真实 pi 冒烟有可复现记录；没有新增启动参数。

---

### 📦 任务组 3：文档、验收与发布检查（⭐ 简单）

**目标**：让用户知道默认变化、如何关闭、旧员工如何 opt-in，并留下可复查的验收矩阵。

**行动项**：

- [ ] `README.md`：
  - Tool allowlists 章节注明新员工默认 `defaultTools` 为 5 项，codemode 是 pi built-in extension tool；
  - recruit 示例/说明补“默认开启 codemode”；
  - 写明关闭方式：`rteam update <name> --tool-deny codemode`；
  - 写明旧员工 opt-in：`rteam update <name> --tool-allow codemode`；
  - 说明 `codemode.mode` 默认 `on`，本阶段不强制 `only`。
- [ ] `docs/acceptance.md`：增加本次改动的自动化检查与手工 TUI 检查（手工项标 ⏳ pending，不能伪报通过）。
- [ ] `plan/rteam-codemode-default-report.md`：执行报告，记录改动文件、测试命令/结果、真实 pi 冒烟证据、风险与未覆盖项。
- [ ] 验证命令：
  - `npm run typecheck`
  - `npx tsx --test test/*.test.ts`（不要跑 `npm test`，pretest 会重写已跟踪 dist）
  - `npm run compile`
  - `npm run check-dist`
  - 必要时 `npm run release:check` / `npm run acceptance`
- [ ] 不 commit；完成后等待用户确认。

**完成标准**：文档与验收矩阵一致；全套检查通过或明确列出未跑项；工作区只包含本阶段相关改动。

## 6. 验收清单（执行后应能回答）

- [ ] 新 recruit 的 `settings.json` 有 `codemode`，`show` 的 allowlist 也有。
- [ ] `chat` / `delegate` / `consult` / `compact` 启动的 `--tools` 含 `codemode`。
- [ ] 现有员工不被自动修改。
- [ ] `update --tool-deny codemode` 能关闭；`update --tool-allow codemode` 能让旧员工开启。
- [ ] `settings.defaultTools` 的显式覆盖仍然优先（不强制注入）。
- [ ] Phase 3 overlay 的 tools/codemode 隔离没有被破坏。
- [ ] 真实 pi 1.7 无 tool 解析/激活错误；codemode 冒烟结果已记录。
- [ ] 手工 TUI 项明确标 pending，未伪报通过。

## 7. 风险与注意事项

1. **Codemode 会扩大员工能力面**：脚本可调用所有 active 工具，包括 `rteam`。委派任务“不得调用 rteam 工具”仍是提示级约束，权限系统仍是最终边界；文档应提醒。
2. **上下文成本**：codemode 的工具声明会占用系统提示 token；这是用户明确要的默认行为。
3. **旧员工不一致**：新员工有 codemode、旧员工没有，是刻意选择；文档必须给出 opt-in 命令。
4. **覆盖语义**：如果调用方通过 programmatic `recruit` 传入自定义 `settings.defaultTools`，显式值覆盖默认（符合 Q2=A）；不要偷偷合并 codemode。
5. **关闭后 settings 仍显示 codemode**：`--tool-deny` 只改 `employee.json.tools.deny`，最终 allowlist 才反映关闭；`show` 同时展示 settings 与 allowlist 时需避免误导。
6. **真实模型不稳定**：冒烟若模型未调用 codemode，不要把“未证明执行”写成“已验证可用”。

## 8. 建议执行顺序与时间盒

1. TG1（约 10–15 分钟）→ 2. TG2（约 15–20 分钟，含一次真实 pi 冒烟）→ 3. TG3（约 10 分钟）→ 汇报。
2. 任何一步触发 §4 异常条件，立即停止并汇报。
3. 完成后由用户决定是否 commit。
