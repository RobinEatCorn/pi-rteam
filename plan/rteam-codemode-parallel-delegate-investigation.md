# Codemode 并行 delegate 调查报告（只读）

> **状态**：调查完成，**未改任何代码**（`src/`、`dist/`、`.rteam/`、`README.md`、`docs/` 均未动）。
> **需求来源**：`plan/want.txt` 第 14 条「codemode 支持并行 delegate 吗？」
> **版本基线**：rteam HEAD `a267798`；`pi --version` = `1.7.0`（PATH → `/home/robineatcorn/.pi/agent/install/releases/1.7.0/...`）；`pi` 源码仓库 `packages/coding-agent` 版本同为 `1.7.0`；`rteam/dist` 与 `src` 一致（`dist/agent-extension.js:878` 与 `src/agent-extension.ts:1110` 同为 `executionMode: "sequential"`）。
> **证据强度**：机制部分由源码 + 已安装 1.7.0 `dist` 的真实代码实测确认；**未**端到端跑真实 delegate（会产生模型费用并写 `.rteam/`），因此并发测得的时长/进程数是机制层的，不是任务层的。

---

## 1. 结论速览

**不支持。** 当前 `codemode` 里写

```js
await Promise.all([
  tools.rteam({ action: "delegate", target: "a", task: "..." }),
  tools.rteam({ action: "delegate", target: "b", task: "..." }),
]);
```

两条调用会**严格一前一后**执行；耗时 ≈ 两者之和。原因有两层，任一层单独就足以阻止并行：

| # | 阻塞点 | 位置 |
| --- | --- | --- |
| 1 | `rteam` 工具声明 `executionMode: "sequential"`，pi 把所有嵌套调用（`ctx.executeTool`）排进**每 session 一条的 FIFO 队列** | `rteam/src/agent-extension.ts:1110`；`pi/packages/coding-agent/src/core/nested-tool-calls.ts:202-216` |
| 2 | `delegate` action 内部对多 target 用 `for … await` 串行调用 `delegateEmployee` | `rteam/src/agent-extension.ts:786-799` |

附带事实（容易被误认为"能并行"）：

- `consult` **可以**并发：同一 `rteam` 调用里多 target 走 `consultMany` → `mapLimit(concurrency ?? 4)`（`rteam/src/runtime.ts:782-794`，`rteam/src/agent-extension.ts:813`）。这是工具**内部**并发，不受第 1 条影响。
- `rteam` 的**核心**没有全局锁，只有每员工 FIFO 锁（`rteam/src/lock.ts:41` / `:116` / `:147`）。所以"不同 target 并行"在核心层是**成立**的；卡住并行的是 pi 的工具调度层，不是 rteam 的锁。

---

## 2. 机制细节

### 2.1 pi 的工具并发模型（直调）

- Agent 默认 `toolExecution = "parallel"`（`pi/packages/agent/src/agent.ts:261`）。
- 一条 assistant message 的多个 tool call：只要其中有**任意一个**工具是 `executionMode: "sequential"`，**整批**退化为串行（`pi/packages/agent/src/agent-loop.ts:526-533`）。
- 所以"同一 message 里发 3 个 `rteam` 调用"今天也是串行的。

### 2.2 pi 的嵌套调用队列（codemode 路径）

调用链：

```
codemode 脚本
  └─ tools.rteam(args)                       pi/packages/coding-agent/src/extensions/codemode/execute.ts:562-582
      └─ ctx.executeTool("rteam", args)      → AgentSession._executeNestedToolCall
          └─ NestedToolCallRunner.execute()  pi/packages/coding-agent/src/core/agent-session.ts:795-816
              └─ exclusive ? await this.queueTail : 直接执行
```

关键代码（`pi/packages/coding-agent/src/core/nested-tool-calls.ts:202-216`）：

```ts
const exclusive =
  !scope.holdsQueue &&
  (this.host.isSequential() ||
    this.host.getTools().find((tool) => tool.name === name)?.executionMode === "sequential");
if (exclusive) {
  const previous = this.queueTail;
  this.queueTail = new Promise((resolve) => { release = resolve; });
  await previous;
}
```

要点：

1. `queueTail` 是 **`NestedToolCallRunner` 实例字段**，每个 `AgentSession` 一个（懒创建，`agent-session.ts:801`）。即"整个 session 内所有 codemode 嵌套 rteam 调用共用一条队列"，不只是同一个脚本里的调用。
2. `isSequential()` 来自 `this.agent.toolExecution === "sequential"`（`agent-session.ts:803`），默认 false；也就是说**默认情况下只有"工具自己声明 sequential"这一条路**会排队。
3. 唯一的逃逸口是 `scope.holdsQueue`：只有"排队中的嵌套调用再发起嵌套调用"才不等（`holdsQueue: scope.holdsQueue || exclusive`，`:217`）。rteam 自己不调 `ctx.executeTool`，用不到这个逃逸口。
4. 因此即使模型把两个 codemode 调用放进同一 message（codemode 工具本身**没有** `executionMode`，批内可并行），两个脚本里的 `tools.rteam` 仍然共用 `queueTail` → 串行。

### 2.3 codemode 不是瓶颈

- codemode 的嵌套工具白名单 = 所有 active 工具（除 codemode 自己），`getCodemodeCallableTools`（`pi/packages/coding-agent/src/extensions/codemode/tool.ts:164`）→ `rteam` 在列。
- codemode 允许脚本并发调用工具（VM 只负责发 call，host 逐个/并发应答）；它自身没有对普通工具做排队。
- 也就是说：**换成 read/bash 等没有 sequential 标记的工具，`Promise.all` 是真的并行**（见 §3 实测的 `parallel` 分支）。

### 2.4 rteam 侧的串行点

```ts
// rteam/src/agent-extension.ts:774-800
if (action === "delegate") {
  assertPermission(caller, "delegate");          // 默认 delegate: true (src/permissions.ts:5)
  const targets = targetsOf(params);
  if (targets.includes(identity.employee)) throw …  // 禁止派给自己 (:778)
  for (const target of targets) {                 // ← 串行
    results.push(await operations.delegateEmployee(…));
  }
}
```

`delegateEmployee` 每次调用（`rteam/src/runtime.ts:459-472`）：

- 取目标员工锁 `acquireEmployeeLock`（FIFO，`locks/<employee>/queue`）；
- 起一个独立 `pi` RPC 子进程跑该目标，跑完 commit 新一代 generation；
- `finally` 里 `rpc?.close()` + `handle.release()`（`runtime.ts:649-652`）。

所以不同 target 之间**没有共享可变状态**，只共享"调用者的会话/脚本预算"。同 target 的第二个 delegate 会**排队等锁**，`lockTimeoutSeconds` 默认 0 = 永久等（`rteam/src/agent-extension.ts:288`，`rteam/src/lock.ts:150`、`:180-186`）。

CLI 也一样串行：`rteam delegate a b --task …` 在 `cli.ts:595-620` 里 `for … await`。

---

## 3. 实测证据

用**已安装的 pi 1.7.0 dist 里的真类**（不是复刻逻辑）跑最小探针，测量嵌套调用峰值并发：

```json
{
  "peak": { "sequential": 1, "parallel": 3 },
  "sequentialMs": 151,
  "parallelMs": 51
}
```

（3 个 50ms 调用：sequential 工具峰值并发 1、总耗时 ≈ 3×50ms；无标记工具峰值并发 3、总耗时 ≈ 50ms）

pi 自己的单测断言同样行为：`pi/packages/coding-agent/test/nested-tool-calls.test.ts:164` `"serializes concurrent calls to sequential tools"` → `expect(maxActive).toEqual({ sequential: 1, parallel: 3 })`。

**复现方式**（只读，写在 `/tmp`，脚本全文见附录 A）：

```bash
node /tmp/nested-parallel-probe.mjs
```

> 注：pi 仓库 checkout 的 `node_modules` 未安装（`vitest` 缺失 `typebox`），所以用 release 版 dist 验证，而不是 `npm test`。1.4.0 release 的 `dist/core/nested-tool-calls.js` 同样含 `executionMode === "sequential"` 判断，说明这不是 1.7 新引入的回归；rteam 本身要求 pi ≥ 1.7.0（`src/doctor.ts:11`）。

---

## 4. 并行能力矩阵（现状）

| 场景 | 并行? | 依据 |
| --- | --- | --- |
| codemode 脚本 `Promise.all([tools.rteam(delegate), tools.rteam(delegate)])` | ❌ 串行 | 工具 sequential → 共享 `queueTail` |
| 两个 codemode 调用（同一 message）各自 delegate | ❌ 串行 | `queueTail` 按 session 共享 |
| 一条 `rteam` 调用 `target: ["a","b"]` | ❌ 串行 | `for … await`（`:786`） |
| 一条 `rteam` 调用 `action: "consult"`, `target: ["a","b"]`, `concurrency: 4` | ✅ 最多 4 路 | `consultMany` → `mapLimit` |
| 同 message 混排 `rteam` + `bash` | `rteam` 之外的批内调用被整体降级为串行 | `hasSequentialToolCall` 整批判定 |
| 员工 X 委派 A、另一进程/另一员工 Y 委派 B | ✅ 并行 | 不同 pi 进程，各自 session 队列；锁按员工分离 |
| `bash` 里 `rteam delegate a … & rteam delegate b … &` | ✅ 并行（但绕过权限/记账） | bash 无 `executionMode`，`rteam` CLI 每进程一把锁 |
| 同一 target 的两个 delegate（任意路径） | 排队（不失败） | 每员工 FIFO 锁，`lockTimeoutSeconds` 默认无限等 |

---

## 5. 放开并行的可选方案（供 Planner 决策，本报告不实施）

### 方案 A（推荐倾向）：保留 sequential，在 `delegate` action 内部加并发

- 改动：`delegate` 分支改为 `mapLimit(targets, concurrency ?? N, …)`，新增 `concurrency` 参数（schema 里已有该字段，目前仅供 consult）。
- 与现状对称：`consult` 已经这么干；pi 层语义不变（一个工具调用整体仍占队列，多个 agent 侧 `rteam` 调用也仍互斥）。
- 影响面：仅 `agent-extension.ts` 的 delegate 分支 + `runtime.ts` 导出/参数 + README/docs。
- 风险低：同 target 仍由锁串行；不会引入"多个 action 并发改同一员工配置"的问题。
- 语义缺口：`Promise.all` 里的两个**独立** `rteam(delegate)` 调用仍然串行——只能通过"一次调用、多 target、concurrency"拿到并行。需要在 prompt/文档里说清。

### 方案 B：去掉 `executionMode: "sequential"`

- 效果：codemode 的 `Promise.all` 立即变成真并行（以及同 message 多 `rteam` 调用并行）。
- 代价/风险：
  1. **原设计意图失守**：sequential 是为了防止同一 message 的多个 `rteam` 调用并发修改同一员工配置（`plan/rteam-phase-1-task-group-4-report.md:161`）。去掉后 `update`/`recruit`/`fire`/`compact` 之间可能出现 read-modify-write 竞争（`updateEmployee` 无员工级锁，见 `src/operations.ts`）。
  2. **循环委派死锁**：默认 `delegate: true`（`src/permissions.ts:5`），A 运行期间 A 的锁一直被外层持有；若 A→B 与 B→A 同时发起，双方互等锁（`lockTimeoutSeconds` 默认无限）→ 永久挂起。现状串行下也会死锁，但并行会放大触发面。
  3. **资源放大**：每个 delegate 一个 `pi` 子进程 + 一条模型流；N 路并行 = N 倍 token/进程/内存。
  4. `pi < 1.7` 的行为无保证（rteam 已要求 ≥1.7.0，可接受）。
- 若要保住"配置类 action 互斥"，需要在 rteam 内部自带 per-employee/property 互斥或 CAS，而不是依赖工具级 sequential。

### 方案 C：`bash` 里并发跑 `rteam delegate … &`

- 今天就能用，但：绕过 `rteam` 权限检查（`assertPermission`）、绕过嵌套调用记录（`nestedCalls`）、无 usage 汇总、失败/超时/清理全靠 shell。
- 不建议作为产品能力；最多作为文档里的"应急"说明。

### 方案 D：新增专门的并发委派原语（如 `action: "delegate_many"` 或独立工具）

- 与 A 类似，但语义显式；如果担心"delegate 单数语义 = 阻塞直到完成"被破坏，可选。
- 成本：schema/prompt/文档/测试都要新增；与 A 相比收益仅是命名清晰。

### 方案间取舍建议

- 若目标只是"一个员工一次能并行铺几件事"→ **A** 足够，且几乎零回归风险。
- 若目标是"模型自然地用 `Promise.all` 铺任务"→ 需要 **B**（且必须同时补循环检测 + 配置写互斥），风险与工作量都上一个量级。
- A 与 B 不冲突：可以先 A，再评估是否 B。

---

## 6. 无论选哪个方案都要处理的约束

| 约束 | 值 | 影响 |
| --- | --- | --- |
| codemode 脚本默认 deadline | **300 s**（`pi/packages/codemode/src/runtime/execution.ts:49`） | delegate 默认超时 **600 s**（`rteam/src/runtime.ts:139`）→ 脚本里跑 delegate 必须写 `// @options: {"timeout_ms": …}`（上限 `2_147_483_647`，`pi/packages/codemode/src/source.ts:15`） |
| 脚本超时/中断语义 | abort 传播到 `ctx.executeTool` → `delegateEmployee` 收到 `signal` → `TASK_ABORTED`；`finally` 关 rpc、放锁（源码可证） | 不会留孤儿进程；目标 session 会停在被中断的那一轮（未端到端验证） |
| codemode worker admission | `PI_CODEMODE_MAX_WORKERS`，无空闲 worker 最多等 60 s（`execute.ts:61-70`） | 限制的是"并发脚本数"，不是嵌套调用数 |
| 嵌套调用记录上限 | 256 calls / 单次参数 8 KB / 总计 32 KB（`nested-tool-calls.ts:26-31`） | 大批量 delegate 会触发 `complete: false`；usage 汇总到父 tool result |
| 同 target 并发 | FIFO 锁 + `lockTimeoutSeconds`（0=无限） | 并行多路指向同一员工 = 排队；并行方案里应显式去重或设默认 lock timeout |
| 循环委派 | 无环检测（只有"不能派给自己"） | A→B→A 现状已可死锁；并行化前建议加深度/环检测 |
| 每员工 generation | delegate 结束 commit 新一代；同员工不可能同时两个 | 不同员工互不影响 |

---

## 7. 给 Planner 的输入：需要决策的问题

1. **目标是哪一层并行？**（a）一次 `rteam` 调用内多 target 并行；还是（b）codemode 里多个独立 `rteam` 调用并行。A 满足 (a)，B 才满足 (b)。
2. **默认并发度**：对齐 consult 的 4？还是按 target 数（无上限）？是否需要 per-employee 配置？
3. **同 target 重复的策略**：排队（现状）、合并、还是直接报 `INVALID_INPUT`？
4. **是否引入循环/深度保护**：`maxDelegateDepth` 或 `from` 链检测；默认上限取多少（现状 `maxGenerations` 8 不能防环）。
5. **是否需要 CLI 对应能力**：`rteam delegate a b --concurrency 4`（现在 `cli.ts:595` 串行）。
6. **成本与可观测性**：并行 N 路时 usage 如何呈现（当前嵌套 usage 汇总进父 tool result）；进度显示（want.txt 第 10 条）是否要按 target 分行。
7. **与 compact 的交互**：`compact_self` 在 RPC 下是"任务边界消费 compact request"（`src/agent-extension.ts:709-730`）；并行 delegate 时该请求的边界语义需要复核（同员工不会并发，风险主要在文档表述）。
8. **文档/提示词**：`rteam` 的 `promptGuidelines`（`src/agent-extension.ts:1101-1108`）需新增"如何并发委派"的明确说法，否则模型无法发现（现在只有"results are returned synchronously"）。

---

## 8. 建议的验收/测试清单（实施阶段用）

- 单测（`test/` 现有风格，`tsx --test`）：
  - `delegate` 多 target + `concurrency: 2`：用可注入的 fake `delegateEmployee` 断言峰值并发 = 2、顺序无关、结果顺序稳定（与 `targets` 对齐）。
  - `concurrency` 非法值（0、负数、非整数）→ `INVALID_INPUT`（与 consult 一致，`agent-extension.ts:813-816`）。
  - 同 target 出现两次 → 排队/去重/报错的既定语义。
  - `concurrency` 缺省时行为与今天一致（防止默认行为漂移）。
- 集成（真实 pi RPC，需模型）：2 个不同员工并行 delegate，断言 `elapsed < sum`、两把锁同时 `held`（`status` 的 `busy`/`lockOwner`）。
- codemode 脚本级：`// @options: {"timeout_ms": …}` + `Promise.all`（B 方案才需要）；A 方案下脚本用 `target: [...]` + `concurrency`。
- 回归：`rteam` 仍为 `executionMode: "sequential"` 时，`bash`/`read` 的批内并行不受影响；`consult` 并发不变。
- acceptance：`docs/acceptance.md` 增加一节（并发 delegate 语义 + 默认值 + 失败矩阵），README 更新 delegate/consult 对照表（`README.md:1001` 附近已有 consult 的 concurrency 说明）。

---

## 附录 A：探针脚本全文（只读验证）

```js
// /tmp/nested-parallel-probe.mjs
import { NestedToolCallRunner } from "/home/robineatcorn/.pi/agent/install/releases/1.7.0/node_modules/@earendil-works/pi-coding-agent/dist/core/nested-tool-calls.js";

const active = { sequential: 0, parallel: 0 };
const peak = { sequential: 0, parallel: 0 };

const tools = [
  { name: "rteam-like-sequential", executionMode: "sequential" },
  { name: "parallel-tool" },
];

const runner = new NestedToolCallRunner({
  getTools: () => tools,
  isSequential: () => false,
  runToolCall: async (toolCall) => {
    const key = toolCall.name === "rteam-like-sequential" ? "sequential" : "parallel";
    active[key] += 1;
    peak[key] = Math.max(peak[key], active[key]);
    await new Promise((r) => setTimeout(r, 50));
    active[key] -= 1;
    return { toolCall, result: { content: [{ type: "text", text: "ok" }], details: {} }, isError: false };
  },
  emit: async () => {},
});

const t0 = Date.now();
await Promise.all([1, 2, 3].map(() => runner.execute("call", "rteam-like-sequential", {})));
const sequentialMs = Date.now() - t0;

const t1 = Date.now();
await Promise.all([1, 2, 3].map(() => runner.execute("call2", "parallel-tool", {})));
const parallelMs = Date.now() - t1;

console.log(JSON.stringify({ peak, sequentialMs, parallelMs }, null, 2));
```

## 附录 B：证据索引

| 结论 | 证据（文件:行） |
| --- | --- |
| rteam 工具声明 sequential | `rteam/src/agent-extension.ts:1110`；`rteam/dist/agent-extension.js:878` |
| 员工 wrapper 加载的是 rteam dist | `.rteam/runtime/chat/<employee>/…/extensions/*.ts`（`import … from "…/rteam/dist/agent-extension.js"`） |
| 嵌套调用队列与 sequential 判定 | `pi/packages/coding-agent/src/core/nested-tool-calls.ts:202-216` |
| 每 session 一个 runner / `isSequential` 来源 | `pi/packages/coding-agent/src/core/agent-session.ts:795-816`（`:803`） |
| 同批 sequential 工具使整批串行 | `pi/packages/agent/src/agent-loop.ts:526-533` |
| 默认 parallel | `pi/packages/agent/src/agent.ts:261` |
| executionMode 透传到 AgentTool | `pi/packages/coding-agent/src/core/tools/tool-definition-wrapper.ts:39` |
| codemode 通过 `ctx.executeTool` 调工具 | `pi/packages/coding-agent/src/extensions/codemode/execute.ts:574` |
| codemode 可调用工具集合（含 rteam） | `pi/packages/coding-agent/src/extensions/codemode/tool.ts:164-166` |
| codemode 默认 deadline 300 s | `pi/packages/codemode/src/runtime/execution.ts:49` |
| `@options.timeout_ms` 上限 | `pi/packages/codemode/src/source.ts:13-15`、`:85-91` |
| codemode worker 并发与等待 | `pi/packages/coding-agent/src/extensions/codemode/execute.ts:61-70` |
| 嵌套调用记录上限 | `pi/packages/coding-agent/src/core/nested-tool-calls.ts:26-31` |
| delegate 串行循环 | `rteam/src/agent-extension.ts:786-799` |
| `delegate` 权限/自派拒绝 | `rteam/src/agent-extension.ts:775-779`；`rteam/src/permissions.ts:5` |
| consult 内部并发 4 | `rteam/src/runtime.ts:782-794`；`rteam/src/agent-extension.ts:806-830` |
| 每员工 FIFO 锁 | `rteam/src/lock.ts:41`、`:116`、`:147-213` |
| delegate 加锁 / 释放 | `rteam/src/runtime.ts:470`、`:649-652` |
| delegate 默认超时 600 s | `rteam/src/runtime.ts:139` |
| CLI delegate 串行 | `rteam/src/cli.ts:595-620` |
| sequential 的原始理由 | `plan/rteam-phase-1-task-group-4-report.md:161` |
| pi 单测断言 | `pi/packages/coding-agent/test/nested-tool-calls.test.ts:164-186` |

## 附录 C：调查边界（未做）

- 未运行真实 `delegate`/`consult`（会消耗模型额度、写入 `.rteam/`）。
- 未在 pi 仓库跑 `npm test`（checkout 缺依赖：`typebox` 无法解析）。
- 未验证 pi < 1.4 的行为；`1.4.0` 与 `1.7.0` 两个 release 的 `dist` 均含同一 sequential 队列逻辑。
- 未评估 TUI 侧展示（进度条、交错输出）在并行下的表现，仅指出为开放问题（§7 第 6 条）。
