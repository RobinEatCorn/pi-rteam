# `manage` employees may write inside `.rteam/` — report

> Date: 2026-12-01.
> Task: "拥有 `manage` 权限的员工可以直接修改 `.rteam/` 文件夹中的任何内容；没有
> `manage` 权限的员工继续被 guard 拦截。"
> Status: implemented, **not committed**. Real-TUI items stay ⏳.

---

## 1. 现状调查：当前 guard 的真实范围

| 问题 | 答案（来自代码，不是猜测） |
|---|---|
| 挂在哪里 | 生成员工扩展的 `tool_call` hook：`src/agent-extension.ts` → `checkProtectedToolCall()`（`src/guard.ts`） |
| 拦哪些工具 | `write`、`edit`（`PROTECTED_TOOL_NAMES`），路径取 `input.path` 或 `input.file_path`，并剥离 pi 的前导 `@` |
| 只拦 write/edit 吗 | 不是。`bash` 另有一套**best-effort 启发式** `checkProtectedBash()`：命令必须同时（a）包含 `.rteam` 且（b）看起来像直接写（`rm`/`mv`/`cp`/`touch`/`mkdir`/`truncate`/`dd`/`tee`/`chmod`/`chown`/`ln`/`sed -i`/`perl -i`，或 `.rteam` 相关的重定向） |
| 其它工具 | `read`/`grep`/`find`/`ls` 不在拦截范围内；`codemode` 本身不拦，但它的嵌套工具调用走 pi 的同一套 tool pipeline（`dist/extensions/codemode/tool.js:8-9` 明确说明 `tool_call` hook 会生效），因此**已被覆盖** |
| 拦什么路径 | 只有 `.rteam/` 内部。用 `realResolve()` 逐级解析到最近存在祖先再 realpath，所以 symlink 别名（`company-link → .rteam`）也会被识别；`.rteam/../src/x`、指向外部的 symlink 属于“外部”，**本来就不拦**（guard 不是工作区沙箱） |
| 身份来源 | **不是** env，也**不是**工具参数：员工名、workspaceRoot、companyDir、employeeDir 在 recruit/rename 时被写进生成的 `extensions/rteam-agent.ts`（`createRteamAgentExtension({...})`），模型无法通过 `rteam` 工具参数改变它 |
| 权限来源 | 本轮之前：**完全没有读权限**，guard 对所有员工一视同仁。本轮之后：每次 `tool_call` 读该员工 `employee.json` 的 `permissions.manage` |

补充：`assertNotProtectedPath()` 是给 rteam **自己**的写入路径用的（不是模型工具），本轮**未改动**，仍然无条件拒绝 `.rteam` 内部路径。

---

## 2. 实现

### 2.1 `src/guard.ts` — 新增 `allowCompanyWrite`

```ts
export interface PathGuardOptions {
  workspaceRoot?: string;
  companyDir?: string;
  cwd?: string;
  /** 调用者拥有 manage 权限时：.rteam 内部对 write/edit 放开，bash 启发式跳过 */
  allowCompanyWrite?: boolean;
}
```

- `checkProtectedWrite()` / `checkProtectedBash()` 在 `allowCompanyWrite === true` 时**直接返回 `undefined`**（不 block），`checkProtectedToolCall()` 把 options 透传给两者。
- 规则放在最底层（三个入口）而不是 `checkProtectedToolCall` 一处，避免以后新增调用方时漏判。
- **只放开 `.rteam` 内部的判定**，其它一切不变：
  - `.rteam` 外部路径本来就不拦，manage 也不改变分类；
  - `realResolve()` 路径解析（symlink/`..` 按真实目标判定）完全保留；
  - `isProtectedCompanyPath()` / `assertNotProtectedPath()` 未改（rteam 内部写入仍拒绝）。
- 普通员工的**消息逐字节不变**：`BLOCKED: <tool> may not write inside .rteam (<path>)`（最初加了 `: the "manage" permission is required` 后缀，为满足“消息保持兼容”已回退；权限说明放在 AGENTS.md / README 里）。

### 2.2 `src/employee.ts` — `readEmployeePermissions()`

```ts
export function readEmployeePermissions(workspaceRoot: string, name: string): EmployeePermissions
```

- **只读** `employee.json` 的 `permissions`，走 `employeePaths()` + `readJsonIfExists()` + `validatePermissions()`；
- 刻意**不用** `loadEmployee()`：后者会校验 settings/generation，并且 `recoverCurrentGeneration()` 会**写盘**——授权阶段绝不能触发写入或抛错；
- 任何异常（文件缺失/JSON 坏/权限值非法/权限块形状非法/员工名非法）→ 返回 `DEFAULT_PERMISSIONS`（`manage: false`），即 **fail closed**。

### 2.3 `src/agent-extension.ts` — 每次工具调用读权限

```ts
const callerMayManageCompany = (): boolean =>
  operations.readEmployeePermissions(identity.workspaceRoot, identity.employee).manage === true;

pi.on("tool_call", async (event, ctx) =>
  checkProtectedToolCall(event.toolName, event.input, {
    workspaceRoot: identity.workspaceRoot,
    companyDir: identity.companyDir,
    cwd: typeof ctx.cwd === "string" ? ctx.cwd : identity.workspaceRoot,
    allowCompanyWrite: callerMayManageCompany(),
  }));
```

- 身份来自 wrapper（不可伪造），权限来自磁盘（可即时变更）；
- **不缓存**：一次 `employee.json` 小文件读取（约几十 µs），换来 `rteam update --permission manage=false` 立即生效；
- `readEmployeePermissions` 加进 `RteamAgentOperations`，保持既有的可注入测试风格。

### 2.4 `src/scaffold.ts` — 生成的 AGENTS.md

```md
- Do not modify `.rteam/` directly unless your `manage` permission allows it.
  The rteam guard blocks `write`/`edit` (and obvious `bash` writes) inside
  `.rteam/` for every employee whose `manage` permission is off; only
  `rteam update --permission manage=true` grants it, and this file grants
  nothing. If a write is blocked, ask an operator instead of working around it.
```

统一文案（不按 recruit 时的权限分支）：非 manage 员工读到“默认禁止 + 只有 manage 才行”，不会误以为自己可以改；也不会因为后来被撤权而读到过期的“你可以改”。

---

## 3. manage / non-manage 行为对照

| 场景 | 非 manage（默认） | manage |
|---|---|---|
| `write .rteam/company.json` | ❌ block（原消息） | ✅ |
| `edit .rteam/employees/bob/employee.json` | ❌ block | ✅ |
| `write .rteam/employees/bob/new-dir/new-file.json`（新目录+新文件） | ❌ block | ✅ |
| `write @.rteam/...`（pi 的 `@` 前缀） | ❌ block | ✅ |
| `bash "rm -rf .rteam/employees/bob/sessions/tmp"` | ❌ 启发式 block | ✅（跳过启发式） |
| `bash "cat .rteam/company.json"` | ✅ 允许（只读） | ✅ |
| `write src/app.ts` | ✅（本来就不拦） | ✅ |
| `.rteam/../src/app.ts` | ✅（真实目标在外部） | ✅ |
| `company-link/company.json`（symlink → `.rteam`） | ❌ block（realpath 识别） | ✅ |
| `.rteam/out-link/x`（symlink → 外部） | ✅ | ✅ |
| `employee.json` 损坏 / 权限非法 | ❌ block（fail closed） | ❌ block（fail closed） |

---

## 4. bash 与 symlink 边界（明确记录）

1. **bash 原生写 `.rteam` 仍是缺口**：员工进程以操作者 uid 运行，`bash` 可以用脚本、`python -c`、base64、子进程、symlink 等绕过启发式。这是既有缺口，本轮**没有**放宽（非 manage 行为完全不变），也没有通过“给所有人放开 bash”来绕过权限。manage 员工跳过启发式是安全的，因为他本来就有写权限。
2. **启发式会误报**：本轮实测——我自己（`engineer`，manage=false）在执行 `python3 - <<'PY' …`（内容里写了 `.rteam/employees/<name>/employee.json` 这种文档字符串）时被 `BASH_COMPANY_REDIRECT_RE` 挡住了：`.rteam…` + `<name>` 里的 `>` 被当成重定向。已用脚本分析确认（`.rteam/employees/<name>/…` → blocked by company-redirect）。这是启发式的固有代价（宁可误报也不漏报直接写），已在 `docs/acceptance.md` §17.4 记录；manage 员工不受影响。
3. **symlink / `..` 逃逸**：guard 只做“是否在 `.rteam` 内”的判定，按真实路径判定，因此不存在“借 symlink 逃出 `.rteam` 反而被放开”的情况；反向（symlink 指进 `.rteam`）仍被拦截，manage 才放开。`.rteam` 之外的路径对任何员工都不受本 guard 限制——guard 从不是沙箱。

---

## 5. 改动文件

| 文件 | 改动 |
|---|---|
| `src/guard.ts` | `PathGuardOptions.allowCompanyWrite`；`checkProtectedWrite` / `checkProtectedBash` / `checkProtectedToolCall` 支持；消息保持原样 |
| `src/employee.ts` | 新增 `readEmployeePermissions()`（只读 permissions、无副作用、fail closed）；imports 去重 |
| `src/agent-extension.ts` | `callerMayManageCompany()`；`tool_call` 传 `allowCompanyWrite`；`RteamAgentOperations.readEmployeePermissions` |
| `src/scaffold.ts` | 生成的 `AGENTS.md` 文案（默认禁止 + manage 例外 + 指向 `rteam update`） |
| `test/guard.test.ts` | +3：manage 可写任意 `.rteam` 路径（含新目录/`@`/`sub/..`）、bash 启发式对 manage 跳过、外部路径与 symlink 分类不变；断言非 manage 消息逐字节不变 |
| `test/agent-extension.test.ts` | +2：manage/non-manage 端到端（write/edit/bash/新目录）、权限即时生效 + 坏文件 fail closed |
| `test/operations.test.ts` | +2：`readEmployeePermissions` 只读与 fail closed、manage 路径 + 原子写入（新目录/覆盖 settings.json） |
| `test/scaffold.test.ts` | 断言生成的 AGENTS.md 文案 |
| `README.md` | `manage` 权限表行；新增 “Writing inside the company directory requires `manage`” 小节（工具矩阵、消息不变、即时生效、非沙箱、真实路径判定、fail closed） |
| `docs/acceptance.md` | §3.4 两行更新；新增 §17（范围、自动化矩阵、手工 ⏳ 4 项、边界与误报记录） |
| `dist/**` | 重新编译（`guard.js/d.ts`、`employee.js/d.ts`、`agent-extension.js/d.ts` 等） |

---

## 6. 测试数

`npx tsx --test test/*.test.ts`：**310 → 317（+7）**

- `test/guard.test.ts` 5 → 8
- `test/agent-extension.test.ts` 31 → 33
- `test/operations.test.ts` 10 → 12
- `test/scaffold.test.ts` 9（断言增强，未新增用例）

覆盖点：manage 写/改 `.rteam` 各类路径（company.json、employee.json、settings.json、`locks/.company`、全新嵌套目录、`@` 前缀、`sub/../`）；bash 启发式对 manage 跳过而对其他员工仍生效；非 manage 仍是原 `block: true` + 原消息；`.rteam` 外路径（含 `..` 逃出、指向外部的 symlink）对所有人不受影响；指进 `.rteam` 的 symlink 仍拦非 manage；权限即时生效与 fail closed（坏 JSON / 非法值 / 非法形状 / 非法名字）；`readEmployeePermissions` 不触发 generation 修复；manage 路径下原子写入可创建新目录并覆盖 `settings.json`。

---

## 6.5 真实产物证据（非 TUI、无模型调用）

用一个临时工作区（`/tmp/rteam-manage-probe-*`，用后删除）走**编译后的 CLI** 真实
`rteam init` + `recruit`（`alice --permission manage=true`、`bob` 默认），然后像 pi 那
样 `import()` 每个员工**真实生成的** `extensions/rteam-agent.ts`，用假的 pi api 收集
`tool_call` handler 并逐个触发：

```json
{
  "employees": {
    "bob": {
      "rows": {
        "write: company.json": "BLOCKED (BLOCKED: write may not write inside .rteam (.rteam/company.json))",
        "edit: employee.json of the other employee": "BLOCKED (BLOCKED: edit may not write inside .rteam (...))",
        "write: new nested dir + file": "BLOCKED (BLOCKED: write may not write inside .rteam (...))",
        "bash: rm -rf sessions": "BLOCKED (BLOCKED: bash may not modify .rteam (best-effort heuristic; ...))",
        "bash: read company.json": "allowed",
        "write: outside the company dir": "allowed"
      }
    },
    "alice": {
      "rows": {
        "write: company.json": "allowed",
        "edit: employee.json of the other employee": "allowed",
        "write: new nested dir + file": "allowed",
        "bash: rm -rf sessions": "allowed",
        "bash: read company.json": "allowed",
        "write: outside the company dir": "allowed"
      }
    }
  },
  "liveRevocation": {
    "manage=true": "allowed",
    "manage=false (no reload)": "BLOCKED",
    "employee.json broken": "BLOCKED",
    "manage=true again": "allowed"
  },
  "agentsMentionsManage": true
}
```

这验证了：真实生成的 wrapper（身份 baked-in）+ 真实 `employee.json` + 真实 guard 的组合
下，manage 与非 manage 行为符合预期，权限改动**无需重启**即生效，坏文件 fail closed，
生成的 AGENTS.md 含 manage 说明。

额外真实证据（意外但有效）：本轮我在本仓库（员工 `engineer`，`manage=false`）执行一条
包含 `.rteam/employees/<name>/…` 的文档编辑命令时，被 bash 启发式的
`company-redirect` 规则挡住（`<name>` 里的 `>` 被当成重定向）。即真实 pi 会话里 guard
确实生效、且会误报（见 §4.2）。

---

## 7. 门禁

```bash
npm run typecheck                # ✅ 无诊断
npx tsx --test test/*.test.ts    # ✅ 317/317
npm run compile                  # ✅
npm run check-dist               # ✅ dist/ matches a clean build of src/
npm run acceptance               # ✅ PASS
```

---

## 8. 未验证 / 剩余风险

1. **真实 TUI 手工验收 4 项 ⏳**：manage 员工在真实 TUI 里改 `company.json`、非 manage 同路径被拦、会话中撤权后立即被拦、非 manage 用脚本 bash 写穿（预期成功=已知缺口）。见 `docs/acceptance.md` §17.3。
2. **bash 缺口未修**：见 §4.1。修复它需要真正的沙箱（mount namespace / 只读 bind / seccomp），不在本任务范围。
3. **启发式误报**：见 §4.2，非 manage 员工写文档提到 `.rteam` 路径时可能被拦。
4. **撤权即时生效但已发出的并行工具调用**：权限在每次 `tool_call` 读取，已被批准并开始执行的写入不会被打断（工具本身不可中断）。
5. **`manage` 的语义边界**：只解除 `.rteam` 内的写入限制，不构成工作区沙箱，也不影响 rteam 工具自身的 `manage` 权限（recruit/update/fire），两者同源但作用面不同。
