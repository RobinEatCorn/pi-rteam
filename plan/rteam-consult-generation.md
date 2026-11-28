# rteam 按代咨询（Consult Generation）计划

> 状态：**TG1/TG2/TG3 已完成（161/161 测试，typecheck/compile/check-dist/acceptance 通过）；真实 TUI/真实模型手工项 pending；未 commit。**
> 前置调查：`plan/consult-ancestor-generation-investigation.md`。
> 目标：`rteam consult` 与员工侧 `rteam` 工具支持显式选择目标员工的 generation，默认仍读当前代；旧代只提供消息历史，当前员工配置仍权威。

## 1. 当前阶段目标与宏观共识

### 目标

现在：

```text
rteam consult <target...> --question <text>
```

固定读取每个目标的 `employee.currentGenerationPath`，不支持选择旧代。

目标行为：

```text
rteam consult <target...> --question <text> [--generation <n>]
```

- 省略 `--generation`：保持现状，读目标当前代。
- 指定 `--generation N`：读目标已存在的 generation N（current 或 archived 均可）。
- 员工侧 tool：

```json
{ "action": "consult", "target": "alice", "question": "...", "generation": 1 }
```

- `generation` 省略：当前代。
- 默认不改变现有 consult 的权限、identity、snapshot、临时目录、不写目标 session 等语义。

### 已确认宏观决策

| 决策 | 结论 |
| --- | --- |
| 目标范围 | **任意目标（含自己）**；`consult <target> --generation N` 统一规则 |
| 权限 | **沿用现有 `consult` 权限**；不新增权限；显式 `--generation` 是额外意图门槛 |
| 选择器 | **只接受 generation index**；省略 = 当前代；不接受任意 `--session`/路径 |
| 非法代际 | 不存在/缺失/损坏直接报错；**绝不静默回退当前代** |
| 配置语义 | 旧代只提供消息历史；当前员工 model/thinking/tools/system prompt 仍权威 |
| self-consult | 保持允许；可以咨询自己的祖先代；默认仍当前代 |

### 明确不做

- 不新增 `--session`、不暴露任意路径、不允许 `../` 或绝对路径。
- 不新增 `consultHistory` 等权限，不做权限迁移。
- 不复现旧代的 model/thinking/tools 配置；不修改 Phase 4 的员工配置权威模型。
- 不修改 `history` 的只读元数据语义；不把旧代内容批量塞进当前 session。
- 不改变 CLI/agent 的多目标并发、失败隔离、snapshot 临时目录清理。
- 不修改 pi 源码、不提高最低 pi 版本。

## 2. 现状与设计依据

调查结论（详见调查报告）：

- `src/runtime.ts` 的 `consultEmployee()` 现在无条件使用
  `snapshotSession(employee.currentGenerationPath)`。
- `ConsultInput` 只有 `question` / `from`；CLI 无 `--generation`；agent tool schema 无 generation。
- `employee.metadata.generation.generations` 已保存 `{ index, file, status, parentFile, ... }`；`inspectGeneration()` 可检查存在性/有效性。
- `consultMany()` 对每个 target 单独调用 `consultEmployee()`，已有 per-target 错误隔离。
- consult 不取员工写锁；归档代文件不可变，当前代可能被并发写。现有 `snapshotSession()` 会截掉最后一个不完整 JSONL 行。
- self-consult 当前允许，无 self 拒绝；本功能不改变这一点。

本阶段没有需要独立探查的阻塞节点；调查已经给出代码路径，TG1 只做实现与验证。

## 3. 详细设计

### 3.1 公共类型与结果

`src/runtime.ts`：

```ts
export interface ConsultInput {
  question: string;
  from?: string;
  /** 1-based generation index. Omitted = target's current generation. */
  generation?: number;
}

export interface ConsultResult {
  target: string;
  from: string;
  /** Actual generation whose snapshot was consulted. */
  generation: number;
  text: string;
  usage: RpcUsage;
  stopReason?: string;
  aborted: boolean;
  elapsedMs: number;
  uiWarnings: string[];
}
```

- `ConsultInput.generation` 是可选 index，不是路径。
- `ConsultResult.generation` 必须反映**实际**被快照的代；即使调用方省略，也回填当前代。
- `consultMany()` 继续原样透传 `input`；每个 target 独立解析自己的 generation。

### 3.2 Generation 解析器

在 `src/runtime.ts`（或 `src/generation.ts` 中一个薄 helper）增加内部函数，建议签名：

```ts
function resolveConsultGeneration(
  employee: LoadedEmployee,
  requested: number | undefined,
): { index: number; sourcePath: string };
```

规则：

1. `requested === undefined`：
   - 使用 `employee.metadata.generation.current` 与 `employee.currentGenerationPath`；
   - `loadEmployee()` 已验证当前文件存在；保持现状。
2. `requested` 提供：
   - 必须是安全正整数（`Number.isSafeInteger(n) && n >= 1`）；否则 `INVALID_INPUT`。
   - 在 `employee.metadata.generation.generations` 中按 `index` 查找；找不到 → `GENERATION_MISSING`，消息包含 target 与请求的 index。
   - 使用 `inspectGeneration(employee.employeeDir, record)` 检查：
     - `exists === false` → `GENERATION_MISSING`；
     - `valid === false` → `GENERATION_INVALID`，消息带 `record.file` 与 `inspection.error`；
   - 返回 `absolutePath` 与 `record.index`。
3. 不读取 `parentSession` 自动拼接；不递归合并祖先。
4. 不接受 `record.file` 之外的路径；`record.file` 已经由 metadata 校验为 `sessions/gen-XXXX.jsonl`。

`consultEmployee()` 改为先解析、再快照：

```ts
const resolved = resolveConsultGeneration(employee, input.generation);
const snapshot = snapshotSession(resolved.sourcePath);
// ...
return {
  target: targetName,
  from,
  generation: resolved.index,
  text,
  ...
};
```

### 3.3 CLI

`src/cli.ts`：

- `CONSULT_USAGE` 增加：

```text
--generation <n>         Consult a specific 1-based generation (default: current)
```

- option 表增加 `generation: { type: "string" }`。
- `runConsult()`：
  - 读取 `getString(parsed.values, "generation")`；
  - 仅当提供时调用 `parsePositiveInteger(value, 1, "Generation")`；
  - 传给 `consultMany(..., { question, from, ...(generation === undefined ? {} : { generation }) }, ...)`。
- 人类输出在 `--- <target> ---` 行体现实际代，例如：
  ```text
  --- alice (generation 2) ---
  ...
  usage: ...
  ```
  或紧随其后输出 `generation: 2`；具体排版由执行 AI 决定，但必须让用户看到实际 consulted generation。
- `--json` 自动包含 `ConsultResult.generation`。
- 保持 `--from`、`--concurrency`、`--timeout` 不变。

### 3.4 员工侧 `rteam` 工具

`src/agent-extension.ts`：

- `RTEAM_TOOL_SCHEMA` 增加：
  ```json
  "generation": { "type": "integer", "minimum": 1 }
  ```
  保持 `additionalProperties: false`。
- consult 分支读取 integer（新增 `positiveIntegerParam` 或复用 `numberParam` + 校验）：
  - 非整数、0、负数 → `INVALID_INPUT`；
  - 透传 `{ question, from: identity.employee, generation? }`。
- `formatConsult()` 的文本结果增加实际代，例如：
  ```text
  alice: <answer>
  [generation 2; <usage>]
  ```
  `details.result` 已包含 `generation`；不要只放在文本里而漏掉 JSON。
- delegate/compact/recruit/update 等其他 action 不接受/不消费 `generation`（schema 允许字段但分支忽略，保持现有宽容风格；或额外拒绝，执行 AI 可自行选择，但不要改变无关 API）。

### 3.5 多目标语义

`rteam consult alice bob --generation 3`：

- 对每个 target 独立解析 generation 3；
- 有 gen 3 的目标成功，没有的目标报 `GENERATION_MISSING`；
- 继续使用现有 `consultMany()` 的 per-target 错误隔离：成功者返回结果，失败者返回 error；
- 不做“全局预检，任一缺少就全失败”，因为这会改变现有 consultMany 的失败隔离语义。

### 3.6 配置语义

- 旧代 session 只作为消息历史快照。
- `rpcOptions()` 仍使用当前员工的 model/thinking/tools/settings；`rteam-agent` 扩展仍在 `session_start` 应用当前模型/thinking。
- 不读取旧代的 `model_change` / `thinking_level_change` 作为当前配置；旧记录只作为 session 内容的一部分。
- 不把旧代的工具声明、system prompt 或扩展状态恢复为当前运行环境。

## 4. 微观决策授权范围

执行 AI 可自行决定：

- 解析 helper 放在 `runtime.ts` 还是 `generation.ts`；是否导出（建议不导出，除非测试需要）。
- 具体错误文案、CLI 人类输出排版（`--- target (generation N) ---` 或单独行）。
- 是否新增 `positiveIntegerParam` 辅助函数，还是内联校验。
- 测试用例拆分、fake-pi 如何回显 snapshot 内容、fixture 组织。
- 文档措辞和 acceptance 表格排版。

执行 AI **不得**自行改变：

- 上述宏观决策（目标范围、权限、只接受 index、硬错误、当前配置权威）。
- 新增 `--session` / 任意路径 / 自动回退当前代。
- 旧员工/旧代批量迁移。
- consult 的 snapshot/不写目标/无锁语义。
- 其他 action 的 generation 语义。

## 5. ⚠️ 异常与变动汇报机制

**计划赶不上变化。** 如果执行中发现：

- 旧代 session 无法被 pi 正常加载（例如缺少 header、parentSession 处理异常）；
- `inspectGeneration()` 对 archived 代返回不可用，或快照/清理逻辑有隐藏假设；
- 按代 consult 会破坏现有 snapshot/锁/多目标并发语义；
- CLI/agent schema 变更导致无关 action 回归；
- 需要新增权限、改变“当前配置权威”或引入路径参数；

**立即停止后续执行，向用户汇报具体冲突点**，不要自行扩大方案。用户会转交规划 AI 重新规划。

## 6. 任务分组与难度评级

### 📦 任务组 1：runtime 解析与类型（⭐⭐ 中等）

**目标**：内部 API 支持 `generation`，按 index 解析、校验、快照，结果回填实际代。

**行动项**：

- [ ] `src/runtime.ts`：扩展 `ConsultInput` / `ConsultResult`。
- [ ] 增加 `resolveConsultGeneration()`（默认 current；显式 index 查找/校验；硬错误）。
- [ ] `consultEmployee()` 改为 snapshot 解析出的 source；返回 `generation`。
- [ ] 保持 `consultMany()` 透传与 per-target 隔离。
- [ ] 单元/集成测试：
  - 默认读 current，`result.generation === current`；
  - compact 出 gen1/gen2 后，显式 `generation: 1` 读 gen1、`generation: 2` 读 gen2；
  - self-consult `generation: 1` 成功；
  - 不存在 index → `GENERATION_MISSING`；
  - 0 / 负数 / 非整数 → `INVALID_INPUT`；
  - 缺失/损坏旧代文件 → `GENERATION_MISSING` / `GENERATION_INVALID`；
  - 目标当前 session 的 hash/mtime 不变；
  - 显式代际的快照内容确实来自旧代（fake-pi 回显 marker 或等价证据）。

**完成标准**：runtime 测试通过；默认行为与现有 consult 测试一致。

---

### 📦 任务组 2：CLI 与 agent tool 接口（⭐⭐ 中等）

**目标**：把 generation 暴露给 CLI 和员工侧工具，并保持旧调用兼容。

**行动项**：

- [ ] `src/cli.ts`：`--generation <n>` 解析、usage、透传、人类输出显示实际代。
- [ ] `src/agent-extension.ts`：schema 增加 `generation`；consult 分支读取/校验/透传；`formatConsult` 显示实际代。
- [ ] 测试：
  - CLI `--generation 1` → JSON `generation: 1`；人类输出包含 generation；
  - CLI 省略 → 当前代；
  - CLI `--generation 0` / `abc` → exit 2；
  - CLI 不存在 index → exit 1 + 可读错误；
  - 多目标同 index：有该代的目标成功、没有的目标失败（per-target 隔离）；
  - agent tool schema 接受合法 integer；0/负数/非整数被拒；
  - agent consult 的 `details.result.generation` 正确；
  - self-consult ancestor 通过 agent tool 成功（权限允许时）；
  - 未传 generation 的现有 agent consult 测试仍通过。

**完成标准**：CLI/agent 测试通过；现有 consult 调用不破坏；没有新增 `--session`/路径参数。

---

### 📦 任务组 3：文档、验收与发布检查（⭐ 简单）

**目标**：说明 API、默认值、错误语义、权限/隐私边界，并留下验收证据。

**行动项**：

- [ ] `README.md`：
  - consult options 增加 `--generation <n>`；
  - 说明默认 current、仅 index、硬错误、不自动合并祖先；
  - 说明旧代只提供消息历史，当前 model/thinking/tools 仍权威；
  - 说明 self-consult 允许，读指定代；
  - 安全提示：按代 consult 可看到 compact 掉的历史内容，仍由 `consult` 权限控制。
- [ ] `docs/acceptance.md`：新增“Consult generation”章节（自动化表 + 手工 TUI 项；手工项标 ⏳ pending）。
- [ ] `plan/rteam-consult-generation-report.md`：执行报告（改动、测试、fake-pi/真实 pi 证据、风险、未覆盖项）。
- [ ] 验证：
  - `npm run typecheck`
  - `npx tsx --test test/*.test.ts`（不要跑 `npm test`）
  - `npm run compile`
  - `npm run check-dist`
  - 必要时 `npm run release:check` / `npm run acceptance`
- [ ] 不 commit；等待用户确认。

**完成标准**：文档与实现/测试一致；全套检查通过；手工 TUI 项明确 pending。

## 7. 验收清单

- [ ] `rteam consult alice --question q` 仍读当前代，输出 `generation` 为当前代。
- [ ] `rteam consult alice --question q --generation N` 读取目标 generation N；N 可以是 archived 或 current。
- [ ] self-consult `--generation N` 读取自己的该代，不要求先切成 current。
- [ ] 不存在/缺失/损坏的 generation 硬错误，不静默回退。
- [ ] CLI/agent 都不接受 `--session` 或任意路径；只接受 index。
- [ ] 多目标按各自 generation 解析，失败隔离。
- [ ] 旧代内容只作为消息历史；当前 model/thinking/tools 仍生效。
- [ ] 目标 session 不被修改；snapshot 临时目录清理。
- [ ] 现有 `consult` 权限模型不变；没有新增权限/迁移。
- [ ] 手工 TUI 项明确 pending，未伪报通过。

## 8. 风险与注意事项

1. **历史内容暴露**：`--generation` 可读 compact 掉的旧上下文，绕过 compaction 的收敛效果；现有 `consult` 权限成为唯一边界。文档必须明确；若后续要更严格，再考虑独立权限。
2. **旧代文件生命周期**：归档代可能被手工清理/损坏；`inspectGeneration()` 前置校验，错误要可操作。
3. **旧 session 的陈旧配置**：旧代可能记录旧 model/tools/thinking；本设计只取消息历史，当前配置权威；文档要说明，避免用户误以为“回到当时环境”。
4. **当前代半写**：consult 无锁；现有 `snapshotSession()` 截断残缺尾行。显式 archived 代通常更稳定；不要为按代 consult 擅自加锁，改变现有并发语义。
5. **多目标语义**：同一 `--generation N` 应用到所有目标；缺少该代的目标失败，其他成功。与现有 `consultMany` 一致，但用户可能误以为全有或全无；文档要写清。
6. **结果审计**：`ConsultResult.generation` 必须回填实际代；CLI/agent 文本和 JSON 都要可见，否则无法证明读的是哪一代。
7. **API 兼容**：`ConsultResult` 新增字段是 additive；CLI 人类输出新增 generation 文本可能影响脚本解析，需在 README/acceptance 注明。
8. **旧代快照的 parentSession**：pi 只加载当前文件，不递归父 session；不要依赖 `parentSession` 自动合并。

## 9. 建议执行顺序与时间盒

1. TG1（约 15–20 分钟）→ 2. TG2（约 15–20 分钟）→ 3. TG3（约 10–15 分钟）→ 汇报。
2. 任何一步触发 §5 异常条件，立即停止并汇报。
3. 完成后由用户决定是否 commit。
