# 桌面端发布流程

Windows x64（`windows-vX.Y.Z`）与 macOS arm64（`mac-vX.Y.Z`）独立递增版本。每个平台用同一 Tag、commit 和依赖锁构建国内候选包。正式包 E2E 通过后，腾讯云 COS 和 GitHub Releases 发布同一份安装包。

国际包暂停构建、维护与发布。保留 Cloudflare R2 上已有安装包及更新元数据，恢复须由项目负责人明确决定，常规发布选项不能临时开启。

构建约束、存储布局和更新通道见[部署设计](design.md)。

## 1. 发布流程

发布按以下顺序进行：

1. 在干净的 `main` 上检查版本、环境和发布前置条件，对比上一已发布同平台版本并准备中英文更新日志。
2. 创建并推送平台 annotated Tag。
3. 从 Tag 导出干净代码，构建并审计国内候选包。
4. 对比当前 Tag 与上一已发布同平台版本，评估改动影响并确定正式包回归范围。
5. 安装国内候选包完成选定的正式包 E2E，需要时在该包验证中英文界面。通过国内包的制品审计核对发行标识和区域绑定。
6. 记录构建信息、回归结果和剩余风险。
7. 校验 GitHub 权限、Tag 和国内候选包，创建或恢复草稿，上传国内安装包及校验文件。
8. 国内包发布 COS，验证公开下载和自动更新通道。
9. 公开 GitHub Release，匿名下载安装包并校验大小与 SHA-256。
10. 两个渠道全部验证成功后，标记发布完成并清理本地临时工作区和过期候选包。
11. 发布成功后，发版 AI 更新并核验官网对应平台的中英文更新日志，同时检查使用手册。功能或操作有变化时，同步更新并核验中英文手册。

候选包测试或公开验证失败时，不得放宽构建、审计、哈希和公开通道校验。

### 1.1 发布准备与 Tag

必须在干净且与 `origin/main` 完全一致的 `main` 上开始。`origin` 指向 `Yoan98/Ncurator`，后续 Tag 与构建均基于公开源码。新版本必须高于该平台当前仍存在的最高 Tag。发版机须具备 live `.env`，包括 `AI_LIVE_KEY_*`、COS 的发布配置；默认 provider 为 `dashscope`。

`release:start` 会依次完成：

1. 校验双语更新日志，缺少有效内容时在网络操作和耗时检查前失败。
2. 校验 `released-migrations.json` 中已锁定 migration 的版本、名称、文件名和 SHA-256。
3. 并行执行 `typecheck:node`、`typecheck:web`，并准备网页抓取 sidecar。
4. 验证全部非 live backend（AI、Knowledge、Unit，包含 update backend）。普通用例使用 6 个 worker；DOCX 性能用例先独占 1 个 worker 执行，PPT 浏览器用例也固定 1 个 worker 串行。可通过 `--backend-evidence <manifest.json>` 续跑，只执行失败、变更、新增或缺少可信证据的文件；完整覆盖规则见 [`test.md`](../test.md)。
5. 全部通过后，把当前连续 migration 纳入发布锁，与 `package.json` 版本一并提交，创建含双语日志的 annotated Tag，并原子推送 `main` 和 Tag。

第一个平台执行 `release:start` 时锁定本次新增 migration；另一平台使用同一份已锁源码。已锁 migration 不能合并、重排或修改，只能新增更高版本。

```bash
pnpm release:start --platform windows --version X.Y.Z --notes-file <release-notes.md>
pnpm release:start --platform mac --version X.Y.Z --notes-file <release-notes.md>
# 复用未受影响的 backend 原始证据，并补齐未通过或变更项
pnpm release:start --platform mac --version X.Y.Z --notes-file <release-notes.md> --backend-evidence <manifest.json>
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

prepare 从 Tag 创建独立工作区，执行 `pnpm install --frozen-lockfile`、正式构建、安装包审计和 bundle 固化。不复用当前源码、旧 `node_modules` 或旧 `dist`，也不上传对象存储。暂停前的 Tag 若已有完成回归的国内候选包，可沿用该候选进行国内发布；不通过旧 Tag 重跑 prepare，以免其旧打包脚本再次构建国际包。

候选包目录为 `~/.ncurator/release-candidates/<tag>/<platform>/<distribution>/`（`domestic` / `international`），状态按以下顺序流转：

```text
prepared → ready → published
             └→ rejected
```

国内正式包 E2E 通过后国内候选包变为 `ready`，失败为 `rejected`。国际包发布资格由同平台、同 Tag、同 commit、同共用资源哈希的国内通过结果决定，记录为未独立执行 E2E 并保存国内 bundle 的 SHA-256 引用，不能伪记为国际回归通过。当前只构建和发布国内包；COS 与 GitHub 均验证后才标记发布完成。国际包证据规则保留，当前不执行。候选包、bundle 和对象存储布局见 [`design.md`](./design.md)。

### 2.2 影响评估

先对比当前 Tag 与上一已发布同平台 Tag：

```bash
git diff <previous-platform-tag>..<current-platform-tag>
```

评估版本实际改动涉及的产品能力、数据升级、平台构建、安装更新和跨模块风险，然后从正式包 E2E 回归用例中确定回归测试范围：

- 影响边界可以可靠收敛时，只执行受影响能力对应的用例。
- 影响范围较广，或无法可靠判断是否遗漏时，执行全部发版回归用例。
- 评估结论必须记录版本、影响范围、实际执行和沿用的用例、结果及剩余风险；沿用结果保留原始 commit、安装包 SHA-256 和日志来源。
- 同一次发布中，已通过且后续修复未波及的用例沿用原结果，包括缓存用例。复测只选择受影响或缺少有效通过证据的用例。复测前仍须评估影响范围，并满足下方固定门槛的证据要求。

国内正式包的固定用例只有两个真实模型缓存门槛：`prefix-cache-retain-live` 和 `subagent-prefix-cache-retain-live`。均必须在安装态候选包上实际通过并绑定同一 Tag、commit、平台及安装包 SHA-256；定向回归过滤也不能跳过。其余账号、资金、换号、馆长目录、调用准入和图文联调用例按影响范围选择，不是桌面发版固定必过项；可用 `--test-only --case <caseId>` 选择。WPS 同样按影响范围选择。夹具准备见[账号回归](../test-plan/account-test.md#执行)。

正式包 E2E 只消费国内发行包已构建的 `release-bundle-*.json`：执行前复验 Tag、commit、fragment 和哈希，安装 EXE/DMG 后测试安装态程序，不重新构建。未指定过滤参数时，发版命令执行全部发版回归用例；指定 `--domain`、`--suite`、`--group` 或 `--case` 时执行定向范围。过滤参数只允许用于 `--test-only`。

两项固定缓存门槛先于其它用例。有同一候选、未受影响的通过证据时直接复用；缺证据才执行。任何一项失败即停止，不启动后续回归、不发布，处理见「中断与恢复」。

索引计算 seed 与前缀缓存门槛是不同机制。正式包测试使用安装包内的真实解析/嵌入身份检查持久 seed，并复制纯结果到每个用例的隔离目录；发布临时工作区清理不能删除 seed。无身份的旧包禁用计算缓存。准备 seed 不计入正式包功能通过证据，完整性与隔离规则见 [测试体系](../test.md#调度与缓存)。

同一候选包的复测合并实际用例结果。发布前复验本次执行结果中的 Tag、commit、平台、安装包 SHA-256 及实际正式包通过证据；跨候选包沿用的结果保留在影响评估中，不改记为本次安装包执行。结果保存在候选目录，原始日志在清理临时测试源码前回存到仓库 `tests/logs/**`。

正式包 E2E 不改变候选包品牌，测试安装只落到本机隔离目录：

- Windows 静默安装到 `%LOCALAPPDATA%\NCurator-E2E`。同一 `appId` 下 NSIS 可能覆盖本机已安装的正式包；测试结束后关闭 E2E 进程，删除指向测试目录的快捷方式、卸载项和安装目录。
- macOS 使用 `ditto` 复制到 `~/Applications/NCurator-E2E/<platform>/`，并将副本改名为「馆长 E2E.app」。不触碰正式的「馆长.app」；测试结束后删除 `~/Applications/NCurator-E2E`。

正式包 E2E 和真实 AI / 服务用例按选定范围执行。源码 E2E、backend、Unit 和独立 AI 测试不能替代正式包 E2E。

### 2.3 问题处理

临时环境问题可以在同一候选包上复测。修改了产品、打包或测试代码时：

- 未上线：执行 `release:abort`，在修复后的 `main` 上用同一版本重新 `release:start` 和 prepare。
- 已上线：必须创建更高版本的新 Tag 和候选包。

## 3. 发布与公开验证

publish 只读取已通过回归的国内候选包，不重新构建。先校验国内产物、COS 配置及公开版本；随后准备国内包 GitHub 草稿，并验证 COS 的实际下载、更新 metadata、manifest、大小、sha512 和 URL，最后公开 GitHub Release 并验证下载字节与同一候选一致。两个渠道均通过才算完成。对象键、CDN Cache-Control 和公开 URL 见 [`design.md`](./design.md)。

真实发布默认锁定。用户已批准本次上线后，在当前终端设置：

```bash
export NCURATOR_ALLOW_LIVE_PUBLISH=publish-to-production
```

未设置时，`--publish-only`、上传和 finalize 必须在网络写入前失败。普通构建和候选包测试不需要该变量。

正常平台发布只使用 COS 和 GitHub，不读取 R2 凭证，不访问或修改 R2。`RELEASE_STORAGE_TARGET` 仅用于底层上传 / finalize 的定向恢复。COS 配置缺失或其公开渠道已有更高版本时，在写入 GitHub 或 COS 前失败。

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
2. 创建 GitHub 草稿，或继续使用同 Tag 的已有草稿。只上传对应平台的 EXE / DMG 和 `SHA256SUMS`；双语版本说明取 Tag 注释，标题含“国内包”，每个语言章节注明只提供国内包，并附下载说明、源码和官网更新日志入口。恢复草稿时同步正文并读取复验，再补附件；公开前后均核对正文未变化。只复用标题、双语说明、附件与校验值符合本流程的公开版本；旧国际包 Release 不由正常流程自动覆盖或删除。GitHub 国内附件用 `NCurator-…-CN.exe` / `NCurator-…-CN.dmg` 的 ASCII 名称（见[品牌命名](../brand.md#下载与缓存命名)），与 COS 发布的对应安装包字节完全一致；不上传更新文件、bundle、日志或签名材料。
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

- Tag 已创建但 prepare 中断：同 Tag 重跑 `--prepare-only`；如果源码已改变且版本尚未上线，先 abort 再用同版本重打。
- 候选包已生成但测试中断：对同一候选包重跑 `--test-only`。
- GitHub 下载验证过慢或频繁断线时，尽早提醒用户尝试切换代理节点。
- 上传、COS finalize、GitHub 公开或下载验证中断：修复原因后，对同一候选包重跑原平台的 `--publish-only`；复验已完成的渠道，补齐未完成渠道，不重新构建、不覆盖已公开附件。任一渠道失败时保留候选包、测试证据和 logs，不能宣称整次发布完成；`release:storage:finalize` 仅恢复选定存储，不完成其他渠道。
- 未上线整轮作废：abort 后用同一版本重打，不要另起版本号。
- 已发布版本有问题：发布更高版本；回退下载通道不会让已安装客户端自动降级。
- 同一 Tag 的对象已存在但哈希不同：禁止覆盖；未上线时执行 abort 后用同一版本重打。
- 缓存门槛失败时，本次回归立即停止。如果失败仅由真实模型的缓存命中不稳定引起，可用同一候选包、相同模型配置补测失败门槛，最多补测两次。每次等上一进程退出，保留原始日志和结果，沿用已通过的门槛。遇到其他失败原因，或两次补测均失败时，向用户说明失败事实、原因和日志，由用户决定是否修正或复测。两项门槛均通过后才能继续回归和发布，补测使用原断言。其他问题只有涉及产品决策时才询问用户，其余可自行修复并推进。

## 5. 命令参考

### 开跑与发布前检查

- **Windows 实时模型用例**：先复用固定缓存门槛证据；确需重跑门槛且使用本机自定义代理时，只预检该门槛的配置。两项门槛通过后，再根据未验证的可选用例决定是否检查本机代理；同轮同配置成功只探测一次。校验真实 `POST /chat/completions` 文本返回，20 秒超时；模型清单或 HTTP 200 空结果都不算通过。登录失败先查端口实际监听进程、配置和授权目录，不假定固定安装路径。不要在聊天或日志中贴密钥或原始响应。
- **Mac WPS 用例**：只有纳入影响范围且缺少有效证据时，先通过两个固定缓存门槛，再以正式候选执行 `--test-only --case wps-sync-dispatch-on-write-and-revert`（自动复用门槛证据），然后跑其余长用例；保留通过证据。终端访问 WPS 文件、能打开 WPS 或查到进程都不能代表候选获准。出现「馆长 E2E 想访问其他 App 的数据」弹窗时停在该步骤，等用户授权或亲点，不扩大系统权限。这是先跑既有真实用例，不是新增或模拟 OS 权限探针。
- **发布前只读盘点**：`pnpm release:inventory --tag <tag>` 检查本地国内候选与标签、公开 GitHub 标签与权限、COS 当前版本，并输出 COS 按 finalize 同一选择器将被清理的对象。只做读取，不需要打开生产发布锁，不创建草稿、不上传、不删除；盘点不代表候选回归已通过或已经获得发布许可，正式前复核变化。Windows 的旧包清理规则保持不变。
- **正式必过条件**：国内候选标签、提交、安装包和资源匹配；国内正式包证据必须对应同一标签、提交、平台、安装包 SHA-256，所纳入回归项目均通过且必须包含两项真实模型缓存门槛；WPS 与账号、模型用例按影响范围选择。图文真实联调独立，不属于桌面发包必过项。上线后分别验 COS、GitHub 两渠道的版本和实际下载。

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

只有影响评估明确没有其他受影响用例时，使用 `--test-only --gates-only --impact-reason '<评估依据>'`。无过滤参数仍为全量回归，适用于影响广或无法界定的变更。Windows 可明确用 `--recheck-only --gates-only --impact-reason '<评估依据>'` 把历史结果复核范围限定为两个缓存门槛；保留原始 JSON，记录排除项、原因和原结果哈希。若还有其它受影响用例，不能使用仅门槛复核；所选用例缺证据或失败仍阻止发布。发布时重验原始证据哈希。`--test-only --gates-only` 不移除历史失败记录，因此即使两项缓存刚补测通过，汇总仍可能保守拒绝；只有影响评估确认其它历史失败均不在范围内，才可另执行前述 Windows 仅门槛复核。不在测试流程中改写或清掉这些失败。

Windows 门禁调整后，`--recheck-only` 用当前发布工具复核既有候选的原始正式包结果。标签 commit、平台、安装包 SHA-256 和当前必过项必须匹配；失败记录不会变成通过。此步骤不重跑测试、不改写原结果、不移动标签或上传制品。同一候选的准备、补测、复核和发布必须串行，等上一进程退出后再执行。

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
