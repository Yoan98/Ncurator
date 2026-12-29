# CubeBun 品牌与命名

## 产品名称

中英文名称、桌面仓库、安装名称和界面品牌均为 `CubeBun`。每个平台只提供一份安装包，含简体中文与 English。开发窗口、应用菜单及关于面板使用「CubeBun（开发版）」或 `CubeBun (Development)`。伙伴名称优先使用用户填写的内容。用户数据目录见[存储设计](storage/design.md#用户数据目录)。

## 下载与缓存命名

官网与 GitHub Releases 使用同一份签名安装包。GitHub 附件为 `CubeBun-<版本>-Windows-x64.exe` 或 `CubeBun-<版本>-macOS-arm64.dmg`。安装后的主程序为 `CubeBun.exe` 或 `CubeBun.app`。更新清单和本地构建的内部文件名保留 ASCII。

## 技术标识约束

升级沿用以下身份。

- npm `name` 仍为 `ncurator`，用户数据目录由启动入口单独设置。
- macOS 电脑操作组件标识为 `com.yoan.ncurator.computeruse`，开发环境使用 `com.yoan.ncurator.computeruse.dev`。Windows 开发组件使用独立的文件名和清单标识。
- appId / AppUserModelID：`com.yoan.ncurator`。
- 更新缓存：`ncurator-updater`；工作区目录：`.ncurator`。
- 协议与浏览器 session：`ncurator://`、`persist:ncurator-browser`。
- 更新签名：`Ncurator Update Signing`。
- 环境变量前缀、存储桶和内部缓存标识中的 `ncurator`。

## 语言与发行边界

语言决定界面及官网帮助页语言。官方服务及自动更新通道固定，见[设置 PRD](prd/settings.md)和[发布设计](deploy/design.md)。
