# 产品命名（Brand）

## 命名层次

| 层         | 名称                         | 用途                                             |
| ---------- | ---------------------------- | ------------------------------------------------ |
| 中文界面   | 馆长                         | 简体中文界面的产品壳、标题、更新提示和通知文案   |
| 英文界面   | NCurator                     | 英文界面的产品壳、标题、更新提示和通知文案       |
| 国内发行包 | 馆长                         | 安装名称、快捷方式、卸载名称及国内下载文件名前缀 |
| 国际发行包 | NCurator                     | 安装名称、快捷方式、卸载名称及国际下载文件名前缀 |
| 技术标识   | ncurator / com.yoan.ncurator | 数据目录、协议、appId、缓存和发布内部标识        |

同一套代码提供国内和国际发行包，两者都内置简体中文与 English。界面品牌随有效语言显示，安装名称由发行包固定。伙伴名称优先使用用户填写的名称，界面占位的空名称按当前语言使用产品名。AI 提示词及其中的名称兜底遵循原有契约。

英文拼写统一为 `NCurator`，技术标识继续使用小写 `ncurator`。中英文 README 同步说明当前能力及语言支持。

开发窗口标题、应用菜单和关于面板使用「馆长（开发版）」或 `NCurator (Development)`。`dev` 和 `dev:test` 共用「馆长电脑操作（开发版）」，在 macOS 上与正式版分别授权。

## 下载与缓存命名

| 场景         | 国内发行包                     | 国际发行包                         |
| ------------ | ------------------------------ | ---------------------------------- |
| Windows 下载 | 馆长-{version}-Windows-x64.exe | NCurator-{version}-Windows-x64.exe |
| macOS 下载   | 馆长-{version}-macos-arm64.dmg | NCurator-{version}-macos-arm64.dmg |
| 安装后       | 馆长.exe / 馆长.app            | NCurator.exe / NCurator.app        |
| 电脑操作组件 | 馆长电脑操作.app / 馆长电脑操作.exe | NCurator Computer Use.app / NCurator Computer Use.exe |
| 发布位置     | COS 国内下载站、GitHub Releases | R2 国际下载站（暂停新发布）     |

公开 URL 末段使用对应用户可见下载名；浏览器保存名与之相同。本地构建和 fragment 的 `storageName` 保持 ASCII，例如 `Ncurator-mac-arm64.dmg`；每个发行包通过独立产物目录隔离，不为展示名改动更新 zip、blockmap 的内部命名。

GitHub Releases 仅提供国内包，附件名为 `NCurator-<版本>-Windows-x64-CN.exe` 或 `NCurator-<版本>-macOS-arm64-CN.dmg`，仅改变附件名称，字节与 COS 安装包一致。

## 技术标识约束

两种发行包视为同一应用，不设计同时安装。以下身份保持稳定：

- npm `name` 和正式包 userData 使用 `ncurator`。源码连接生产服务使用 `ncurator-dev`，连接本地测试服务使用 `ncurator-local`，详见[启动入口](../src/main/index.ts)。
- macOS 电脑操作组件标识为 `com.yoan.ncurator.computeruse`，开发环境使用 `com.yoan.ncurator.computeruse.dev`。Windows 开发组件使用独立的文件名和清单标识。
- appId / AppUserModelID：`com.yoan.ncurator`。
- 更新缓存：`ncurator-updater`；工作区目录：`.ncurator`。
- 协议与浏览器 session：`ncurator://`、`persist:ncurator-browser`。
- 更新签名：`Ncurator Update Signing`。
- 环境变量前缀、存储桶和内部缓存标识中的 `ncurator`。

## 语言与发行边界

安装包的发行标识决定所属官网、官方 API 和自动更新渠道。语言独立选择。具体行为见[设置 PRD](prd/settings.md)和[发布设计](deploy/design.md)。
