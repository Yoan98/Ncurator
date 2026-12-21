# 桌面端发布设计

发版操作与回归范围见[发布流程](release.md)。

## 1. 平台与构建

### Windows

本地 Windows x64：Node.js 22 x64（支持 Node-API 10）、项目指定 pnpm、Python 3.12 x64、Git、.NET 10 SDK；发布时还需 AWS CLI、COS 存储配置，以及已配置认证且具备公开仓库写权限的 GitHub CLI。`pnpm release:doctor` 检查本机条件。prepare / test / publish 只消费本机候选包。

发布预检优先检查项目下的 `.runvenv/dotnet/dotnet.exe`，再检查 `PATH`，将可用的 .NET 10 SDK 路径传给独立构建目录。存储客户端以 UTF-8 处理中文对象名和响应。

### macOS

prepare 必须在 Apple Silicon Mac；需已信任的 `Ncurator Update Signing` P12（自建更新签名，`timestamp: none`、`notarize: false`，非 Apple Developer ID 公证）。候选包须完成正式包 E2E；发布时需 AWS CLI、COS 存储配置及已配置认证的 GitHub CLI。不构建、测试或发布 Intel Mac。

构建电脑操作组件需要 Python 3、macOS SDK 与 Swift 6 工具链。依次使用 `NCURATOR_SWIFT` 指定的可执行文件、项目下的 `.runvenv/swift/usr/bin/swift` 或系统 `swift`。macOS 候选包在启动发布的项目目录解析编译器，将路径传给从 Tag 导出的独立构建目录。

### 构建与产物边界

构建和复测使用独立 Git 索引导出指定提交。发布工作区按仓库、平台和架构隔离，同一目录串行使用。

- 依赖清单（忽略应用版本号）、锁文件、安装配置、安装脚本、Node ABI、Node 和 pnpm 版本匹配时，复用发布专用依赖目录。每次仍执行冻结安装并校验原生依赖。缓存安装失败时清空依赖重试一次。
- sidecar 和电脑操作组件分别检查源码、依赖、构建脚本和工具链。命中后仍做启动验证，验证失败则重建。
- 每次重新生成源码目录、`out`、`release-stage` 和 `dist`。开发目录的依赖和打包结果不进入缓存。

`pnpm run build` 生成并审计 `release-stage/app`，包括 native 与 sidecar 准备、类型检查、应用构建、生产依赖追踪、关键读写路径验证和 Main 混淆。`build:win` / `build:mac:release:arm64` 随后调用 electron-builder 打包，并审计实际的 `win-unpacked` / `.app`；macOS 另做签名与启动验证。

- electron-builder 以 `release-stage/app` 为唯一应用输入，开发工作区不直接进入安装包。
- Vite 统一准备 Vditor 和 SuperDoc 离线资源。SuperDoc 的模块随包以 Brotli 质量 11 压缩存储，打开 Word 时由本地编辑器资源协议按需解压。开发、源码 E2E 和正式包使用相同入口。
- 安装包包含构建后的应用、生产依赖与运行资源，排除开发和测试资料、`.env`、私钥、Source Map 及其他平台文件。`app.asar` 与 `VITE_*` 可由用户读取，不作为凭证保护手段。
- 国内源码运行按[环境变量示例](../../.env-example)配置 `.env`；`pnpm run dev` 使用固定生产 API、官网和生产桌面 Key，`pnpm run dev:test` 使用本地地址与本地 Key；缺失配置直接报错，不回退。任何安装包都按发行版标记使用生产 API、官网和发行包 App Key，不读取开发选择器或开发凭证，环境变量无法覆盖地址。
- 生产依赖按追踪结果裁剪，并验证关键读写路径；追踪触达待裁剪目录时构建失败，避免误删运行依赖。
- PDF.js 保留 Main 使用的 legacy 模块、worker 和离线 CMap 资源。构建检查中文编码及反向映射文件。Renderer 的 PDF 代码和 worker 随前端构建固化。生产依赖移除未使用的浏览器发行目录和重复的压缩模块。Transformers 保留 Node ESM 入口，移除未使用的浏览器、CommonJS 和压缩发行副本；Google GenAI、LangChain 和 Fontkit 同样按精确路径裁剪未使用的发行副本或模块目录，保留实际 Node 入口、文档加载和字体能力；依赖追踪一旦引用待裁剪文件即构建失败。
- 依赖内的运行时代码目录按精确路径保留，包括 YAML 的 `dist/doc`；staging 校验 YAML 解析及序列化，实际安装包审计检查其关键运行时文件，不能按目录名将其当普通文档删除。XLSX 的读写使用随应用编译的 `@office-kit/xlsx`。ExcelJS 仅用于测试，禁止随安装包分发。
- Windows x64 在 ONNX Runtime 原生模块旁部署 VC++ 运行库，安装包审计检查解包后的二进制和 DLL。
- 文档引擎随 Main 分别打包 SDK 和 API 索引。PPTX 库作为独立生产依赖安装，补丁将 CommonJS 的 `require` 指向与 `import` 相同的 ESM 文件。生产目录校验四个入口的 API 查询、单页 PPTX 的保存与重开，并加载 MuPDF 的 WebAssembly 模块写出 PDF。安装包审计检查所需的 WASM 文件。
- 视频预览随包携带当前平台的 FFmpeg 与 FFprobe 可执行文件，放在 ASAR 解包目录，源码与安装包使用同一入口；打包审计验证二进制存在并可运行，播放器与中文资源随前端打包。绘画与剪辑 CLI、浏览器 SDK 和 SceneSans OTF 字体/OFL 随 Main 构建输出，字体解包供原生绘字与编码读取。CLI 使用客户端 Electron 的 Node 模式，仅绘画引擎使用隔离页面；不安装全局 Node、Chrome 或外部视频工程。浏览器 SDK 作为公开页面资源，不参与 Main 混淆；CLI 与其余 Main 模块仍走混淆审计。运行时 bundle 门禁禁止 CLI 引入 electron，并检查媒体资源完整。
- `pnpm run dev`、`dev:test`、`dev:no-sidecar` 及源码电脑操作专项共用 `resources/computer-use-dev`。首次使用、共用或当前平台构建输入变化、关键文件缺失时自动构建并验证。另一平台的原生脚本不影响缓存。缓存命中只检查本地文件，不启动服务、不申请权限。开发启动输出缓存状态、构建阶段与准备用时。macOS 开发组件用 Swift Debug 配置并复用本地 SDK 模块，编译和签名期间每 5 秒报告用时。正式包使用 Release 配置。`pnpm build:computer-use` 可单独准备开发组件并完整验证。
- 正式构建在暂存时独立准备并验证 `resources/computer-use`。服务从独立锁文件安装 `@deepseek-ai/dsh@0.3.0-rc.2`，仅随包提供独立服务所需依赖。使用 Electron 44.11.5 内置 Node 24 启动，无需用户安装 Node 或首次联网安装依赖。SQLite 驱动从锁定的 `better-sqlite3` 包提取目标平台的 Node-API 预编译文件。
- macOS arm64 用同版本 npm 包内的 Swift 源码、产品图标和本地权限申请入口构建独立签名应用。组件名称按[发行包](../brand.md)区分，保持组件标识不变，核对实际运行副本的权限归属。Windows x64 用同版标签与固定提交构建面向 .NET Framework 4.8 的原生组件并随包携带依赖，锁定还原图并应用 `System.Text.Json` 11.0.1 补丁。升级时同步检查源码标识、补丁、许可回调和两端签名。
- Mac 包签名前保留中文和英文的 Chromium 语言资源，并移除 ONNX 动态库的本地符号。
- macOS 自动更新 ZIP 使用普通压缩以缩短构建时间，安装镜像单独指定 UDBZ 以控制体积。调整 ZIP 压缩参数会改变分块，切换时的差分更新可能接近全量下载。
- 签名前把暂存的服务依赖复制到 `resources/computer-use/node_modules`，避免被 electron-builder 忽略。打包审计用包内可执行文件实际查询接口说明、运行无桌面副作用的程序并校验结果。
- 网页抓取 sidecar 只使用正文提取和搜索，排除未使用的大模型、聚类与桌面 GUI 后端。保留 Playwright 驱动 JS，复用 Electron 提供的 Node 与浏览器，不重复打包这些运行时。搜索库与 HTTP 客户端固定为相互兼容的版本，避免浏览器指纹协议随传递依赖升级失效；构建、缓存复用和打包后检查 sidecar 能否实际启动。
- 候选 bundle 绑定 Tag、commit、fragment、安装包、更新文件与哈希，测试和发布消费同一份可校验产物。

具体文件排除规则与体积预算由[构建审计脚本](../../scripts/build/package/content-policy.mjs)维护，打包参数见 [electron-builder 配置](../../electron-builder.yml)。

## 2. 对象存储与公开通道

每平台独立目录；只保留最新一份 `artifacts`；官网与自动更新共用同一 artifacts URL：

```text
artifacts/windows/windows-vX.Y.Z/*
artifacts/windows/windows-vX.Y.Z/fragment.json
artifacts/macos/mac-vX.Y.Z/*
artifacts/macos/mac-vX.Y.Z/fragment.json
updates/latest/latest.yml
updates/latest/latest-mac.yml
releases/latest/windows.json
releases/latest/macos.json
```

`fragment.json` 是该 Tag 的发版快照（文件清单、sha512、更新 YAML、审计），给 upload → finalize 使用，不是给官网或客户端的 live 指针。旧的顶层 `release-status/` 前缀在下一次该平台 finalize 时删除。

CDN 节点缓存遵循源站 `Cache-Control`：安装包为 `public, max-age=31536000, immutable`；`fragment.json`、`updates/latest` 与 `releases/latest` 为 `no-store`。控制台另保留 `/updates/latest`、`/releases/latest` 目录不缓存，作为源站头写错时的保险。`latest.yml` / `latest-mac.yml` 供 electron-updater；`releases/latest/*.json` 供官网 `fetch` 后导航到 artifacts。

公开对象键使用用户可见文件名（如 `馆长-X.Y.Z-macos-arm64.dmg` / `馆长-X.Y.Z-Windows-x64.exe`），官网 `/api/download/*` 仍 307 到该直链；浏览器保存名取自 URL 末段。本地构建产物与 fragment 的 `storageName` 可仍为 ASCII（如 `Ncurator-mac-arm64.dmg`），仅用于解析磁盘文件。

常规正式发布只构建国内包并写 COS；该安装包同时提供 GitHub 手动下载。国际包的构建、维护和发布暂停，旧 R2 产物和更新指针保留。两套发行能力及对象布局保留，仍各自使用对应域名和产物校验。COS 配置：环境变量 `SecretId` / `SecretKey`（或 `TENCENT_SECRET_ID` / `TENCENT_SECRET_KEY`）。桶与区域默认使用 `ncurator-1324873382` / `ap-guangzhou`，可通过 `COS_BUCKET` / `COS_REGION` 覆盖；公开地址必须为 `https://download.guanzhangai.cn`。使用默认配置时无需将这些值写入 `.env`。CDN、DNS、资费与采购见 [`tencent-cdn-billing.md`](./tencent-cdn-billing.md)。发布子用户权限模板：[`scripts/release/cos/cam-policy.json`](../../scripts/release/cos/cam-policy.json)。

国内官网／下载为 `https://www.guanzhangai.cn`、`https://download.guanzhangai.cn`，国际官网／下载为 `https://www.ncurator.com`、`https://download.ncurator.com`。国内发行包固定从 COS 自动更新，国际包固定从 R2 更新；官方业务入口按发行包固定，见[整体架构](../architecture.md)。两端分别更新对应发行包、metadata 与 manifest，不跨站镜像。

国内和国际发行包是同一应用的两个发行渠道，沿用同一应用身份、本地工作数据和单实例启动规则。浏览器账号授权的系统协议由国内发行包登记。验收应通过实际安装包验证 macOS 和 Windows 的热启动回跳及冷启动行为。

### GitHub Releases 手动下载

GitHub Releases 只提供国内安装包，与 COS 上线包字节一致。标题和双语说明均注明国内包，附件使用带 `-CN` 的 [ASCII 文件名](../brand.md#下载与缓存命名)。正常流程暂停国际包，保留 R2 上已有安装包和更新元数据。公开 annotated Tag 指向候选包的完整构建提交，源码须满足公开仓库边界。Windows 和 macOS 各有独立 Tag，README 引用 Releases 列表。认证、附件、公布和恢复见[发布流程](./release.md#31-github-releases-镜像)。

常规发布不使用 R2。为保留既有渠道的底层恢复能力，R2 配置为 `R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`、`R2_ACCOUNT_ID`、`R2_BUCKET_NAME`、`R2_PUBLIC_BASE_URL=https://download.ncurator.com`。平台发布入口固定使用 COS；`RELEASE_STORAGE_TARGET=cos|r2` 仅选择底层上传 / finalize 恢复目标，默认 COS。

COS 与 GitHub 独立生效，国内候选包在两方验证通过后标记 `published`。中断时复用同一组候选，保留已验证的文件和版本指针。各渠道的发布顺序与中断恢复见[发布手册](release.md#4-中断与恢复)。

### 本地保留与清理

`~/.ncurator/release-work` 保存发布专用依赖和组件缓存，支持用 `NCURATOR_RELEASE_WORK_ROOT` 指定根目录。每次运行结束清理临时源码与产物。`~/.ncurator/release-candidates` 在发布并公开验证后只保留本平台最新候选及其 E2E 结果。`~/.ncurator/release-tools` 保存本地构建工具。

两个渠道全部发布验证成功后，同时清理仓库 `tests/logs/` 和 `.codex-tmp/release-{tag}/` 中本次及更早同平台版本的临时复测目录，包括复制的日志和回放包。较新版本、其他平台及普通 `.codex-tmp/` 目录保留；失败、prepare-only、test-only 不触发这项清理。清理拒绝通过符号链接进入仓库外目录。

## 3. 自动更新通道

每个发行包内置固定更新地址；下列为国内 COS，国际包使用相同路径并将域名换为 `download.ncurator.com`。界面语言不影响更新地址。

```text
Windows 清单：https://download.guanzhangai.cn/releases/latest/windows.json
macOS 清单：https://download.guanzhangai.cn/releases/latest/macos.json
Windows 更新：https://download.guanzhangai.cn/updates/latest/latest.yml
macOS 更新：https://download.guanzhangai.cn/updates/latest/latest-mac.yml
```

官网下载页写死上述清单地址，`fetch` 后导航到 artifacts；不要 `fetch` 整包。

模拟更新回归及执行入口见 [Workbench 测试计划](../test-plan/workbench-test.md)。实际覆盖安装按下节验证。

## 4. Windows 真实覆盖升级测试

本测试验证已安装的 Windows 客户端真实覆盖升级与禁止降级，不属于日常 E2E 或发布回归门禁。它使用离线本地 feed，不接触生产更新通道。

### 执行命令

```bash
pnpm test:update:real:win -- \
  --source-installer <已发布旧版安装包.exe> \
  --source-version <已安装版本> \
  --target-installer <目标安装包.exe> --expected-version <目标版本> \
  --downgrade-installer <含禁止降级逻辑的较低版本候选包.exe>
```

### 测试边界

- 脚本为 `scripts/test/update-real-windows.mjs`，不在 `tests/case/**`，不进入 runner、`test:update` 或发布命令。
- 使用离线本地 HTTP feed 托管新版安装包与 `latest.yml`，不触碰生产通道。
- 使用独立安装目录和 user-data。发现已有安装时停止。备份更新缓存成功后才接管其目录，备份失败时保留原缓存。结束后卸载测试版本并恢复备份。若原目录不支持文件重命名，可将本次测试进程的 `LOCALAPPDATA` 指向新的本地临时目录。
- 在旧版客户端检查并下载更新，正常退出触发静默安装。确认安装进程退出后，使用原测试数据目录重新启动新版。此项不点击安装按钮，避免资源管理器自动重启时丢失测试目录设置并打开用户的默认资料库。
- `--source-installer` 使用已发布的源版本安装包，`--expected-version` 指定本次验证的更高版本。

### 通过条件

- 静默覆盖升级成功，不出现 `Failed to uninstall old application files`。
- 运行版本变为 `--expected-version`，升级前写入的 marker 保留。
- 提供 `--downgrade-installer` 时，升级后安装较低版本必须被拒绝，版本、marker 和 `app.asar` 哈希均保持不变。旧版 NSIS 静默拒绝可返回退出码 2，仍须核验上述三项。
- 两个安装包都必须包含新版 NSIS 防降级保护，不能使用历史旧包替代。

报告写入：

```text
tests/logs/settings/update/real-windows/<运行时间>/report.json
```
