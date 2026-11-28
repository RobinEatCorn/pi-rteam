# rteam Phase 2 · 安装与分发计划

> 触发问题：当前 GitHub 内容能否被 `pi install git:...` 直接安装并直接使用。
> 结论：**不能**。`pi install` 能成功克隆并执行 `npm install --omit=dev`，但安装后的内容既没有可加载的 pi 资源，也没有可执行的 `rteam` CLI。
> **D1 已确认：A。** `pi install` 不承担 rteam CLI 的安装职责；CLI 通过 npm/tarball 安装。
> 本计划只规划安装/分发，不改变 Phase 1 已确认的运行语义。
> 任务组 2 实施报告：`plan/rteam-phase-2-task-group-2-report.md`。
> 任务组 3 实施报告：`plan/rteam-phase-2-task-group-3-report.md`。
> Phase 2 发布与验收报告：`plan/rteam-phase-2-report.md`。

---

## 1. 当前阶段目标与检查结论

### 1.1 Phase 1 审阅结论

Phase 1 的 5 份报告已审阅：

- `plan/rteam-phase-1-task-groups-2-3-report.md`：核心数据模型、CLI、RPC 运行器、锁、B2 构造器完成。
- `plan/rteam-phase-1-task-group-4-report.md`：员工侧扩展、权限矩阵、路径保护、compact request 完成。
- `plan/rteam-phase-1-task-group-5-report.md`：RPC supervisor、TUI handoff、每个 compact 事件一代、崩溃恢复完成。
- `plan/rteam-phase-1-task-group-6-report.md`：README、示例、验收文档、80 项测试、fake-pi 验收完成。
- `plan/rteam-phase-1-probe-report.md`：关键技术假设已验证。

本地复验通过：

```text
npm run typecheck   ✅
npm test            ✅ 80/80
npm run acceptance  ✅ PASS
```

报告中保留的历史“未完成”段落已被后续报告/计划覆盖，不构成当前阻塞。已知限制（bash 不能完全保护 `.rteam`、凭据可读、Windows symlink 回退等）已记录在 README/docs。

### 1.2 `pi install git:...` 实测结论

在临时工作区执行：

```bash
pi install --local -a git:github.com/RobinEatCorn/pi-rteam
```

结果：命令成功，但安装内容不可用。

| 检查项 | 结果 |
|---|---|
| 克隆仓库 | ✅ 成功 |
| 安装到 `.pi/git/...` | ✅ 成功 |
| 执行 `npm install --omit=dev` | ✅ 成功 |
| 生成 `dist/` | ❌ 没有；`dist/` 在 `.gitignore` 中，Git 未跟踪 |
| 找到 pi 包资源 | ❌ 没有 root `extensions/`、`skills/`、`prompts/`、`themes/`，也没有 `pi` manifest |
| 加载 `rteam` 扩展 | ❌ `pi -p` 工具列表中没有 `rteam` |
| 安装 `rteam` 可执行文件 | ❌ `pi install` 不安装 npm `bin` |
| 直接运行 `rteam` | ❌ 只能依赖之前手工 `npm link` 的版本，不是 `pi install` 安装的版本 |

安装后的包目录中：

```text
package.json
README.md
src/
test/
docs/
examples/
plan/
scripts/
（没有 dist/，没有 node_modules/）
```

`package.json` 的 `main`、`exports`、`bin` 全部指向 `dist/...`，因此该安装结果本身无法被 Node 或 shell 使用。

### 1.3 为什么 `pi install` 不适合直接安装 rteam CLI

`pi install` 的职责是安装 **pi 资源包**：extensions、skills、prompt templates、themes。它不是通用 CLI 安装器：

1. 不会把包的 `bin` 链接到 PATH；
2. 不会自动执行项目的构建脚本；
3. 不会把 `exports` 当作 pi 扩展入口；
4. 不会为每个员工生成带身份的 wrapper；
5. `rteam` 的产品入口是 shell 命令，而 `pi install` 的产物是 pi 资源。

另外，员工侧 `rteam-agent` 是**按员工生成**的 wrapper，包含员工名、公司目录、workspace 等身份常量；它不是可以全局加载一次的普通扩展。当前生成逻辑见 `src/scaffold.ts`：

```ts
export default createRteamAgentExtension({
  employee: "alice",
  workspaceRoot: "...",
  companyDir: "...",
  employeeDir: "..."
});
```

因此，即使给仓库加一个 `pi` manifest，也不能简单地把 `dist/agent-extension.js` 作为全局扩展加载。

### 1.4 其它安装路径现状

| 路径 | 当前结果 |
|---|---|
| `npm install -g .`（本地已 build） | ✅ 可用 |
| `npm link` | ✅ 可用（已修复 symlink 入口） |
| `npm pack` + `npm install -g ./rteam-0.1.0.tgz` | ✅ 可用（tarball 内含 dist） |
| `npm install -g git+https://github.com/...`（干净 clone） | ❌ dist 缺失，bin 不可用 |
| `pi install git:...` | ❌ 无资源、无 bin、无 dist |

结论：**问题不在代码，而在发布物和安装入口。**

---

## 2. 已确认的宏观决策

**D1 = A：`pi install` 不承担 rteam CLI 的安装职责。**

- `rteam` CLI 通过 npm 安装：发布 npm 包、`npm install -g` git 源，或安装 release tarball。
- `pi install` 不用于安装 rteam；README 明确说明原因和替代安装方式。
- 不新增 root pi extension、不新增 `pi` manifest、不实现 `postinstall` 全局 shim。
- 员工侧 `rteam-agent` 继续由 `rteam recruit`/`rteam update` 生成 per-employee wrapper，不改成全局扩展。

选择 A 的理由：

1. `pi install` 是 pi 资源安装器，不是通用 CLI 安装器；它不会安装 `bin`。
2. 强行让 `pi install` 安装 CLI 需要 shim/PATH/Windows/权限处理，脆弱且非标准。
3. 当前 per-employee wrapper 身份模型已经验证；全局扩展会引入重复加载和身份歧义。
4. npm/tarball 安装路径已经验证可用，是最小改动。

### 2.1 任务组 2 后的修订：不再要求 `--install-links=true`

任务组 2 报告发现 npm 11.13.0 在安装带 `build` 脚本的 Git 包时，会把全局包留成指向 npm 临时 clone 的 symlink，随后临时目录被清理，导致 `rteam` 不可用。报告当时用 `--install-links=true` 绕过。

进一步验证表明：

- npm 11.13.0 的 Git 安装路径会对名为 `build` 的脚本（以及 `prepare`/`prepack`/`postinstall` 等生命周期脚本）走“保留 symlink”的分支；
- 把 `build` 重命名为 `compile` 后，`npm install -g git+...` **不加任何额外参数**即可正常复制安装并运行 `rteam --version`；
- tarball 安装不受影响。

因此修订为：

- 任务组 3 将 `build` 脚本重命名为 `compile`，并更新所有引用；
- 用户安装文档不再出现 `--install-links=true`；
- Git URL 安装作为支持的安装路径，但 tarball/npm 仍是首选；
- `docs/release.md`/报告中的 `--install-links=true` 保留为历史验证记录，不再作为用户指令；
- 增加干净 clone Git 安装（无额外 flag）的回归检查。

---

## 3. 微观决策授权范围

执行 AI 可以自行决定：

- release artifact 的具体形式（提交 `dist/`、release 分支、tarball、npm publish）在满足 D1 的前提下。
- CI 工具、检查脚本、`rteam doctor` 输出格式。
- `dist` 一致性检查的实现方式。
- 安装测试的临时目录、清理和 fake-pi 使用。
- 安装矩阵的排版和措辞；脚本重命名后使用 `npm run compile`，不保留 `build` alias。
- npm 包的发布元数据（keywords、repository、homepage、bugs）。

以下不得自行变更：

- 不把 `rteam` 改成纯 pi 扩展。
- 不删除现有 per-employee wrapper 身份机制。
- 不新增 root pi extension / `pi` manifest 来假装 `pi install` 支持 CLI。
- 不引入 `postinstall` 写 PATH / 全局 shim。
- 不把 `pi install` 的行为描述成“支持 rteam CLI”。

---

## 4. 异常与变动汇报机制

执行 AI 在以下情况必须停止并汇报：

- 提交/发布 `dist` 后与源码不一致，或 CI 无法稳定复现；
- `npm install -g` 在干净环境/目标平台失败；
- 重命名 `build` 后仍出现 npm Git 安装 symlink 行为，或发现其它必需脚本触发该行为；
- `pi install` 行为与 pi 1.7.0 文档/实测不一致；
- 为兼容 `pi install` 而需要改变 per-employee wrapper、权限或身份模型；
- 任何改动会改变 Phase 1 的运行语义。

---

## 5. 任务分组

### ✅ 任务组 1：安装性探查（已完成）

- **难度评级**：⭐⭐ [中等]
- **状态**：已完成，结论见第 1 节。
- **证据**：
  - `pi install --local -a git:github.com/RobinEatCorn/pi-rteam` 成功但无资源/无 bin/无 dist；
  - `pi -p` 工具列表无 `rteam`；
  - `dist/` 未被 Git 跟踪；
  - `npm pack` tarball 安装可用。
- **不需要重复探查**；后续直接进入发布物修复。

### ✅ 任务组 2：Release artifact 与构建一致性（已完成）

- **难度评级**：⭐⭐ [中等]
- **状态**：已完成（2026-11）。选择提交 `dist/`；实现与验证记录见 `docs/release.md`。
- **目标**：让从 GitHub 获取的包包含可直接运行的 `dist/`，并保证它和 `src/` 一致。
- **行动项**：
  - [x] 决定 artifact 策略：提交 `dist/` 到 Git（已从 `.gitignore` 移除 `dist/`），并在 CI 中校验 `dist` 与源码一致。
  - [x] 添加 `scripts/check-dist.sh`：
    - 在干净临时目录执行 `npm ci && npm run build`；
    - 逐文件比较临时 `dist/` 与仓库 `dist/`；
    - 不一致则失败并提示运行 `npm run build`；
    - 额外检查 `dist/cli.js` 的可执行位和 shebang。
  - [x] 添加 `npm run release:check` = typecheck + check-dist + test + build + `npm pack --dry-run`。check-dist 放在 test/build 之前，避免 `pretest`/build 掩盖过期 `dist`。
  - [x] 确保 `dist/cli.js` 有可执行位（`npm run build` 中 `chmod +x`，Git 索引为 `100755`）。
  - [x] 验证干净 clone 的 `npm install -g git+file://...` 能生成可用的 `rteam`。任务组 2 当时用 `--install-links=true` 绕过 npm 11.13.0 的 symlink 行为；该 workaround 已被 2.1 的 `build` → `compile` 方案取代，不再作为用户安装方式。
  - [x] 不选择 npm publish 作为唯一发布方式；tarball 流程已验证 `npm install -g <tarball>`。
- **验收结果**：
  - 干净 clone 不手工 build，Git 安装和 tarball 安装的 `rteam --version` 均为 `0.1.0`；
  - `npm run release:check` 通过（typecheck、80/80 tests、check-dist、pack dry-run）；
  - 人为制造 `dist` 漂移时 `check-dist` 以非零退出，CI 可据此失败；
  - `npm run acceptance` 通过。

### ✅ 任务组 3：CLI 安装路径与 `rteam doctor`（已完成）

- **难度评级**：⭐⭐ [中等]
- **状态**：已完成（2026-11）。`build` → `compile` 重命名和无 flag Git 安装均已验证；实现提交见 `f13e551`。
- **目标**：给用户一条可靠、可诊断的 CLI 安装路径，并且安装时不需要额外 npm flag。
- **行动项**：
  - [x] **重命名 build 脚本（解决 npm 11.13.0 Git 安装 symlink 问题）**：
    - `package.json` 的 `build` 改为 `compile`；没有保留同名 `build` alias。
    - 更新了 `release:check`、`pretest`、`prepublishOnly`、`scripts/check-dist.sh`、`scripts/acceptance.sh`、README、`docs/release.md`、`docs/acceptance.md` 中所有命令引用。
    - 确认没有 `build`、`prepare`、`prepack`、`postinstall` 脚本。
    - 干净 clone + `npm install -g git+file://...` 不加 `--install-links=true` 通过，安装结果为普通目录而不是 symlink。
  - [x] 新增 `rteam doctor`：
    - Node.js >= 20；
    - `pi` 在 PATH 或 `RTEAM_PI_BIN` 指向可执行文件，并检查 `pi --version` >= 1.7.0；
    - 当前包 `dist/cli.js` 存在、可执行、带 Node shebang；
    - 全局 `auth.json` / `models.json` 状态；
    - 当前工作区 `.rteam` 状态；
    - `.rteam/locks` 可写（目录不存在时探测 `.rteam`，不创建持久状态）。
    - 支持 `--json`、`--global-agent-dir <dir>`；错误退出 1，仅 warning 退出 0。
  - [x] README 安装矩阵：
    - 推荐：`npm install -g rteam`（发布后）；
    - GitHub 直装：`npm install -g git+https://github.com/RobinEatCorn/pi-rteam.git`（无需额外 flag；tarball 更稳定）；
    - tarball：`npm install -g ./rteam-0.1.0.tgz`；
    - 开发：`npm install && npm run compile && npm link`；
    - 明确：`pi install` 不是 rteam CLI 的安装方式。
  - [x] 添加 `scripts/install-smoke.sh` 和 `npm run test:install`：
    - `npm pack` → 临时 prefix 全局安装 → `rteam --version` → `rteam doctor`；
    - 干净 clone + `npm install -g git+file://...`（不带 `--install-links`）→ 检查安装目录不是 symlink → `rteam --version` → `rteam doctor`；
    - 干净 clone + `npm install -g --install-links=true ...` 只作为 npm 回归对照，不作为用户路径。
  - [x] 处理 `RTEAM_PI_BIN` 在 doctor 中的诊断：
    - 覆盖缺失路径、非可执行文件、版本过旧、PATH 回退；
    - 有单元测试覆盖。
- **验收结果**：
  - `npm run test:install` 通过：tarball 安装、无 flag Git 安装、Git 回归对照均成功；
  - `rteam doctor` 在健康安装上退出 0；Node/pi/dist/workspace 问题会退出 1；
  - `npm test` 90/90 通过（新增 10 项 doctor 测试）；
  - `npm run acceptance` 通过（验收脚本包含 doctor 检查）；
  - README 安装矩阵不含 `--install-links=true`，用户不会看到该 workaround。

### ⏸️ 任务组 4：`pi install` 兼容层（D1=A，不执行）

- **状态**：不纳入 Phase 2 范围。
- **原因**：D1 已确认 `pi install` 不承担 rteam CLI 的安装职责；不新增 root extension、`pi` manifest 或全局 shim。
- **未来触发条件**：只有用户明确要求“`pi install` 至少安装员工侧扩展”时，才重新规划 root extension + env 身份 + 去重策略。
- **当前替代**：继续使用 `rteam recruit`/`rteam update` 生成的 per-employee wrapper；README 说明 `pi install` 不适用于 rteam CLI。

### ✅ 任务组 5：发布、文档与验收（已完成；npm registry 待凭据）

- **难度评级**：⭐ [简单]
- **状态**：已完成（2026-11）。tag、GitHub Release、CI 和报告已完成；npm 实际发布等待登录凭据。
- **目标**：完成可复现的 release 流程。
- **行动项**：
  - [x] 更新 README：安装、升级、卸载、故障排查。
  - [x] 更新 `docs/acceptance.md`：加入 Phase 2 安装验收矩阵和 doctor 检查表。
  - [x] 添加 GitHub Actions/CI：
    - `.github/workflows/ci.yml`；
    - Node.js 20 和 24 矩阵；
    - `npm ci` → `npm run check-dist` → `npm run acceptance` →
      `npm run test:install`；
    - 首次成功运行：`https://github.com/RobinEatCorn/pi-rteam/actions/runs/46148508218`。
  - [x] 打 annotated tag `v0.1.0`；生成 GitHub Release：
    - `https://github.com/RobinEatCorn/pi-rteam/releases/tag/v0.1.0`；
    - 附件 `rteam-0.1.0.tgz`。
  - [x] `npm publish --dry-run` 通过。
  - [ ] `npm publish` 未执行：本环境没有 npm 登录凭据（`ENEEDAUTH`）。发布后需验证
    `npm install -g rteam@0.1.0` → `rteam --version` → `rteam doctor`。
  - [x] 写 `plan/rteam-phase-2-report.md` 记录结果。
- **验收结果**：
  - `npm run release:check`、`npm run acceptance`、`npm run test:install` 全部通过；
  - 真实 GitHub URL 无 flag 安装通过，doctor 健康；
  - CI 在 Node 20/24 上通过；
  - README 明确 `pi install` 不是 CLI 安装方式；
  - 唯一外部待办是 npm registry 发布。

---

## 6. 建议执行顺序

1. 任务组 2（dist/release artifact）。
2. 任务组 3（CLI 安装 + doctor）。
3. 任务组 5（发布/文档/验收）。
4. 任务组 4 保持不执行，直到用户明确要求 `pi install` 兼容层。

---

## 7. 最终建议

- **D1=A 已定稿**：`rteam` 作为 CLI 通过 npm/tarball 安装；这是主入口，也是当前代码验证过的路径。
- **不要用 `pi install` 安装 CLI**：它不会安装 `bin`，也不会自动 build；强行做会引入 shim/PATH/Windows/权限问题。
- **不要在 README 中暗示 `pi install git:...` 可以直接使用 rteam**。应明确写出它的实际行为，并给出 npm/tarball 安装方式。
- **不要要求用户加 `--install-links=true`**：通过把 `build` 脚本重命名为 `compile` 消除 npm 11.13.0 的 Git 安装 symlink 问题。
- Phase 2 的最小闭环：重命名 `build` → `compile` → 提交 `dist` → `check-dist` → `rteam doctor` → tarball/无 flag Git 安装 smoke → 文档与 release。
- 任务组 4（`pi install` 兼容层）已挂起；除非用户以后明确要求，不再讨论。
