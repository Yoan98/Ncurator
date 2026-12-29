# 桌面端发布流程

Windows x64（`windows-vX.Y.Z`）与 macOS arm64（`mac-vX.Y.Z`）独立递增版本。每个平台用同一 Tag、commit 和依赖锁构建国内与国际候选包。正式包 E2E 通过后，腾讯云 COS 和 GitHub Releases 发布同一份安装包。

国际包以相同提交、应用哈希与国内正式包回归为前提，执行独立打包审计与 sidecar 启动验证。R2 失败不回撤已发布的国内包，保留候选并重跑同一平台的发布命令。国内包验证通过并不代表国际包已通过独立安装态回归。

构建约束、存储布局和更新通道见[部署设计](design.md)。

## 1. 发布流程

1. 在干净的 `main` 上对比上一已发布的同平台版本，整理双语更新日志并评估回归范围。
2. 执行 `release:start` 完成发布前检查、推送平台 Tag。Windows 自动构建候选包，macOS 在 Apple Silicon Mac 上执行 `--prepare-only`。
3. 按实际差异复核范围，执行 `--test-only` 验证安装态候选包，记录结果和剩余风险。
4. 本次上线已获授权且回归通过后执行 `--publish-only`。COS 和 GitHub 均验证通过后，更新并核验官网对应平台的中英文更新日志。

同一候选包的构建、回归、复核和发布串行执行。失败时保留证据，按[中断与恢复](#4-中断与恢复)处理。

### 1.1 发布准备与 Tag

必须在干净且与 `origin/main` 完全一致的 `main` 上开始。`origin` 指向 `Yoan98/Ncurator`，后续 Tag 与构建均基于公开源码。新版本必须高于该平台当前仍存在的最高 Tag。发版机须具备 live `.env`，包括 `AI_LIVE_KEY_*`、COS 的发布配置；默认 provider 为 `dashscope`。

`release:start` 会依次完成：

1. 校验双语更新日志，缺少有效内容时在网络操作和耗时检查前失败。
2. 校验 `released-migrations.json` 中已锁定 migration 的版本、名称、文件名和 SHA-256。
3. 并行执行 `typecheck:node`、`typecheck:web`，并准备网页抓取 sidecar。
4. 执行文档、测试结构检查及全部 Unit，再执行非 Live Integration，自动在 `.codex-tmp/release-<tag>/` 创建清单并打印路径。中断后在原命令追加 `--integration-evidence <清单路径>`，专项只补跑失败、变更、新增和缺少可信证据的文件。校验规则见[测试体系](../test.md#执行与复验)。
5. 全部通过后，把当前连续 migration 纳入发布锁，与 `package.json` 版本一并提交，创建含双语日志的 annotated Tag，并原子推送 `main` 和 Tag。

第一个平台执行 `release:start` 时锁定本次新增 migration；另一平台使用同一份已锁源码。已锁 migration 不能合并、重排或修改，只能新增更高版本。

```bash
pnpm release:start --platform windows --version X.Y.Z --notes-file <release-notes.md>
pnpm release:start --platform mac --version X.Y.Z --notes-file <release-notes.md>
# 复用未受影响的 Integration 原始证据，并补齐未通过或变更项
pnpm release:start --platform mac --version X.Y.Z --notes-file <release-notes.md> --integration-evidence <manifest.json>
```

必须通过 `--notes-file <path>` 或 `--notes <text>` 提供双语更新日志，两者只能选一项。文件使用 UTF-8，临时草稿可放在 `.codex-tmp/`；完整内容写入 annotated Tag，后续发布从 Tag 读取，无需保留临时文件。缺少说明、语言章节缺失或无有效变更条目时，在网络操作和耗时检查前失败，不再以版本名兜底。

日志固定先中文、后英文，每个章节至少一条对应语言的变更列表；可用三级标题分类。发版执行者根据上一已发布同平台 Tag 到本次源码的 commit 和实际 diff 整理用户可感知的新功能、优化和修复，核对中英文逐项对应，剔除内部测试、重试和 prepare 提交。Windows 与 macOS 版本独立，不使用跨平台 GitHub Latest 作为比较基线；GitHub 自动生成的 PR 清单不能替代双语产品说明。格式如下：

```markdown
## 中文

- 本版本面向用户的功能或修复说明。

## English

- A matching description of the user-facing feature or fix.
```

Windows 候选包须在本地 Windows x64 构建；macOS 只创建 Tag，候选包须在 Apple Silicon Mac 上构建。macOS 构建前需先在本机配置更新签名：`pnpm release:signing:setup`（依赖 `CSC_LINK` / `CSC_KEY_PASSWORD`）。平台环境与构建审计见 [`design.md`](./design.md)。

### 1.2 未上线 Tag 中止

Tag 已推送但尚未成为公开通道 `releases/latest` 中的 live 版本时，可以删除并重打同版本：

```bash
export NCURATOR_ALLOW_ABORT_TAG=abort-unpublished-tag
pnpm release:abort --tag windows-vX.Y.Z
# 或 mac-vX.Y.Z
```

`release:abort` 拒绝删除已 live 或本地状态为 `published` 的 Tag，同时删除该 Tag 的 GitHub 草稿、远端和本地 annotated Tag 及本地候选目录；若 GitHub Release 已公开则拒绝中止。`main` 上已经产生的 prepare 提交会保留。已上线版本有问题时必须发布更高版本，不能 abort live Tag。

## 2. 候选包与正式包回归

### 2.1 候选包

`--prepare-only` 从平台 Tag 导出干净源码，执行冻结依赖安装、正式构建和审计，固化 bundle 与安装包。构建缓存的边界见[发布设计](design.md#构建与产物边界)。此时不上传制品。按发行版分目录固化候选包。

国内候选目录为 `~/.ncurator/release-candidates/<tag>/<platform>/domestic/`。构建后状态为 `prepared`，回归通过为 `ready`，失败为 `rejected`。两个渠道验证通过后才标为 `published`。

### 2.2 影响评估

用 `git diff <上一已发布同平台Tag>..<当前Tag>` 检查功能、数据迁移、安装更新、平台构建和跨模块影响。另一平台有新提交时也按实际差异判断。逐项列出受影响的 PRD 需求，用[需求关联](../test.md#产品验收与发布)确定完整产品回归范围。另查专项风险、平台限制与须明确授权的用例。记录版本、评估依据、实际执行与沿用的用例、验证结果和剩余风险。

| 实际影响 | 正式包回归选择 |
| --- | --- |
| 范围明确 | 在 `--test-only` 下重复传入 `--requirement <需求编号>`。显式授权场景按完整清单用 `--case` 选取，不混用过滤器，按需验证中英文界面 |
| 范围广或无法可靠收敛 | 不加过滤参数，执行全部发版回归用例 |
| 确认没有其他受影响用例 | `--gates-only --impact-reason '<评估依据>'` |

固定门槛只有 `prefix-cache-retain-live` 和 `subagent-prefix-cache-retain-live`。先核验这两项真实模型缓存用例，再跑其余范围。两项均须在当前候选包上通过，Tag、构建提交、平台和安装包 SHA-256 必须一致。失败立即停止，按[中断与恢复](#4-中断与恢复)处理。

`--test-only` 复验 bundle、fragment 和文件哈希，安装 EXE 或 DMG 后通过真实入口运行。源码测试、单独 AI 测试、索引[计算缓存](../test.md#调度与缓存)均不能替代安装态通过证据。

- Windows 静默安装到 `%LOCALAPPDATA%\NCurator-E2E`。同一 `appId` 下 NSIS 可能覆盖本机正式包。结束后关闭测试进程，清理指向测试目录的快捷方式、卸载项和安装目录。
- macOS 使用 `ditto` 复制到 `~/Applications/NCurator-E2E/<platform>/` 并改名为「方丸子 E2E.app」。结束后清理测试目录，保留正式的「方丸子.app」。

### 2.3 同一轮发布的复测

| 后续差异 | 处理 |
| --- | --- |
| 仅文档 | 沿用已有证据，无需重建或重跑 |
| 环境故障 | 在原候选包补跑失败或缺少证据的范围 |
| 仅用例、定位器、测试辅助代码或夹具 | 保留原包和 Tag，用 `--test-only --test-commit <提交>` 指定修复后的测试代码，复测受影响范围 |
| 产品、依赖、构建或其他发布输入 | 重新构建，按实际差异评估回归范围。未上线先中止原 Tag，已上线必须升版本 |

默认用 Tag 内的测试代码。`--test-commit` 只接受以构建提交为祖先的提交，差异限于 `tests/case/`、`tests/harness/`、`tests/fixtures/`、`doc/` 和根目录 README。后续复测继续指定同一测试提交。修改用例文件会使其旧通过结果失效，共用辅助代码或夹具变更时须覆盖受影响的用例。

`package-e2e-result.json` 中的 `releaseCommit` 始终指向安装包。仅当测试提交不同时，在实际执行的 `tests[].cases[]` 上记录 `testCommit`。复用项保留原始来源。每次运行的汇总和日志回存 `tests/logs/`，复测合并当前结果。换包后可在影响评估中引用同轮未受影响项的原始提交、安装包哈希和日志，不能将其计为新包的执行结果。

## 3. 发布与公开验证

publish 读取同一批已构建候选包，不重新构建。先校验国内产物、COS 配置及公开版本；随后准备国内包 GitHub 草稿，并验证 COS 的实际下载、更新 metadata、manifest、大小、sha512 和 URL，最后公开 GitHub Release 并验证下载字节与同一候选一致。两个渠道均通过后标记国内包已发布，再开始国际发布。对象键、CDN Cache-Control 和公开 URL 见 [`design.md`](./design.md)。

真实发布默认锁定。用户已批准本次上线后，在当前终端设置：

```bash
export NCURATOR_ALLOW_LIVE_PUBLISH=publish-to-production
```

未设置时，`--publish-only`、上传和 finalize 必须在网络写入前失败。普通构建和候选包测试不需要该变量。

国内包发布成功后再单独验证 R2 配置，发布并校验国际包。`RELEASE_STORAGE_TARGET` 仅用于底层上传 / finalize 的定向恢复。COS 配置缺失或其公开渠道已有更高版本时，在写入 GitHub 或 COS 前失败。

### 3.1 GitHub Releases 镜像

发版机安装 [GitHub CLI](https://cli.github.com/)，并配置具有 `Yoan98/Ncurator` 写权限的凭证。macOS 可用 `brew install gh`；Windows 在实际发版机安装 CLI。认证任选一种：

- 无交互发布：在发版机终端环境或被 Git 忽略的本地 `.env` 中设置 `GH_TOKEN`，平台发布脚本自动读取。新建 fine-grained PAT 时只选择 `Yoan98/Ncurator`，授予 `Contents: Read and write`；也可复用已有且具备发布权限的凭证。使用环境 Token 时无需运行 `gh auth login`；凭证有效期间不需要浏览器重复授权。
- CLI 登录：执行下列命令完成一次浏览器授权，凭证由 CLI 保存到系统凭证存储，后续直接复用。

```bash
gh auth login --hostname github.com --web --git-protocol ssh --skip-ssh-key
gh auth status --hostname github.com
```

`gh` 自身不读取项目 `.env`。仅在 `.env` 配置 Token 时，可用以下只读命令验证认证：

```bash
node --env-file=.env -e "require('node:child_process').execFileSync('gh', ['api', '--method', 'GET', 'repos/Yoan98/Ncurator', '--jq', '.permissions.push'], { stdio: 'inherit' })"
```

本地 `.env` 中的 Token 不提交到仓库；macOS / Linux 文件权限设为 `600`。正式包 E2E 子进程移除 `GH_TOKEN` / `GITHUB_TOKEN`。本地发布只读取本地 `.env`，不读取远端仓库 Secrets。每个平台继续使用原有发布命令，COS、GitHub 不另设正常发布开关或上传步骤。

`--publish-only` 按以下规则执行：

1. 复验已通过回归的国内候选 bundle，并核对公开仓库的 annotated Tag 指向同一构建 commit。Tag 不存在、源码不一致、登录或权限不足时，在写入 COS 前失败；脚本不会代建或推送 Tag。
2. 创建 GitHub 草稿，或继续使用同 Tag 的已有草稿。只上传对应平台的 EXE / DMG 和 `SHA256SUMS`；双语版本说明取 Tag 注释，标题含“国内包”，每个语言章节注明只提供国内包，并附下载说明、源码和官网更新日志入口。恢复草稿时同步正文并读取复验，再补附件；公开前后均核对正文未变化。只复用标题、双语说明、附件与校验值符合本流程的公开版本；旧国际包 Release 不由正常流程自动覆盖或删除。GitHub 国内附件用 `CubeBun-…-CN.exe` / `CubeBun-…-CN.dmg` 的 ASCII 名称（见[品牌命名](../brand.md#下载与缓存命名)），与 COS 发布的对应安装包字节完全一致；不上传更新文件、bundle、日志或签名材料。
3. 校验已有附件的大小和 SHA-256；缺少服务端 digest 的旧附件下载复验。中断后只补齐缺失附件，可清除草稿内上传失败留下的 `starter` 附件；内容不同则失败，不覆盖已有安装包。
4. 将国内包发布到 COS。COS 已指向同一候选包时只复验；否则继续上传 / finalize。支持对已标记 `published` 的国内候选包补齐缺失渠道，拒绝覆盖内容不同的文件或降级公开通道。
5. 将草稿公开，再通过匿名下载复验附件大小与 SHA-256；已公开且内容相同的 Release 只验证。两个渠道全部成功后候选包才标记 `published`。

Windows 与 macOS 保持独立 Tag 和 Release，不设置跨平台共用的 Latest 标记。GitHub 的 Source code 下载项是源码压缩包，用户安装应选择 EXE / DMG。

已公开版本补写或修正文案时，先保存原正文和附件清单，核对该版本与上一已发布同平台版本的真实差异，准备完整中英文正文及下载说明，再仅更新 Release 正文：

```bash
gh release edit <tag> --repo Yoan98/Ncurator --notes-file <release-body.md>
```

认证规则同上；仅在 `.env` 保存 Token 时通过已加载该文件的进程调用 CLI。更新后读取正文复验，核对 Release ID、Tag、草稿状态和附件 ID、文件名、大小、digest 均未变化。正文补写不重建安装包、不改 Tag、不切换 COS 或 R2 通道，不调用平台 `--publish-only`。

首次公开应从清理后的公开源码创建 Tag 和候选包，不推送含凭证、内部资料的私有历史。自动发布要求公开 Tag 与候选 commit 完全一致，不处理历史安装包与公开快照的 commit 映射；补发旧版本需另行核对源码对应关系。

操作依据：[CLI 登录](https://cli.github.com/manual/gh_auth_login)、[创建 Release](https://cli.github.com/manual/gh_release_create)、[更新说明](https://cli.github.com/manual/gh_release_edit)、[上传附件](https://cli.github.com/manual/gh_release_upload)。

## 4. 中断与恢复

- 已推送 Tag 但构建中断时，用同一 Tag 重跑 `--prepare-only`。候选包已生成时，按[复测规则](#23-同一轮发布的复测)恢复。
- GitHub 下载验证过慢或频繁断线时，尽早提醒用户尝试切换代理节点。
- 上传、COS finalize、GitHub 公开或下载验证中断：修复原因后，对同一候选包重跑原平台的 `--publish-only`；复验已完成的渠道，补齐未完成渠道，不重新构建、不覆盖已公开附件。任一渠道失败时保留候选包、测试证据和 logs，不能宣称整次发布完成；`release:storage:finalize` 仅恢复选定存储，不完成其他渠道。
- 未上线整轮作废：abort 后用同一版本重打，不要另起版本号。
- 已发布版本有问题：发布更高版本；回退下载通道不会让已安装客户端自动降级。
- 同一 Tag 的对象已存在但哈希不同：禁止覆盖；未上线时执行 abort 后用同一版本重打。
- 缓存门槛失败时，本次回归立即停止。如果失败仅由真实模型的缓存命中不稳定引起，可用同一候选包、相同模型配置补测失败门槛，最多补测两次。每次等上一进程退出，保留原始日志和结果，沿用已通过的门槛。遇到其他失败原因，或两次补测均失败时，向用户说明失败事实、原因和日志，由用户决定是否修正或复测。两项门槛均通过后才能继续回归和发布，补测使用原断言。其他问题只有涉及产品决策时才询问用户，其余可自行修复并推进。

## 5. 命令参考

### 开跑与发布前检查

- **Windows 实时模型用例**：先复用固定缓存门槛证据；确需重跑门槛且使用本机自定义代理时，只预检该门槛的配置。两项门槛通过后，再根据未验证的可选用例决定是否检查本机代理；同轮同配置成功只探测一次。校验真实 `POST /chat/completions` 文本返回，20 秒超时；模型清单或 HTTP 200 空结果都不算通过。登录失败先查端口实际监听进程、配置和授权目录，不假定固定安装路径。不要在聊天或日志中贴密钥或原始响应。
- **Mac WPS 用例**：只有纳入影响范围且缺少有效证据时，先通过两个固定缓存门槛，再以正式候选执行 `--test-only --case wps-sync-dispatch-on-write-and-revert`（自动复用门槛证据），然后跑其余长用例；保留通过证据。终端访问 WPS 文件、能打开 WPS 或查到进程都不能代表候选获准。出现「方丸子 E2E 想访问其他 App 的数据」弹窗时停在该步骤，等用户授权或亲点，不扩大系统权限。这是先跑既有真实用例，不是新增或模拟 OS 权限探针。
- **发布前只读盘点**：`pnpm release:inventory --tag <tag>` 检查本地国内候选与标签、公开 GitHub 标签与权限、COS 当前版本，并输出 COS 按 finalize 同一选择器将被清理的对象。只做读取，不需要打开生产发布锁，不创建草稿、不上传、不删除；盘点不代表候选回归已通过或已经获得发布许可，正式前复核变化。Windows 的旧包清理规则保持不变。
- `pnpm release:doctor` 在 Windows 检查本地工具链和存储访问。

### 候选包

```bash
pnpm release:win --tag windows-vX.Y.Z --prepare-only
pnpm release:win --tag windows-vX.Y.Z --test-only [回归过滤参数]
pnpm release:win --tag windows-vX.Y.Z --recheck-only
pnpm release:win --tag windows-vX.Y.Z --publish-only

pnpm release:mac --tag mac-vX.Y.Z --prepare-only
pnpm release:mac --tag mac-vX.Y.Z --test-only [回归过滤参数]
pnpm release:mac --tag mac-vX.Y.Z --publish-only
```

例如，修正测试断言后只复测对应场景，并自动核验两项缓存门槛。

```bash
pnpm release:win --tag windows-vX.Y.Z --test-only --test-commit HEAD --case <caseId>
```

Windows 的 `--recheck-only` 按当前规则复核已有正式包结果，不运行测试、修改原结果或上传。历史失败仍会阻止发布。仅当影响评估确认其他历史失败均不在范围内，才可加 `--gates-only --impact-reason '<评估依据>'` 限定复核范围。记录排除项、理由和原结果哈希，发布前重新校验。`--test-only --gates-only` 只选择执行范围，不能排除历史失败。

独立验证已构建候选包：

```bash
pnpm test:e2e:package --bundle <release-bundle.json>
pnpm test:e2e:package --bundle <release-bundle.json> --domain workbench
pnpm test:e2e:package --bundle <release-bundle.json> --case <caseId>
```

上述命令用于手动验证已构建候选包；正式发布回归必须通过 `release:win` 或 `release:mac` 的 `--test-only` 执行。

### 发布中断恢复

上传已经完成但 finalize 中断时，确认当前 Tag 尚未被其他发布流程处理，再执行：

```bash
# 默认恢复 COS；恢复 R2 时先设置 RELEASE_STORAGE_TARGET=r2
pnpm release:storage:finalize --tag <windows-vX.Y.Z|mac-vX.Y.Z>
```

该命令会校验选定存储上的 fragment 和安装包，拒绝降级公开通道，写入该渠道的更新 metadata / manifest，并清理该平台旧对象。它不是正常发布入口；整次发布的恢复仍应使用平台 `--publish-only`，让 COS 与 GitHub 全部复验。
