# rteam Phase 2 · 发布与验收报告

> 状态：Phase 2 已完成；npm registry 发布待凭据。
> 日期：2026-11-28。
> 环境：Linux/WSL2，Node.js 24.16.0，npm 11.13.0，pi 1.7.0。
> 发布标签：`v0.1.0`。
> GitHub Release：`https://github.com/RobinEatCorn/pi-rteam/releases/tag/v0.1.0`。
> 主机 CI：`https://github.com/RobinEatCorn/pi-rteam/actions/workflows/ci.yml`。
> 本报告随后作为独立文档提交；标签指向包含本报告的 Phase 2 最终提交。

---

## 0. 结论摘要

Phase 2 完成了 rteam 的安装、诊断和发布闭环：

- **Artifact**：提交 `dist/`，用 `scripts/check-dist.sh` 校验源码与产物一致。
- **构建入口**：`build` 重命名为 `compile`，消除 npm 11.13.0 Git 安装
  symlink 问题；用户 Git 安装不需要 `--install-links=true`。
- **安装诊断**：新增 `rteam doctor`，覆盖 Node、pi、dist、凭据、工作区、锁目录。
- **安装验证**：tarball、无 flag Git URL、真实 GitHub URL 均验证通过。
- **CI**：GitHub Actions 在 Node.js 20/24 上运行 check-dist、acceptance 和
  tarball/Git 安装 smoke。
- **发布**：创建 annotated tag `v0.1.0`，生成 GitHub Release 并附带
  `rteam-0.1.0.tgz`。
- **npm**：`npm publish --dry-run` 通过；本环境没有 npm 登录凭据，因此未向
  registry 发布。

最终验证：

```text
npm run typecheck       ✅
npm test                ✅ 90/90
npm run check-dist      ✅
npm run release:check   ✅
npm run acceptance      ✅ PASS
npm run test:install    ✅ PASS
GitHub Actions          ✅ Node 20 + Node 24
```

---

## 1. 背景与 D1

Phase 2 的触发问题是：`pi install git:...` 能克隆和安装依赖，但不会构建、
不会安装 npm `bin`，也没有 root pi 资源，因此不能作为 rteam CLI 的安装方式。

宏观决策 D1=A 保持不变：

- `rteam` CLI 通过 npm/tarball/Git 安装；
- `pi install` 不承担 CLI 安装职责；
- 员工侧 `rteam-agent` 继续按员工生成，不做全局扩展；
- 不新增 root extension、`pi` manifest、`postinstall` PATH shim。

Phase 2 只改变发布/安装/诊断，不改变 Phase 1 的运行语义、权限和身份模型。

---

## 2. 任务组结果

### 2.1 任务组 1：安装性探查

已完成。确认 `pi install` 无资源、无 bin、无 dist，不能安装 CLI。
结论直接进入发布物修复。

### 2.2 任务组 2：Release artifact 与构建一致性

完成内容：

- `.gitignore` 移除 `dist/`，提交完整构建产物。
- `dist/cli.js` 在 Git 中为 `100755`，保留 Node shebang。
- 新增 `scripts/check-dist.sh`：
  - 在干净临时目录 `npm ci && npm run compile`；
  - 比较临时 `dist/` 与仓库 `dist/`；
  - 检查可执行位和 shebang；
  - 人为制造漂移时退出码 1。
- 新增 `npm run release:check`：
  `typecheck → check-dist → test → compile → npm pack --dry-run`。
- `check-dist` 故意放在 test/compile 之前，避免 `pretest` 覆盖待检查的 `dist/`。
- 新增 `docs/release.md`，记录 artifact 策略和验证流程。

报告：`plan/rteam-phase-2-task-group-2-report.md`。

### 2.3 任务组 3：CLI 安装路径与 `rteam doctor`

完成内容：

- `package.json` 的 `build` 重命名为 `compile`，不保留 alias。
- 更新所有脚本和文档引用；包内没有 `build`、`prepare`、`prepack`、
  `postinstall`。
- 真实 GitHub URL 无 flag 安装验证通过。
- 新增 `rteam doctor`：
  - Node.js >= 20；
  - `pi` 在 PATH 或 `RTEAM_PI_BIN`；
  - `pi --version` >= 1.7.0；
  - `dist/cli.js` 存在、可执行、带 Node shebang；
  - 全局 auth/models；
  - 当前 `.rteam` 工作区；
  - 锁目录可写。
  - 支持 `--json`、`--global-agent-dir`；error 返回 1，warning 返回 0。
- README 安装矩阵：npm、GitHub、tarball、开发 checkout；明确 `pi install`
  不是 CLI 安装器。
- 新增 `scripts/install-smoke.sh` / `npm run test:install`：
  - tarball 安装 + doctor；
  - 干净 clone + 无 flag Git 安装 + doctor；
  - `--install-links=true` 仅作为 npm 回归对照。
- 新增 10 项 doctor 测试；测试总数达到 90。

报告：`plan/rteam-phase-2-task-group-3-report.md`。

### 2.4 任务组 5：发布、文档与验收

完成内容：

- README 增加升级、卸载、故障排查章节。
- `docs/acceptance.md` 增加 Phase 2 安装验收矩阵和 doctor 检查表。
- 新增 `.github/workflows/ci.yml`：
  - Node.js 20 和 24；
  - `npm ci`；
  - `npm run check-dist`（先于任何构建）；
  - `npm run acceptance`；
  - `npm run test:install`。
- 补充 npm 包元数据：`repository`、`homepage`、`bugs`、`keywords`。
- 创建 tag `v0.1.0` 和 GitHub Release，附带 tarball。
- 执行 `npm publish --dry-run`；未实际 publish（无凭据）。

任务组 4（`pi install` 兼容层）按 D1 保持不执行。

---

## 3. 安装矩阵

| 路径 | 命令 | 结果 | 说明 |
|---|---|---|---|
| npm registry | `npm install -g rteam` | ⏳ 未发布 | 包名可用；`npm publish --dry-run` 通过；无 npm 登录凭据 |
| GitHub Git URL | `npm install -g git+https://github.com/RobinEatCorn/pi-rteam.git` | ✅ | 真实 GitHub 安装，无 `--install-links`，`rteam --version` = `0.1.0`，doctor OK |
| release tarball | `npm install -g ./rteam-0.1.0.tgz` | ✅ | `npm run test:install` |
| 开发 checkout | `npm install && npm run compile && npm link` | ✅ | Phase 1 link 回归；doctor |
| npm Git 回归对照 | `npm install -g --install-links=true git+...` | ✅ | 仅 smoke 对照，不是用户路径 |
| `pi install git:...` | — | ❌ 不支持 | 不安装 npm `bin`；README 已明确 |

安装后统一建议：

```bash
rteam --version
rteam doctor
```

---

## 4. `rteam doctor` 结果模型

| Check | 通过条件 | 失败处理 |
|---|---|---|
| Node.js | >= 20 | error + 安装 Node 提示 |
| pi command | PATH 或 RTEAM_PI_BIN 可执行 | error + PATH/环境变量提示 |
| pi version | >= 1.7.0 | 旧版本 error；无法解析 warning |
| dist CLI | 存在、可执行、Node shebang | error + compile/reinstall 提示 |
| auth.json | 可读 | warning + 凭据路径提示 |
| models.json | 可读 | warning + 凭据路径提示 |
| workspace | 有效 `.rteam` | 无公司 warning；损坏 error |
| lock directory | 可写 | error + 权限提示；无公司 skip |

健康示例：

```text
[ok] Node.js: 24.16.0 (requires >= 20)
[ok] pi command: Found pi on PATH: pi
[ok] pi version: 1.7.0 (requires >= 1.7.0)
[ok] dist CLI: Found executable .../dist/cli.js
[ok] auth.json: Found ~/.pi/agent/auth.json
[ok] models.json: Found ~/.pi/agent/models.json
[ok] Workspace: Company found at .../.rteam
[ok] Lock directory: Company directory is writable; locks/ will be created on demand

Result: 8 ok, 0 warning(s), 0 error(s), 0 skipped
```

---

## 5. 自动化验证

### 5.1 本地

```text
npm run typecheck       ✅
npm test                ✅ 90/90
npm run check-dist      ✅
npm run release:check   ✅
npm run acceptance      ✅ PASS
npm run test:install    ✅ PASS
```

`release:check` 的 pack dry-run 包含：

- `dist/cli.js`、声明、source map；
- docs、examples、plan、README；
- `package.json` 中的 `bin.rteam` 指向 `dist/cli.js`。

### 5.2 Node.js 20

为 CI 矩阵在本机安装 Node.js 20.20.2（npm 10.8.2）并执行：

```text
npm ci                  ✅
npm run check-dist      ✅
npm run acceptance      ✅ PASS
npm run test:install    ✅ PASS
```

### 5.3 GitHub Actions

工作流：

```text
.github/workflows/ci.yml
```

矩阵和步骤：

```text
Node.js 20 / 24
npm ci
npm run check-dist
npm run acceptance
npm run test:install
```

首次成功运行：

```text
https://github.com/RobinEatCorn/pi-rteam/actions/runs/46148508218
```

`check-dist` 在 acceptance/compile 之前执行，确保过期 `dist` 会让 CI 失败。

---

## 6. 真实 GitHub 安装验证

在任务组 5 的推送后，从公开仓库执行：

```bash
TMP="$(mktemp -d)"
PREFIX="$(mktemp -d)"
npm install -g --prefix "$PREFIX" \
  "git+https://github.com/RobinEatCorn/pi-rteam.git#master"
"$PREFIX/bin/rteam" --version
```

结果：

```text
0.1.0
doctor ok
real GitHub install: PASS
```

验证点：

- 未使用 `--install-links=true`；
- 安装目录是普通目录，不是 symlink；
- `rteam doctor --json` 健康，`summary.errors === 0`；
- 安装不需要执行 `npm install`/`npm run compile`。

---

## 7. 发布

### 7.1 Tag

```bash
git tag -a v0.1.0 -m "rteam 0.1.0"
```

Tag 指向包含本报告的 Phase 2 最终提交。

### 7.2 GitHub Release

Release 页面：

```text
https://github.com/RobinEatCorn/pi-rteam/releases/tag/v0.1.0
```

附件：

```text
rteam-0.1.0.tgz
```

Release notes 包含安装矩阵、`pi install` 限制和已知限制。

### 7.3 npm

```bash
npm publish --dry-run
```

结果：通过。实际 publish 未执行，因为本环境没有 npm 登录凭据：

```text
npm error code ENEEDAUTH
npm error need auth This command requires you to be logged in.
```

包名 `rteam` 当前在 registry 返回 404（尚未占用/发布）。发布后需要运行：

```bash
npm publish
npm install -g rteam@0.1.0
rteam --version
rteam doctor
```

---

## 8. 已知限制与残余项

1. **npm registry 未发布。** 需要 npm 登录和用户确认；`npm install -g rteam`
   在发布前不可用，GitHub/tarball 安装可用。
2. **Windows 原生安装 smoke 未执行。** CI 覆盖 Ubuntu Node 20/24；Windows
   仍使用 npm `.cmd` shim，建议后续补原生 runner。
3. **doctor 不验证凭据内容。** 只检查 auth/models 可读；真实模型请求仍需
   delegate/consult 验证。
4. **无 OS 级隔离。** Phase 1 的安全边界不变：bash 不能完全保护 `.rteam`，
   凭据对员工可读。
5. **npm Git 安装的历史问题。** `build` 已改为 `compile`；不要重新添加
   `build`/`prepare`/`prepack`/`postinstall`，否则 npm 11.13.0 可能重新出现
   symlink 行为。

---

## 9. 提交与发布记录

主要实现提交：

```text
62a0b9a build: commit dist and add release artifact checks
f13e551 feat: add rteam doctor and no-flag git install path
30bcc18 docs: mark phase 2 task group 3 complete
394877b test: cover doctor pi path diagnostics
c859ea0 docs: add phase 2 task group 3 report
e2ca550 docs: add upgrade, uninstall, troubleshooting, and CI
```

本报告和最终文档作为后续提交保存；tag `v0.1.0` 指向最终提交。

---

## 10. 复现命令

```bash
# 完整 release 检查
npm run release:check

# 端到端验收
npm run acceptance

# tarball + 无 flag Git 安装 smoke
npm run test:install

# 安装后诊断
rteam doctor
rteam doctor --json

# 真实 GitHub 安装
TMP="$(mktemp -d)"
PREFIX="$(mktemp -d)"
npm install -g --prefix "$PREFIX" \
  "git+https://github.com/RobinEatCorn/pi-rteam.git"
"$PREFIX/bin/rteam" --version
"$PREFIX/bin/rteam" doctor

# npm 发布检查（需要登录后才可真正 publish）
npm publish --dry-run
```

---

## 11. 最终状态

Phase 2 的安装与分发目标已闭环：

- 代码和构建产物一致；
- Git/tarball 安装可用；
- `rteam doctor` 可诊断安装问题；
- CI 覆盖构建、验收和安装路径；
- 有 tag 和带 tarball 的 GitHub Release。

唯一未完成的外部动作是 npm registry 发布，等待 npm 凭据和明确发布操作。
