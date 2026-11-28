# rteam Phase 2 · 任务组 3 实施报告

> 状态：任务组 3 已完成。
> 日期：2026-11-28。
> 环境：Linux (WSL2)，Node.js 24.16.0，npm 11.13.0，pi 1.7.0。
> 范围：`build` → `compile` 重命名、无 flag Git 安装、`rteam doctor`、README 安装矩阵、安装 smoke 测试。
> 实现提交：`f13e551`、`30bcc18`、`394877b`；本报告随后作为独立文档提交保存。
> 未修改 pi 核心，未改变 Phase 1 运行语义、权限或 per-employee wrapper 身份模型。

---

## 0. 结论摘要

任务组 3 完成了 CLI 安装路径和安装诊断：

- `package.json` 的 `build` 脚本重命名为 `compile`，没有保留 `build` alias。
- 所有仓库内命令引用已更新；包内不存在 `build`、`prepare`、`prepack`、`postinstall`。
- **npm 11.13.0 的 Git 安装 symlink 问题已消除**：干净 clone 后
  `npm install -g git+file://...` 不加 `--install-links=true` 即可安装并运行。
- 新增 `rteam doctor`，检查 Node、pi、dist、全局 auth/models、当前 `.rteam`
  工作区和锁目录可写性；支持 `--json` 和 `--global-agent-dir`。
- README 提供 npm、GitHub、tarball、开发 checkout 四条安装路径，并明确
  `pi install` 不是 rteam CLI 的安装方式。
- 新增 `scripts/install-smoke.sh` 和 `npm run test:install`：
  - tarball 安装 → `rteam --version` → `rteam doctor`；
  - 干净 clone + 无 flag Git 安装 → 检查不是 symlink → `rteam --version` →
    `rteam doctor`；
  - `--install-links=true` 仅作为 npm 回归对照，不作为用户路径。
- 测试从 80 项增加到 **90 项**，全部通过；验收脚本加入 doctor 检查。

最终验证：

```text
npm run typecheck       ✅
npm test                ✅ 90/90
npm run check-dist      ✅
npm run release:check   ✅
npm run acceptance      ✅ PASS
npm run test:install    ✅ PASS
```

---

## 1. 背景与目标

任务组 2 已把 `dist/` 提交到 Git，并发现 npm 11.13.0 在全局安装带 `build`
脚本的 Git 包时，会把包留成指向 npm 临时 clone cache 的 symlink；缓存清理后
`rteam` 命令不可用。任务组 2 当时使用 `--install-links=true` 绕过。

任务组 3 的目标是：

1. 通过重命名 `build` 脚本消除该 npm 行为，让用户无需额外 flag；
2. 提供可靠的安装后诊断命令 `rteam doctor`；
3. 编写四类安装路径的 README 矩阵；
4. 增加可重复执行的安装 smoke 测试；
5. 保证 Node/pi/dist/PATH 出问题时能被明确指出。

---

## 2. 关键实现

### 2.1 `build` → `compile`

`package.json` 现在使用：

```json
{
  "compile": "tsc -p tsconfig.json && chmod +x dist/cli.js",
  "pretest": "npm run compile",
  "prepublishOnly": "npm run compile && npm test"
}
```

更新范围：

```text
package.json
scripts/check-dist.sh
scripts/acceptance.sh
README.md
docs/release.md
docs/acceptance.md
```

没有保留 `build` alias。包内不存在 `prepare`、`prepack`、`postinstall`，避免
再次触发 npm 的 Git 安装 symlink 分支。

验证：

- 临时 clone 只把 `build` 重命名为 `compile`，全局 Git 安装即可正常复制目录；
- 完整仓库干净 clone + 无 flag Git 安装通过；
- 安装后的 `lib/node_modules/rteam` 是普通目录，不是 symlink。

### 2.2 `rteam doctor`

新增 `src/doctor.ts`，并在 `src/cli.ts` 注册 `doctor` 命令。

```bash
rteam doctor
rteam doctor --json
rteam doctor --global-agent-dir ~/.pi/agent
```

检查项与状态：

| ID | 检查 | 失败语义 |
|---|---|---|
| `node` | Node.js >= 20 | error |
| `pi-command` | `pi` 在 PATH，或 `RTEAM_PI_BIN` 是有效可执行文件 | error |
| `pi-version` | `pi --version` >= 1.7.0 | error；无法解析为 warning |
| `dist` | 当前包 `dist/cli.js` 存在、可执行、带 Node shebang | error |
| `global-auth.json` | 全局 auth.json 可读 | warning |
| `global-models.json` | 全局 models.json 可读 | warning |
| `workspace` | 当前工作区 `.rteam` 有效 | 无公司为 warning；损坏为 error |
| `lock-dir` | `.rteam/locks` 可写；目录不存在时探测 `.rteam` | error；无公司为 skip |

设计细节：

- 输出既支持文本，也支持 `--json`；退出码为 `0`（无 error）或 `1`（有 error）。
  warning 不改变退出码。
- 默认全局 agent 目录仍是 `~/.pi/agent`，支持 `RTEAM_GLOBAL_AGENT_DIR` 和
  `--global-agent-dir`。
- `RTEAM_PI_BIN`：
  - 缺失路径、非文件、不可执行都给出明确 error/hint；
  - 未设置时回退到 PATH 上的 `pi`；
  - 版本输出无法解析时报告 warning，不静默通过。
- `dist` 检查基于当前模块所在包根目录；源码 checkout 和全局安装都能定位。
- 锁目录不存在时只写入并删除一个临时 probe，不创建持久 `.rteam/locks`。
- 无 `.rteam` 不是安装失败：doctor 仍可运行，工作区检查为 warning，锁检查为
  skip。

健康安装示例：

```text
rteam doctor
cwd: /tmp/.../work
package: /path/to/rteam
credentials: /tmp/.../global

[ok] Node.js: 24.16.0 (requires >= 20)
[ok] pi command: Using RTEAM_PI_BIN=/path/to/fake-pi.mjs
[ok] pi version: 1.7.0 (requires >= 1.7.0)
[ok] dist CLI: Found executable /path/to/rteam/dist/cli.js
[ok] auth.json: Found /tmp/.../global/auth.json
[ok] models.json: Found /tmp/.../global/models.json
[ok] Workspace: Company found at /tmp/.../work/.rteam
[ok] Lock directory: Company directory is writable; locks/ will be created on demand: /tmp/.../work/.rteam/locks

Result: 8 ok, 0 warning(s), 0 error(s), 0 skipped
```

### 2.3 README 安装矩阵

README 现在覆盖：

| 路径 | 命令 |
|---|---|
| npm（发布后推荐） | `npm install -g rteam` |
| GitHub 直装 | `npm install -g git+https://github.com/RobinEatCorn/pi-rteam.git` |
| release tarball | `npm install -g ./rteam-0.1.0.tgz` |
| 开发 checkout | `npm install && npm run compile && npm link` |

每条路径后都建议运行：

```bash
rteam --version
rteam doctor
```

README 明确说明：

- `pi install` 安装 pi resources，不安装 npm `bin`；
- 员工侧 `rteam-agent` 由 `rteam recruit`/`rteam update` 按员工生成；
- 用户安装路径不需要 `--install-links=true`；
- tarball 比 Git URL 更稳定，但 Git URL 在 `dist/` 已提交时可用。

### 2.4 安装 smoke

新增 `scripts/install-smoke.sh`：

```bash
npm run test:install
```

流程：

1. 用 `npm pack` 生成 tarball；
2. 临时 prefix 全局安装 tarball；
3. `rteam --version` 校验版本；
4. 临时工作区 `rteam init`；
5. 用 fake-pi 和临时全局 auth/models 运行 `rteam doctor --json`，断言
   `ok === true` 且 `summary.errors === 0`；
6. 干净 clone 仓库；
7. 无 `--install-links` 全局安装 Git URL；
8. 断言 `lib/node_modules/rteam` 是目录而不是 symlink；
9. `rteam --version` 和 `rteam doctor --json`；
10. 额外执行 `--install-links=true` 安装作为 npm 回归对照，不用于用户路径。

脚本使用临时目录和 trap 清理，不依赖模型凭据或网络。

### 2.5 验收脚本

`scripts/acceptance.sh` 在 `init` 后增加 doctor 检查：

- 运行 `rteam doctor --global-agent-dir "$GLOBAL" --json`；
- 断言 `ok`；
- 断言 `node`、`pi-command`、`pi-version`、`dist`、`workspace`、
  `lock-dir` 均为 `ok`。

`test/fixtures/fake-pi.mjs` 增加 `--version` 支持，默认输出 `1.7.0`；
`FAKE_PI_VERSION` 可用于旧版本测试。

---

## 3. 交付物

```text
src/doctor.ts                      doctor 实现
src/cli.ts                         doctor 命令、帮助和文本输出
src/index.ts                       导出 doctor
src/scaffold.ts                    defaultGlobalAgentDir 支持 env 参数
test/doctor.test.ts                10 项 doctor 测试
test/fixtures/fake-pi.mjs          --version / FAKE_PI_VERSION
scripts/install-smoke.sh           tarball + 无 flag Git 安装 smoke
scripts/acceptance.sh              增加 doctor 检查
scripts/check-dist.sh              compile 命令引用
package.json                       compile、test:install、所有命令引用
README.md                          安装矩阵、doctor、开发命令
docs/release.md                    compile 流程、无 flag Git 验证、历史 npm 说明
docs/acceptance.md                 90 项测试与 doctor 验收
plan/rteam-phase-2-install.md      任务组 3 标记完成
dist/                              重新生成的构建产物
```

---

## 4. 测试与验证

### 4.1 自动化测试

```text
npm test
ℹ tests 90
ℹ pass 90
ℹ fail 0
```

新增 10 项 doctor 测试覆盖：

- 健康安装（8 项检查全部 ok）；
- Node 版本过低；
- pi 版本过低；
- `RTEAM_PI_BIN` 路径缺失；
- `RTEAM_PI_BIN` 不可执行；
- `RTEAM_PI_BIN` 未设置时回退 PATH；
- `dist/cli.js` 缺失；
- 无 `.rteam` + 缺凭据时仅 warning；
- 损坏 `.rteam` 时 error；
- CLI `doctor --json` 集成。

### 4.2 `release:check`

```text
npm run release:check   ✅
```

包含：

- typecheck；
- `check-dist`；
- 90/90 tests；
- `npm run compile`；
- `npm pack --dry-run`。

Pack 摘要（任务组 3 完成时）：

```text
name: rteam
version: 0.1.0
package size: 192.6 kB
unpacked size: 793.9 kB
total files: 109
```

### 4.3 `acceptance`

```text
npm run acceptance      ✅ PASS
```

其中包含 doctor 检查，且 fake-pi 版本为 1.7.0。

### 4.4 `test:install`

```text
== tarball install ==
tarball install: PASS
== clean clone Git install (no extra flags) ==
Git install without --install-links: PASS
== npm regression control (not a user install path) ==
npm regression control: PASS
install smoke: PASS
```

关键结论：

- 无 flag Git 安装是普通目录，不是 symlink；
- tarball 和 Git 安装后的 doctor 都通过；
- `--install-links=true` 只在回归对照中出现。

---

## 5. npm 11.13.0 行为复核

重命名后的完整仓库验证结果：

```bash
git clone <repo> "$TMP/rteam"
npm install -g --prefix "$PREFIX" "git+file://$TMP/rteam"
"$PREFIX/bin/rteam" --version   # 0.1.0
test -d "$PREFIX/lib/node_modules/rteam"
test ! -L "$PREFIX/lib/node_modules/rteam"
```

对照实验：

- 仅把 `build` 重命名为 `compile` 的临时 clone 即恢复正常复制安装；
- 完整仓库的 `prepublishOnly`、`pretest` 不会触发 symlink 分支；
- 含 `build`、`prepare`、`prepack`、`postinstall` 的包仍应视为风险。

因此当前策略是：

- 保持 `compile`；
- 不新增 `build` alias；
- 不新增上述生命周期脚本；
- `scripts/install-smoke.sh` 继续检查“不是 symlink”。

---

## 6. 已知限制

1. **doctor 的凭据检查不解析 auth/models 内容。** 它只检查路径可读性，避免读取
   或输出凭据；凭据是否能完成模型请求仍由实际 delegate/consult 验证。
2. **无公司时 doctor 只给 warning。** 这是安装诊断命令，不应因为用户还没执行
   `rteam init` 而失败；README 已说明。
3. **PATH 诊断使用 `spawnSync`。** 极端情况下包装脚本的退出码/输出格式可能无法
   解析，doctor 会报告 warning 或 error，而不是静默通过。
4. **Windows 未做原生安装 smoke。** 本轮验证环境为 Linux/WSL2；Windows 上 npm
   会生成 `.cmd` shim，仍建议后续 CI 覆盖。
5. **npm registry 未发布。** 当前没有 npm 登录凭据；`npm install -g rteam`
   路径要在任务组 5 发布后生效。
6. **GitHub Release 尚未创建。** 属于任务组 5。

---

## 7. 与计划的差异

| 项目 | 计划 | 实际 |
|---|---|---|
| 脚本重命名 | `build` → `compile`，不保留 alias | 已完成 |
| 生命周期脚本 | 不新增 `prepare`/`prepack`/`postinstall` | 已确认不存在 |
| `rteam doctor` | 指定检查项 | 已实现，额外支持 `--json`、`--global-agent-dir` 和 warning/error 分级 |
| 安装 smoke | tarball + 无 flag Git + flag 对照 | 已实现为 `npm run test:install` |
| README 安装矩阵 | 四类路径 | 已实现，并明确 `pi install` 不是 CLI 安装器 |
| 用户文档中的 `--install-links` | 不再作为用户指令 | README 已移除；只在 docs/release 历史说明和 smoke 对照中出现 |

---

## 8. 提交记录

```text
f13e551 feat: add rteam doctor and no-flag git install path
30bcc18 docs: mark phase 2 task group 3 complete
394877b test: cover doctor pi path diagnostics
```

本报告作为后续独立提交保存。以上提交尚未 push。

---

## 9. 后续（任务组 5）

任务组 5 需要完成：

1. README 的升级、卸载、故障排查章节；
2. `docs/acceptance.md` 安装验收矩阵；
3. GitHub Actions：typecheck、test、compile、check-dist、tarball install、
   无 flag Git install；
4. 打 tag `v0.1.0`，生成 GitHub Release，附 tarball；
5. npm publish（取决于凭据和用户确认）；
6. 写 `plan/rteam-phase-2-report.md`。

---

## 10. 快速复现

```bash
# 完整 release 检查
npm run release:check

# 验收（包含 doctor）
npm run acceptance

# tarball + 无 flag Git 安装 smoke
npm run test:install

# 单独运行 doctor
rteam doctor
rteam doctor --json
rteam doctor --global-agent-dir ~/.pi/agent

# 检查包内没有风险脚本
node -e '
const s = require("./package.json").scripts;
for (const k of ["build", "prepare", "prepack", "postinstall"]) {
  if (k in s) throw new Error(`unexpected script: ${k}`);
}
'
```
