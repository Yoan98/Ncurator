# 桌面端发布手册

接到发布任务先读授权范围，再自动执行能可靠取得的输入。Windows x64（`windows-vX.Y.Z`）与 macOS arm64（`mac-vX.Y.Z`）独立递增版本；每个平台用同一 Tag、同一构建提交和依赖锁构建唯一候选包。构建、回归、复核与发布在同一候选包上串行执行。

构建约束、存储布局与更新通道见[部署设计](design.md)；测试如何选题、取证见[测试规范](../test.md)；国内 CDN 计费见[腾讯云 CDN 计费](tencent-cdn-billing.md)。

## 1. 正常路径

1. **确认目标。** 明确平台、版本、是否授权上线。核对干净且与 `origin/main` 同步的 `main`、同平台上次已发布 Tag、双语更新日志、迁移锁、环境与权限。低成本、能提前发现的问题先查。
2. **判定影响。** 以同平台实际差异检查产品、共享模块、数据、安装更新与构建。按受影响需求选跑并去重，另核实须显式点名的场景。范围难以收敛则全量；只有确实无其他影响时才按原规则附依据只跑固定门槛。
3. **发布准备。** `pnpm release:start` 完成类型检查、文档与测试结构检查、Unit、迁移锁、提交和 Tag 推送。Windows 接着构建候选包；macOS 在 Apple Silicon Mac 上用 `--prepare-only` 构建。
4. **构建与安装态回归。** 一个 Tag、一个构建提交、同一平台对应唯一候选包。先跑两项固定缓存门槛，再按影响执行 `--test-only` 安装态回归。
5. **上线与核验。** 仅在实际发布任务获授权、且全部门槛通过后执行 `--publish-only`；验证 COS、GitHub Releases 与公开下载，核验对应平台中英文更新日志。
6. **失败与恢复。** 按是否已推 Tag、是否已有候选、变化属于产品还是测试、是否已公开分别处理；保留失败记录，复用可信证据。

参数全集用脚本帮助查看，不在文档抄录：

```bash
node scripts/release/prepare.mjs --help
node scripts/release/macos.mjs --help
node scripts/release/windows.mjs --help
node scripts/test/workflow.mjs --help
```

### 1.1 确认目标

- **分支与源码。** 必须在干净且与 `origin/main` 完全一致的 `main` 上开始。`origin` 指向公开仓库；新版本必须高于该平台当前仍存在的最高 Tag。
- **双语更新日志。** 必须通过 `--notes-file <path>` 或 `--notes <text>` 二选一提供 UTF-8 日志；先中文、后英文，每个章节至少一条对应语言的条目，可用三级标题分类。按上一已发布同平台 Tag 到本次源码的真实差异整理用户可感知的新功能、优化和修复，剔除内部测试、重试和 prepare 提交。格式：

```markdown
## 中文

- 本版本面向用户的功能或修复说明。

## English

- A matching description of the user-facing feature or fix.
```

缺少说明、语言章节缺失或无有效条目时，脚本在网络操作和耗时检查前失败。

- **迁移锁。** `released-migrations.json` 中的 version、name、文件名与 SHA-256 必须与实际迁移一致。第一个平台执行 `release:start` 时锁定新增 migration；另一平台使用同一份已锁源码。已锁 migration 不能合并、重排或修改，只能新增更高版本。
- **环境与权限。** 发版机需有 live `.env`（`AI_LIVE_KEY_*`、COS 发布配置，默认 provider 为 `dashscope`）。Windows 需本地 Windows x64 工具链，执行 `pnpm release:doctor` 检查；macOS 需 Apple Silicon Mac 与更新签名 `pnpm release:signing:setup`（`CSC_LINK` / `CSC_KEY_PASSWORD`）。GitHub CLI 认证方式见 [1.5 GitHub Releases 镜像](#15-github-releases-镜像)。

**标准化入口**

```bash
pnpm release:start --platform windows --version X.Y.Z --notes-file <release-notes.md>
pnpm release:start --platform mac --version X.Y.Z --notes-file <release-notes.md>
```

`release:start` 依次执行：分支与版本校验 → 双语日志 → 迁移锁校验 → 并行 `typecheck:node`、`typecheck:web`、sidecar 准备 → `check:docs` → `check:tests` → `test:unit` → 锁定迁移 → 提交 `package.json` 与锁文件 → 创建 annotated Tag → 原子推送 `main` 与 Tag。每阶段打印耗时；全部通过后 Windows 自动进入 `--prepare-only`，macOS 只完成 Tag。

### 1.2 判定影响

以 `git diff <上一已发布同平台Tag>..<当前Tag>` 检查功能、数据迁移、安装更新、平台构建和共享模块变化；另一平台有新提交时也按实际差异判断。逐项列出受影响 PRD 需求，用 `node scripts/test/validate-test-architecture.mjs --links` 和 `--requirement` 映射到场景，合并去重。记录版本、评估依据、实际执行与沿用的用例、验证结果与剩余风险。

| 实际影响 | 正式包回归选择 |
| --- | --- |
| 范围明确 | `--test-only --requirement <需求编号>`（可重复）。显式授权场景按完整清单用 `--case` 选取，不混用过滤器 |
| 范围广或无法可靠收敛 | 不加过滤，执行全部发版回归用例 |
| 确认没有其他受影响用例 | `--gates-only --impact-reason '<评估依据>'` |

**两项固定门槛**：`prefix-cache-retain-live` 与 `subagent-prefix-cache-retain-live`，先于其余范围执行。两项都必须在当前候选包上通过，且 Tag、构建提交、平台与安装包 SHA-256 一致。失败立即停止，按[失败与恢复](#4-失败与恢复)处理。仅有前者是现有无独立 PRD 的工程例外（`requirement: null`），不扩大空归属。

显式授权场景（必须逐一点名，不能靠目录或全量推断）：`computer-use-*`、provider-matrix、`remote-pairing`、`account-change-during-runs`。近控配对另需 `NCURATOR_ACCOUNT_E2E_FIXTURE` 指定本地隔离账号服务；WPS 窗口联调按[测试规范](../test.md#调度与缓存)说明处理。

### 1.3 构建与安装态回归

**候选包**：`--prepare-only` 从平台 Tag 导出干净源码，执行冻结依赖安装、正式构建和审计，固化 bundle 与安装包，不上传制品。候选目录为 `~/.ncurator/release-candidates/<tag>/<platform>/`；构建后状态 `prepared`，回归通过 `ready`，失败 `rejected`，两个渠道都验证通过才 `published`。缓存边界见[发布设计](design.md#构建与产物边界)。

**安装态回归**：`--test-only` 先复验 bundle、fragment 与文件哈希，安装 EXE 或 DMG 后从系统入口启动真实应用。源码测试、单独 AI 测试、索引计算缓存都不能替代安装态通过证据。Windows 静默安装到 `%LOCALAPPDATA%\NCurator-E2E`；同一 `appId` 下 NSIS 可能覆盖本机正式包，结束后关闭测试进程，清理指向测试目录的快捷方式、卸载项和安装目录。macOS 用 `ditto` 复制到 `~/Applications/NCurator-E2E/<platform>/` 并改名为「CubeBun E2E.app」，结束后清理测试目录，保留正式的「CubeBun.app」。环境阻塞、跳过、未跑均无通过结论。

**同一轮发布的复测**：

| 后续差异 | 处理 |
| --- | --- |
| 仅文档 | 沿用已有证据，无需重建或重跑 |
| 环境故障 | 在原候选包补跑失败或缺少证据的范围 |
| 仅用例、定位器、测试辅助代码或夹具 | 保留原包和 Tag，用 `--test-only --test-commit <提交>` 指定修复后的测试代码，复测受影响范围 |
| 产品、依赖、构建或其他发布输入 | 重新构建，按实际差异评估回归范围。未上线先中止原 Tag，已上线必须升版本 |

默认用 Tag 内的测试代码。`--test-commit` 只接受以构建提交为祖先的提交，差异限于 `tests/case/`、`tests/harness/`、`tests/fixtures/`、`doc/` 与根目录 README。后续复测继续指定同一测试提交。修改用例会使该用例旧通过结果失效；共用辅助代码或夹具变更时须覆盖受影响用例。`package-e2e-result.json` 的 `releaseCommit` 始终指向安装包；仅测试提交不同时，在实际执行的 `tests[].cases[]` 记录 `testCommit`。复用项保留原始来源。换包后可引用同轮未受影响项的原始提交、安装包哈希与日志，不能计为新包的执行结果。

### 1.4 上线与核验

`publish` 读取同一批已构建候选包，不重新构建。真实发布默认锁定；用户批准本次上线后在当前终端设置：

```bash
export NCURATOR_ALLOW_LIVE_PUBLISH=publish-to-production
```

未设置时 `--publish-only`、上传与 finalize 必须在网络写入前失败。普通构建与候选包测试不需要该变量。

`--publish-only` 按以下顺序执行，每步通过结果即下一进入条件：

1. 复验已通过回归的候选 bundle，并核对公开仓库的 annotated Tag 指向同一构建提交。Tag 不存在、源码不一致、登录或权限不足时，在写入 COS 前失败；脚本不代建或推送 Tag。
2. 创建或复用同 Tag 的 GitHub 草稿，上传该平台 EXE 或 DMG 和 `SHA256SUMS`。双语说明取 Tag 注释，附件命名见[品牌与命名](../brand.md#下载与缓存命名)。禁止上传更新文件、bundle、日志或签名材料。
3. 校验已有附件的大小与 SHA-256；缺少服务端 digest 的旧附件下载复验。中断后只补齐缺失附件，可清除草稿内上传失败留下的 `starter` 附件；内容不同则失败，不覆盖已有安装包。
4. 发布到 COS。COS 已指向同一候选包时只复验；否则上传并 finalize。支持对已 `published` 的候选包补齐缺失渠道，拒绝覆盖内容不同的文件或降级公开通道。
5. 公开 GitHub 草稿，再通过匿名下载复验附件大小与 SHA-256；已公开且内容相同的 Release 只验证。两个渠道都成功后候选包才标为 `published`。

Windows 与 macOS 独立 Tag 与 Release，不设跨平台 Latest。GitHub 的 Source code 下载项是源码压缩包，用户安装应选择 EXE / DMG。

上线后按现行流程核验对应平台的中英文更新日志：先保存原正文与附件清单，核对与上一已发布同平台版本的真实差异，准备完整中英文正文及下载说明，再仅更新 Release 正文：

```bash
gh release edit <tag> --repo Yoan98/CubeBun --notes-file <release-body.md>
```

更新后读取正文复验，核对 Release ID、Tag、草稿状态及附件 ID、文件名、大小、digest 未变化。正文补写不重建安装包、不改 Tag、不切 COS 通道，不调用 `--publish-only`。任一渠道未完成须明确报告，不能宣称整次发布完成。

### 1.5 GitHub Releases 镜像

发版机安装 [GitHub CLI](https://cli.github.com/)，并配置具有公开仓库写权限的凭证。macOS 可用 `brew install gh`；Windows 在实际发版机安装。认证任选一种：

- 无交互发布：在发版机终端环境或被 Git 忽略的 `.env` 设置 `GH_TOKEN`；新建 fine-grained PAT 只选择 `Yoan98/CubeBun`，授予 `Contents: Read and write`。
- CLI 登录：`gh auth login --hostname github.com --web --git-protocol ssh --skip-ssh-key`，凭证由 CLI 保存到系统凭证存储。

`gh` 不读取项目 `.env`。仅在 `.env` 配置 Token 时，用以下只读命令验证：

```bash
node --env-file=.env -e "require('node:child_process').execFileSync('gh', ['api', '--method', 'GET', 'repos/Yoan98/CubeBun', '--jq', '.permissions.push'], { stdio: 'inherit' })"
```

本地 `.env` 中的 Token 不提交，macOS / Linux 权限设为 `600`。正式包 E2E 子进程移除 `GH_TOKEN` / `GITHUB_TOKEN`。本地发布只读本地 `.env`，不读远端仓库 Secrets。

首次公开应从清理后的公开源码创建 Tag 与候选包，不推送含凭证、内部资料的私有历史。自动发布要求公开 Tag 与候选 commit 完全一致，不处理历史安装包与公开快照的 commit 映射。

操作依据：[CLI 登录](https://cli.github.com/manual/gh_auth_login)、[创建 Release](https://cli.github.com/manual/gh_release_create)、[更新说明](https://cli.github.com/manual/gh_release_edit)、[上传附件](https://cli.github.com/manual/gh_release_upload)。

## 2. 中止未上线 Tag

Tag 已推送但尚未成为公开通道 `releases/latest` 中的 live 版本时，可删除并重打同版本：

```bash
export NCURATOR_ALLOW_ABORT_TAG=abort-unpublished-tag
pnpm release:abort --tag windows-vX.Y.Z
pnpm release:abort --tag mac-vX.Y.Z
```

`release:abort` 拒绝删除已 live 或本地状态为 `published` 的 Tag，同时删除该 Tag 的 GitHub 草稿、远端与本地 annotated Tag 及本地候选目录；GitHub Release 已公开时拒绝中止。`main` 上已经产生的 prepare 提交保留。已上线版本有问题时必须发布更高版本。

## 3. 常用入口

| 场景 | 入口 |
| --- | --- |
| 发布准备并推 Tag | `pnpm release:start --platform <mac\|windows> --version X.Y.Z --notes-file <path>` |
| 构建候选包（macOS） | `pnpm release:mac --tag mac-vX.Y.Z --prepare-only` |
| 构建候选包（Windows） | `pnpm release:win --tag windows-vX.Y.Z --prepare-only` |
| 安装态回归（macOS） | `pnpm release:mac --tag mac-vX.Y.Z --test-only [--requirement <id> \| --case <caseId> \| --gates-only --impact-reason '<依据>']` |
| 安装态回归（Windows） | `pnpm release:win --tag windows-vX.Y.Z --test-only [--requirement <id> \| --case <caseId> \| --gates-only --impact-reason '<依据>']` |
| 复测（仅测试改动） | `pnpm release:mac --tag <tag> --test-only --test-commit <ref> --case <caseId>`，Windows 用 `release:win` |
| 按当前规则复核已有结果 | `pnpm release:win --tag windows-vX.Y.Z --recheck-only` |
| 发布已验证候选包 | `pnpm release:mac --tag <tag> --publish-only`，Windows 用 `release:win` |
| 只读盘点 | `pnpm release:inventory --tag <tag>` |
| 恢复 COS finalize | `pnpm release:storage:finalize --tag <tag>` |
| 手动验证已构建候选包 | `pnpm test:e2e:package --bundle <release-bundle.json> [--domain <name> \| --case <caseId>]` |

`release:win --recheck-only` 按当前规则复核已有正式包结果，不运行测试、不改原结果、不上传。历史失败仍会阻止发布；仅当影响评估确认其他历史失败均不在范围内，才可加 `--gates-only --impact-reason '<依据>'` 限定复核范围。记录排除项、理由与原结果哈希，发布前重新校验。`--test-only --gates-only` 只选择执行范围，不能排除历史失败。正式发布回归必须通过 `release:win` 或 `release:mac` 的 `--test-only`，`test:e2e:package` 只用于手动验证。

`pnpm release:inventory --tag <tag>` 只读检查本地候选与标签、公开 GitHub 标签与权限、COS 当前版本，并输出 COS 按 finalize 同一选择器将清理的对象；不需要发布锁，不创建草稿、不上传、不删除。盘点不代表候选回归已通过或已获发布许可。

## 4. 失败与恢复

按当前事实决定恢复位置，保留失败记录，不覆盖已生效结果：

| 事实状态 | 处理 |
| --- | --- |
| 未推 Tag | 修复后在 `main` 重新 `release:start`；同一版本未被占用时可直接重跑 |
| 已推 Tag，构建中断 | 同一 Tag 重跑对应平台 `--prepare-only` |
| 已推 Tag，回归失败 | 环境故障在原包补跑；测试改动用 `--test-commit` 复测；产品改动走换包流程 |
| Tag 未上线，需要换包 | `release:abort` 后用同一版本重打，不另起版本号 |
| 上传 / COS finalize / 公开 / 下载验证中断 | 修复后对同一候选包重跑 `--publish-only`；复验已完成渠道，补齐未完成渠道，不重新构建、不覆盖已公开附件 |
| 任一渠道未完成 | 保留候选包、测试证据与 logs，明确报告未完成渠道，不宣称整次发布完成 |
| 同一 Tag 的对象已存在但哈希不同 | 禁止覆盖；未上线执行 abort 后同一版本重打 |
| 缓存门槛失败 | 立即停止本次回归。若仅由真实模型缓存命中不稳定引起，用同一候选包、相同模型配置补测失败门槛，最多两次；每次等上一进程退出，保留原始日志与结果，沿用已通过门槛。其他原因或两次补测仍失败时，向用户说明失败事实、原因与日志，由用户决定 |
| 已上线版本有问题 | 发布更高版本；回退下载通道不会让已安装客户端自动降级 |
| 已上线版本补写文案 | 仅用 `gh release edit` 更新正文并复验附件与 Tag 未变 |

`release:storage:finalize --tag <tag>` 会校验选定存储上的 fragment 与安装包，拒绝降级公开通道，写入该渠道的更新 metadata / manifest，并清理该平台旧对象。它不是正常发布入口；整次发布的恢复仍应使用平台 `--publish-only`，让 COS 与 GitHub 全部复验。

其他可自动判断的阻塞处理：

- **GitHub 下载验证过慢或断线**：尽早提醒用户切换代理节点。
- **Windows 实时模型用例需本机代理**：先复用固定缓存门槛证据；确需重跑且使用本机自定义代理时，只预检该门槛配置。两项门槛通过后再根据未验证的可选用例决定是否检查。用真实 `POST /chat/completions` 文本返回校验，20 秒超时；模型清单或 HTTP 200 空结果都不算通过。登录失败先查端口实际监听进程、配置与授权目录，不假定固定安装路径。不要在聊天或日志中贴密钥或原始响应。
- **Mac WPS 用例**：只有纳入影响范围且缺少有效证据时，先过两项门槛，再执行 `--test-only --case wps-sync-dispatch-on-write-and-revert`（自动复用门槛证据），然后跑其余长用例。终端能访问 WPS 文件、能打开 WPS 或查到进程都不代表候选获准。出现「CubeBun E2E 想访问其他 App 的数据」弹窗时停在该步骤，等用户授权或亲点，不扩大系统权限。这是运行既有真实用例，不是新增 OS 权限探针。
- **超授权或需人操作**：超出授权范围、系统必须由人操作或存在实质产品取舍时，停下来询问用户；其余可自行修复并推进。
- **未上线整轮作废**：abort 后用同一版本重打。

## 5. 如何判断发布有没有变快

先建基线再比较，不预设某批测试导致变慢：

1. 从可核验的同平台历史日志或安全的局部演练记录各阶段：预检、Unit、构建与签名、安装、固定门槛、按影响回归、上传、公开验证、人工等待、失败重跑。记录总墙钟时间及并行阶段的重叠，分清首次运行与续跑。没有数据就先补测量。
2. 优先消除重复构建、重复选跑、可提前发现的失败与可安全恢复的重跑；只并行互相隔离的操作。候选包各阶段串行，桌面焦点、真实服务配额、冷启动与缓存身份限制继续有效。
3. 凡从 Tag 前移到安装态的功能检查，评估失败发现变晚、覆盖范围与耗时变化；仍须阻断发布的风险不能因迁目录离开回归。不把所有 AI 自主需求每次全跑，也不为提速削弱真实验收。
4. 同平台、可比变更范围、同候选条件、同冷热状态展示前后耗时、执行清单差异、未测阶段与风险。流程改变与纯性能收益分开报告。禁止为测量而创建真实 Tag、上传、覆盖安装或对外发布。
