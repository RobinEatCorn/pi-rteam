# 按代咨询（Consult Generation）执行报告

> 计划：`plan/rteam-consult-generation.md`（用户已批准）；前置调查：`plan/consult-ancestor-generation-investigation.md`。
> 状态：**TG1 / TG2 / TG3 完成；未 commit。**
> 结论：`rteam consult` 与员工侧 `rteam` 工具均支持可选 1-based generation index；默认当前代；非法/缺失/损坏为硬错误；旧代只提供消息历史，当前配置权威。

---

## 1. 宏观决策落实

| 决策 | 落实 |
| --- | --- |
| 任意目标（含自己） | ✅ `consult <target> --generation N` 统一规则；self-consult 读自己的旧代，未加 self 拒绝 |
| 沿用现有 `consult` 权限 | ✅ 未新增权限、未迁移 |
| 只接受 generation index | ✅ 无 `--session`/路径/`file:`；`--session`/`--path`/`--file` 仍为 unknown option（测试断言） |
| 非法代际硬错误 | ✅ `INVALID_INPUT` / `GENERATION_MISSING` / `GENERATION_INVALID`，无静默回退 |
| 旧代只提供消息历史 | ✅ `rpcOptions()` 仍用当前员工 model/thinking/tools；未读旧代 `model_change`，未合并 `parentSession` |
| self-consult 保持允许 | ✅ |

---

## 2. 改动文件

| 文件 | 行数 | 变更 |
| --- | --- | --- |
| `src/runtime.ts` | +62/−1 | `ConsultInput.generation?: number`；`ConsultResult.generation: number`（必填）；新增 `resolveConsultGeneration(employee, requested)`（默认 current；显式 index 校验 `Number.isSafeInteger(n) && n>=1` → `INVALID_INPUT`；按 `metadata.generation.generations[].index` 查找 → `GENERATION_MISSING`；`inspectGeneration()` 校验 exists/valid → `GENERATION_MISSING`/`GENERATION_INVALID`）；`consultEmployee()` 用解析后的 `sourcePath` 做 snapshot 并回填 `generation`；`consultMany()` 原样透传（per-target 解析与失败隔离不变） |
| `src/cli.ts` | +15/−2 | `CONSULT_USAGE` 加 `--generation <n>`；option 表加 `generation`；新增 `parseOptionalPositiveInteger()`（仅提供时校验，否则 exit 2）；透传；人类输出 `--- <target> (generation N) ---`；`--json` 自然包含 `result.generation` |
| `src/agent-extension.ts` | +18/−2 | schema 加 `generation: {type:"integer", minimum:1}`（`additionalProperties:false` 不变）；新增 `positiveIntegerParam()`；consult 分支读取/校验/透传（省略时不发送该字段）；`formatConsult()` 输出 `[generation N; usage]`；`details.result[].result.generation` 保留 |
| `test/runtime.test.ts` | +265 | 6 个新测试（默认 current、显式 archived/current、非法与缺失/损坏、多目标隔离、resolver 直接契约）+ `appendSessionEntry()` helper + `compactAliceToGen2()`（真实 delegate+compact 生成 gen1/gen2 并写入判别标记） |
| `test/cli-consult-generation.test.ts` | 新增 +173 | 3 个新测试：选择代/默认/人类输出/快照内容判别、非法与不存在与未知路径参数、多目标隔离 |
| `test/agent-extension.test.ts` | +66/−0 | 1 个新测试：schema、透传、省略、文本+details、self ancestor、`0/-1/1.5/"2"/null` 拒绝；stub 补 `generation` |
| `test/fixtures/fake-pi.mjs` | +5 | `FAKE_PI_ECHO_SESSION=1` 时在 start 记录里附带 `sessionText`，用于证明 pi 实际加载的是哪一代快照 |
| `README.md` | +43/−6 | consult options 加 `--generation`；新增语义列表（默认 current、仅 index、硬错误、多目标 per-target、旧代只提供消息、不合并祖先、self-consult、隐私边界、人类输出格式变化）；员工工具表与参数说明更新 |
| `docs/acceptance.md` | +89 | 新增 §11「Consult generation」（自动化表、覆盖清单、5 项 ⏳ 手工项、边界） |
| `dist/**` | 重新编译 | `runtime.*`、`cli.*`、`agent-extension.*`（`npm run compile` + `check-dist` 通过） |

未改动：`.rteam/`、员工 profile、`plan/rteam-consult-generation.md`、`plan/consult-ancestor-generation-investigation.md`（两者均为原本未跟踪文件）。

---

## 3. 测试与检查

```
$ npm run typecheck
（无诊断）                                                    → exit 0

$ npx tsx --test test/*.test.ts
ℹ tests 161   ℹ pass 161   ℹ fail 0   ℹ duration_ms 65029      → exit 0

$ npm run compile
> tsc -p tsconfig.json && chmod +x dist/cli.js                → exit 0

$ npm run check-dist
check-dist: dist/ matches a clean build of src/.              → exit 0

$ npm run acceptance
acceptance: PASS                                              → exit 0
```

测试数 151（codemode 阶段结束）→ **161**（+10：runtime 6、CLI 3、agent tool 1）。未运行 `npm test`。

---

## 4. 关键证据

1. **默认 = 当前代**：`alice` compact 到 gen2 后，`consultEmployee(...)` 的 `result.generation === 2`，fake-pi `sessionText` 含 `GEN2-ONLY-MARKER`、不含 `GEN1-ARCHIVED-AFTER-COMPACT`。
2. **显式 archived 代真的读旧文件**：`generation: 1` → `result.generation === 1`，快照含 `GEN1-ARCHIVED-AFTER-COMPACT`（compact 后只写入 gen1）且不含 `GEN2-ONLY-MARKER`；`generation: 2` 与默认结果一致。
3. **只读**：读取 gen1 前后，gen-0001 的 sha256 与 mtime 不变，当前代 gen-0002 的 sha256 不变；快照路径仍是 `rteam-consult-*` 临时目录且被清理。
4. **硬错误**：`0/-1/1.5/NaN/Infinity` → `INVALID_INPUT`；index 9 → `GENERATION_MISSING`（消息含请求的 index 与可用列表）；文件被删 → `GENERATION_MISSING`；文件损坏 → `GENERATION_INVALID`；恢复文件后可再次成功（无粘滞状态）。
5. **只接受 index**：`sessions/gen-0001.jsonl`、`../gen-0001.jsonl`、`/etc/passwd`、`1.0000001` 传入 resolver 一律 `INVALID_INPUT`；CLI 侧 `--session/--path/--file` 仍是 unknown option（exit 2）。
6. **多目标隔离**：`consult alice bob --generation 2` → alice 返回 generation 2 的答案（exit 1 因 bob 失败），bob 报 `generation 2 does not exist`；用 `--generation 1` 时两者都成功。
7. **CLI 人类输出**：`--- alice (generation 1) ---` + `usage: …`；`--json` 的 `result.generation` 为数字。
8. **agent tool**：schema `generation` 为 `integer/minimum 1` 且 `additionalProperties:false`、无 `session`/`path`；`generation: 2` 进入 `input.generation`；省略时 `input` 无该键；文本含 `[generation 1; usage...]`；self-consult 自己 gen1 成功；非法值在调用 operations 前即被拒（`calls.consult` 计数不变）。

使用 fake-pi（`test/fixtures/fake-pi.mjs`）；未启动裸 TUI，未发起真实模型请求。

---

## 5. 风险与未覆盖项

1. **历史内容暴露**：`--generation` 可读取 compaction 已收敛掉的上下文，现有 `consult` 权限是唯一边界（README/acceptance 已写明）。若以后需要更严格，应新增独立权限。
2. **旧代文件生命周期**：归档文件可能被手工清理/损坏；`inspectGeneration()` 前置校验给出可操作错误（`GENERATION_MISSING`/`GENERATION_INVALID`）。
3. **旧代配置陈旧**：旧代可能记录旧 model/tools/thinking，但本次只取消息；当前配置权威。用户可能误以为“回到当时环境”，文档已说明。
4. **人类输出格式变化**：`--- <target> ---` 变为 `--- <target> (generation N) ---`，解析人类输出的脚本需要更新；`--json` 只新增字段。
5. **多目标语义**：同一 index 逐个目标解析，不是全有或全无（已文档化）。
6. **当前代半写**：consult 无锁，沿用既有“截断残缺尾行”行为；未为按代 consult 加锁（避免改变并发语义）。
7. **`resolveConsultGeneration` 已导出**（additive）：便于直接契约测试；如不希望扩大 API 面，可改为内部函数并删除对应测试。
8. **未覆盖**：真实 pi + 真实模型的按代回答质量；真实 TUI 中的 `(generation N)` 呈现与员工工具 self-consult（§11.2 五项 ⏳ pending）；Windows 路径行为；并发 self-consult 时序。

## 6. 未做

- 未 commit（等待用户确认）。
- 未启动裸 TUI、未跑真实模型请求。
- 未做旧员工/旧代批量迁移（计划明确不做）。
- 未改 `history` 语义、未新增 `--session`/路径参数、未新增权限。
