# rteam Phase 2 · 任务组 2 实施报告

> 状态：任务组 2 已完成。
> 日期：2026-11-28。
> 环境：Linux (WSL2)，Node.js 24.16.0，npm 11.13.0，pi 1.7.0。
> 范围：release artifact 策略、`dist` 一致性校验、`release:check`、干净 clone 与 tarball 安装验证。
> 实现提交：`62a0b9a`、`df8fcfc`、`111fb9d`、`c3a0d18`；本报告随后作为独立文档提交保存。
> 未修改 pi 核心，未改变 Phase 1 运行语义和 per-employee wrapper 身份模型。

---

## 0. 结论摘要

任务组 2 解决了“从 GitHub 获取的包没有可运行 `dist/`”的问题：

- 选择 **提交 `dist/` 到 Git** 的 artifact 策略，并从 `.gitignore` 移除 `dist/`。
- 提交了完整构建产物：88 个文件，约 656 KB。
- `dist/cli.js` 在 Git 索引中为可执行文件（`100755`），并保留 Node shebang。
- 新增 `scripts/check-dist.sh`：在干净临时目录执行 `npm ci && npm run build`，逐文件比较临时 `dist/` 与仓库 `dist/`，同时校验可执行位和 shebang。
- 新增 `npm run check-dist` 和 `npm run release:check`。
- 新增 `docs/release.md`，记录 artifact 策略、检查流程、tarball/Git 安装验证和 npm 注意事项。
- 干净 clone 不做任何手工构建即可安装：
  - tarball 安装：`rteam --version` → `0.1.0`；
  - Git 安装（npm 11.13.0 需 `--install-links=true`）：`rteam --version` → `0.1.0`。

最终验证结果：

```text
npm run release:check   ✅ typecheck + check-dist + 80/80 tests + build + pack
npm run acceptance      ✅ PASS
dist 漂移检测            ✅ 人为制造漂移时 check-dist 退出码 1
干净 clone Git 安装      ✅ rteam --version = 0.1.0
干净 clone tarball 安装  ✅ rteam --version = 0.1.0
```

---

## 1. 背景与目标

Phase 2 任务组 1 已确认：`pi install git:...` 能克隆仓库并执行
`npm install --omit=dev`，但不会构建、不会安装 npm `bin`，因此不能作为 rteam
CLI 的安装方式。D1 已定稿为 A：**`rteam` CLI 通过 npm/tarball 安装，不使用
`pi install` 安装 CLI。**

在该前提下，任务组 2 的目标是：

1. 让 Git 仓库本身包含可直接运行的 `dist/`；
2. 保证提交的 `dist/` 与 `src/` 一致；
3. 提供一条可重复执行的 release 检查；
4. 验证干净 clone 不手工 build 也能安装出可用的 `rteam`。

---

## 2. 关键决策

### 2.1 Artifact 策略：提交 `dist/`

选择提交 `dist/`，而不是只依赖 npm publish 或 release 分支。

理由：

- 从 GitHub 直接安装时，npm 不会自动执行项目的 build；`dist/` 必须在仓库中；
- `dist/` 已由 `npm run build` 生成，且当前构建是确定性的；
- tarball、Git URL、`npm link`、本地开发四条路径可以共用同一份产物；
- 不引入 `postinstall` 写 PATH、全局 shim 或额外发布分支。

保留的发布路径：

| 路径 | 状态 |
|---|---|
| `npm install -g .`（本地已 build） | ✅ |
| `npm link` | ✅ |
| `npm pack` + `npm install -g ./rteam-0.1.0.tgz` | ✅ |
| `npm install -g git+...`（干净 clone，`--install-links=true`） | ✅ |
| `pi install git:...` 安装 CLI | ❌ 按 D1 不支持，README 需明确 |

### 2.2 `release:check` 的顺序调整

计划文本写的是：

```text
typecheck + test + build + check-dist + npm pack --dry-run
```

实际实现为：

```text
typecheck + check-dist + test + build + npm pack --dry-run
```

原因：`npm test` 带 `pretest`，会先执行 `npm run build`。如果 `check-dist`
放在 test/build 之后，它看到的 `dist/` 已经被本地重新构建覆盖，提交中的过期
`dist/` 会被掩盖，CI 也就无法发现漂移。因此把 `check-dist` 提前到任何构建步骤
之前。这个调整属于任务组 2 允许的“dist 一致性检查实现方式”决策。

### 2.3 不做 npm publish 专用流程

本阶段没有选择 npm publish 作为唯一发布方式，也没有新增 release 分支。
tarball 流程保留并已验证；npm publish 可在任务组 5 按需补充。

---

## 3. 交付物

### 3.1 文件

```text
.gitignore                         移除 dist/ 忽略规则
dist/                              88 个已提交构建文件
scripts/check-dist.sh              干净构建 + dist 一致性检查
package.json                       新增 check-dist、release:check
docs/release.md                    release artifact 与安装验证文档
README.md                          Development 段补充 dist/release 说明
plan/rteam-phase-2-install.md      任务组 2 标记完成
```

### 3.2 `dist/` 规模

```text
文件数：88
总大小：约 656 KB
dist/cli.js 模式：100755
dist/cli.js SHA-256：1175352ea4815f705614c913a11cca2de3cfd33bbf226c005f0aee9e7fd3761d
```

`dist/` 包含：

- 所有 `src/*.ts` 对应的 `.js`；
- `.d.ts` 声明文件；
- `.d.ts.map` 与 `.js.map` source map；
- 可执行的 `dist/cli.js`。

### 3.3 npm scripts

```json
{
  "build": "tsc -p tsconfig.json && chmod +x dist/cli.js",
  "check-dist": "bash scripts/check-dist.sh",
  "test": "tsx --test test/*.test.ts",
  "typecheck": "tsc -p tsconfig.json --noEmit",
  "acceptance": "bash scripts/acceptance.sh",
  "release:check": "npm run typecheck && npm run check-dist && npm test && npm run build && npm pack --dry-run",
  "prepublishOnly": "npm run build && npm test",
  "pretest": "npm run build"
}
```

---

## 4. 实现细节

### 4.1 `dist/` 入库

- `.gitignore` 删除 `dist/`。
- `git add dist` 提交全部 88 个文件。
- `git update-index --chmod=+x dist/cli.js` 确保 Git 索引记录可执行位。
- `scripts/check-dist.sh` 也设置为 `100755`（通过 `npm run check-dist` 调用时
  不依赖该位，但保持脚本可直接执行）。
- `package.json` 的 `files` 已包含 `dist`，`bin.rteam` 指向
  `./dist/cli.js`，无需修改。

### 4.2 `scripts/check-dist.sh`

流程：

1. 定位仓库根目录；
2. 创建临时目录并注册清理 trap；
3. 复制以下输入到临时目录：
   - `package.json`
   - `package-lock.json`
   - `tsconfig.json`
   - `src/`
4. 在临时目录执行 `npm ci --no-audit --no-fund --silent`；
5. 在临时目录执行 `npm run build`；
6. 用 `diff -ru` 比较仓库 `dist/` 与临时 `dist/`；
7. 若不一致：
   - 打印前 240 行 diff；
   - 提示运行 `npm run build` 并提交 `dist/`；
   - 退出码 1；
8. 检查 `dist/cli.js`：
   - 必须存在且可执行；
   - 第一行必须是 `#!/usr/bin/env node`；
9. 全部通过时打印 `check-dist: dist/ matches a clean build of src/.`。

实现没有直接在当前工作区执行 `npm run build`，因此不会先覆盖待检查的
`dist/`，能真实发现提交产物过期或手工修改。

### 4.3 `docs/release.md`

新增维护者文档，覆盖：

- `dist/` 提交策略和“不要手改 `dist/`”规则；
- 构建、`check-dist`、`release:check` 的用途；
- `npm pack --dry-run` 的包内容要求；
- release tarball 安装验证；
- 干净 Git clone 安装验证；
- npm 11.13.0 的 `--install-links=true` 注意事项；
- CI 必须先运行 `check-dist`、再执行任何 build 的约束。

### 4.4 README

README 的 Development 段新增：

- `dist/` 已提交，修改 `src/` 后必须重新 build 并一起提交；
- `npm run check-dist` 的作用；
- `npm run release:check` 的组合检查；
- 指向 `docs/release.md`。

本阶段没有改写 README 的安装矩阵；那属于任务组 3。

### 4.5 代码与运行语义

本任务组只修改构建/发布相关文件，没有修改 `src/`、`test/`、CLI 行为、权限、
锁、RPC、compact 或 per-employee wrapper。Phase 1 运行语义不变。

---

## 5. 验证结果

### 5.1 `npm run release:check`

最终执行结果：

```text
typecheck                               ✅
check-dist                              ✅ dist/ matches a clean build
tests                                   ✅ 80/80 pass
build                                   ✅
npm pack --dry-run                      ✅
```

Pack 摘要：

```text
name: rteam
version: 0.1.0
filename: rteam-0.1.0.tgz
package size: 178.5 kB
unpacked size: 735.9 kB
total files: 104
```

`dist/cli.js`、`dist/index.js`、`docs/release.md` 等均包含在 tarball 中。

### 5.2 `npm run acceptance`

```text
acceptance: PASS
```

覆盖 Phase 1 的 fake-pi 端到端流程：init、recruit、delegate、consult、status、
manual compact、automatic compaction、RPC `compact_self`、chat handoff、
permission update。

### 5.3 `dist` 漂移检测

人为向 `dist/index.js` 追加一行后执行：

```bash
bash scripts/check-dist.sh
```

结果：

```text
check-dist: dist/ is out of date with src/.
Run 'npm run build' and commit the resulting dist/ files.
exit=1
```

随后恢复 `dist/index.js`，`git status` 保持干净。该验证证明 CI 可以用
`npm run check-dist` 阻止过期 `dist` 被发布。

### 5.4 Tarball 安装

```bash
npm pack --pack-destination "$TMP"
npm install -g --prefix "$PREFIX" "$TMP/rteam-0.1.0.tgz"
"$PREFIX/bin/rteam" --version
```

结果：

```text
0.1.0
tarball install: PASS
```

tarball 内含 `package/dist/cli.js`，安装过程不需要构建。

### 5.5 干净 clone 的 Git 安装

```bash
git clone <repo> "$TMP/rteam"
PREFIX="$TMP/prefix"
npm install -g --prefix "$PREFIX" --install-links=true \
  "git+file://$TMP/rteam"
"$PREFIX/bin/rteam" --version
```

结果：

```text
0.1.0
clean clone git install: PASS
```

验证条件：

- clone 中直接存在可执行的 `dist/cli.js`；
- clone 内没有执行 `npm install`、`npm run build` 或任何手工构建；
- 安装后 `dist/cli.js`、`dist/index.js` 存在；
- `rteam --version` 正常输出。

---

## 6. 重要发现：npm 11.13.0 的 Git 全局安装行为

在不加 `--install-links=true` 时：

```bash
npm install -g --prefix "$PREFIX" "git+file://$TMP/rteam"
```

npm 报告成功，但安装结果是一个指向 npm 临时 cache clone 的 symlink：

```text
$PREFIX/lib/node_modules/rteam
  -> /home/.../.npm/_cacache/tmp/git-cloneXXXXXX
```

该临时目录随后被清理，导致：

```text
$PREFIX/bin/rteam: No such file or directory
```

复现范围：

- npm 11.13.0；
- Node.js 24.16.0；
- 使用 `--prefix` 的全局安装；
- 默认全局 prefix 下的最小化复现也出现相同行为；
- `git+file://` 和 `git+http://` 均复现；
- 最小化复现显示 scripts 的存在与 symlink 行为相关：不含 lifecycle scripts 的
  包多次正常复制安装，包含 scripts（包括仅有 `build`）的包多次出现 symlink
  行为。这不是 rteam 独有。

这说明问题在 npm 客户端对“带 lifecycle scripts 的 Git 全局依赖”的处理，而不是
rteam 的 `dist/` 或 `bin` 配置。`--install-links=true` 会强制 npm 把 Git
checkout 打包为普通依赖，从而正常安装。

处理方式：

- 在 `docs/release.md` 记录该限制和 workaround；
- 任务组 3 的 README 安装矩阵和安装 smoke 测试应对 Git 源安装显式使用
  `--install-links=true`；
- tarball 安装不受影响，仍作为最稳定的 release artifact 路径。

**这是一个需要用户知悉的安装路径注意事项。** 当前没有通过修改 rteam 包
（例如删除 scripts、增加 no-op `prepare`）来绕过 npm 客户端行为；任务组 3 可
决定是否在 README 中把 Git 源安装标注为“需 `--install-links=true`”。

---

## 7. 已知限制与残余项

1. **`check-dist` 依赖 npm 安装。** 它执行 `npm ci`，在无网络且无 npm cache 的
   环境会失败。CI 和开发机应允许访问 npm registry 或预置缓存。
2. **Windows 可执行位语义。** 本任务组在 Linux/WSL2 验证。Windows 上 npm 会生成
   `.cmd` shim；Git 索引的 `100755` 仍会被保留，但未在原生 Windows 上执行安装
   smoke。
3. **`release:check` 尚未包含安装 smoke。** tarball/Git 安装验证目前是手工命令；
   任务组 3 会增加自动化安装 smoke。
4. **CI 尚未落地。** `check-dist` 已可被 CI 调用；GitHub Actions 属于任务组 5。
5. **`dist` 提交增加 diff 体积。** 这是有意的发布物策略；`docs/release.md` 已
   明确“源码改动必须同时提交重新生成的 dist”。
6. **未执行 npm publish。** 任务组 2 只验证 tarball 和 Git 安装；npm publish
   可在任务组 5 按需执行。

---

## 8. 与计划的差异

| 项目 | 计划 | 实际 |
|---|---|---|
| Artifact 策略 | 推荐提交 `dist` | 已采用提交 `dist` |
| `check-dist` | 临时目录 build + 比较 | 已实现，并额外检查 shebang/可执行位 |
| `release:check` 顺序 | typecheck + test + build + check-dist + pack | typecheck + **check-dist** + test + build + pack |
| 顺序调整原因 | — | 避免 `pretest`/build 覆盖待检查的 `dist` |
| 本地 Git 安装 | `npm install -g git+file://...` | npm 11.13.0 需加 `--install-links=true`，已文档化 |
| npm publish | 可选 | 未执行 |

---

## 9. 提交记录

```text
62a0b9a build: commit dist and add release artifact checks
df8fcfc docs: document local git install verification
111fb9d docs: note npm git install linking caveat
c3a0d18 docs: mark phase 2 task group 2 complete
```

本报告作为后续独立提交保存。以上提交尚未 push。

---

## 10. 后续建议（任务组 3）

1. 新增 `rteam doctor`，优先诊断：
   - Node 版本；
   - `pi` / `RTEAM_PI_BIN`；
   - `dist/cli.js` 与执行位；
   - 全局 auth/models；
   - 当前 `.rteam` 状态；
   - 锁目录可写性。
2. README 安装矩阵至少包含：
   - `npm install -g rteam`（发布后）；
   - `npm install -g --install-links=true git+https://...`（受 npm 11.13.0
     行为影响时）；
   - `npm install -g ./rteam-0.1.0.tgz`；
   - 开发安装：`npm install && npm run build && npm link`；
   - 明确 `pi install` 不安装 rteam CLI。
3. 增加安装 smoke：
   - tarball → 临时 prefix → `rteam --version`；
   - 干净 clone → Git 安装 → `rteam --version`；
   - `rteam doctor` 成功/失败路径。
4. 任务组 5 的 CI 必须先执行 `npm ci && npm run check-dist`，再执行 test/build，
   确保过期 `dist` 会让 CI 失败。

---

## 11. 快速复现

```bash
# 源码一致性与测试
npm run typecheck
npm run check-dist
npm test
npm run build
npm run release:check
npm run acceptance

# 漂移检测（应退出 1）
printf '\n// drift\n' >> dist/index.js
bash scripts/check-dist.sh; echo "exit=$?"
npm run build   # 恢复

# tarball 安装
TMP="$(mktemp -d)"
PREFIX="$(mktemp -d)"
npm pack --pack-destination "$TMP"
npm install -g --prefix "$PREFIX" "$TMP/rteam-0.1.0.tgz"
"$PREFIX/bin/rteam" --version

# 干净 clone Git 安装
TMP="$(mktemp -d)"
PREFIX="$(mktemp -d)"
git clone <repo> "$TMP/rteam"
npm install -g --prefix "$PREFIX" --install-links=true "git+file://$TMP/rteam"
"$PREFIX/bin/rteam" --version
```

---

## 12. 后续审阅修订（规划 AI）

本报告确认的 `dist/` 提交、`check-dist`、`release:check` 和 tarball 安装结论继续有效；第 6 节的 `--install-links=true` 只保留为历史验证记录，**不作为最终用户安装方式**。

后续实验确认：npm 11.13.0 的 Git 全局安装会对名为 `build` 的脚本（以及 `prepare`、`prepack`、`postinstall` 等）走临时 clone symlink 分支；把 `build` 重命名为 `compile` 后，`npm install -g git+...` 不加任何额外 flag 即可正常安装并运行。

任务组 3 将按 `plan/rteam-phase-2-install.md` 的 2.1 节执行：重命名 `build` → `compile`、更新所有引用、移除用户文档中的 `--install-links=true`，并增加无 flag Git 安装的回归检查。
