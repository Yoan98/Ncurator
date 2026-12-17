<p align="center">
  <img src="./assets/brand/ncurator-logo.svg" alt="馆长" width="96" />
</p>

<h1 align="center">馆长</h1>

<p align="center">📄 办公、🎬 剪辑、💻 写代码，🖱️ 处理电脑大小事的 AI 助手</p>

<p align="center">
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue" alt="License: AGPL-3.0-only" /></a>
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64" />
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-333333" alt="macOS Apple silicon" />
</p>

<p align="center">
  <a href="https://www.guanzhangai.cn/zh">官网与演示</a> ·
  <a href="https://www.guanzhangai.cn/zh/manual">使用手册</a> ·
  <a href="https://github.com/Yoan98/Ncurator/releases">GitHub Releases</a> ·
  <a href="https://x.com/Yoan_Huang">作者 X</a> ·
  <a href="#参与项目">QQ 群</a>
</p>

<p align="center">
  <a href="https://www.guanzhangai.cn/api/download/windows-x64"><strong>下载 Windows</strong></a> ·
  <a href="https://www.guanzhangai.cn/api/download/mac-arm64"><strong>下载 macOS（Apple 芯片）</strong></a>
</p>

## 能力

### 办公创作

- 📄 **办公文件处理**　读取、创建和编辑 DOCX、PPTX、XLSX 与纯文本文件，阅读 PDF。
- 🎬 **视频创作与剪辑**　组合视频、图片和音频，添加字幕，分段预览并提出修改意见，确认后导出成片。
- ✍️ **改动审核**　查看修改前后的差异，回退支持撤销的文件改动。
- 🔗 **WPS 联动**　点击改动即可在 WPS 中定位。AI 修改或回退后，文档会自动刷新。

WPS 联动需启用加载项。Word 和 Excel 的改动默认在应用内定位，可在通用设置中开启「点击差异时使用 WPS」。PPT 定位需将 WPS 设为默认打开方式。刷新前请先保存 WPS 中的编辑，详见[使用说明](https://www.guanzhangai.cn/zh/manual#right-panel-wps)。

### 智能执行

- 🤝 **子 Agent**　伙伴可将任务分给多个子 Agent 并行处理。你可以查看进度、审批操作，也可以单独停止某个子任务。
- 🖱️ **电脑操作**　授权后，AI 可查看应用窗口、点击、滚动和输入。此功能默认关闭，必要时会将窗口截图发送给当前模型。
- 💻 **本地终端**　运行命令和脚本，处理数据或自动完成重复操作。
- ⏰ **定时任务**　按计划执行任务，沿用伙伴的资料和模型配置。

### 知识管理

- 🧠 **本地知识库**　为本地文件和网页资料建立索引，支持中英文检索和来源引用。
- 🔍 **网页搜索**　搜索和阅读网页，也可操作内置浏览器。
- 🗂️ **长期记忆**　每个伙伴都能记住你确认过的合作偏好和项目背景，你可以随时查看和编辑。
- 🧩 **Skill**　下载官方 Skill，或创建、导入和编辑自己的 Skill。按伙伴启用，按需加载，也可在对话中更新。

功能演示和真实任务案例见[官网](https://www.guanzhangai.cn/zh)。

## 架构设计

<p align="center">
  <img src="./assets/readme/architecture.zh.png" alt="任务交给大模型，由其自主调用文件、网络和终端能力，最终交付后由人审核阅读" width="1100" />
</p>

## 快速开始

1. 下载并安装 Windows x64 或 macOS（Apple 芯片）版本。
2. 创建伙伴，选择可用模型，或配置自己的服务地址和 API Key。输入任务即可开始，无需先添加文件夹。
3. 需要知识库时，在设置中添加文件地址或网页资料，下载本地向量模型或配置远程向量模型，再更新索引。

**语言与版本**

在通用设置中选择简体中文或 English，重启后生效。切换语言不会改变官方服务或更新渠道。国内版「馆长」持续更新，国际版 NCurator 暂停发布新版本。

**数据与费用**

使用远程模型时，请求所需的消息和资料会发送给所选服务。远程向量模型会接收索引文本和检索词。使用前请确认资料可共享，并查看服务商的计费规则。

## Roadmap

### ✅ 已完成

- **知识库英文支持**　索引英文资料，支持中英文混合检索。
- **Skill 集成**　下载和更新官方 Skill，导入第三方 Skill，按伙伴管理。
- **电脑操作**　在 Apple 芯片 Mac 和 Windows x64 上授权 AI 操作应用，随时停止任务。
- **视频创作与剪辑**　剪辑素材、分段预览并导出成片。
- **伙伴记忆**　长期保存你确认过的合作偏好与项目背景。

### ⏳ 计划中

- **扩展生态**　通过官方 Skill 接入企业微信、邮箱等平台。
- **手机端**　打通手机与电脑之间的通信。
- **浏览器数据导入**　导入浏览器数据，优先支持书签与历史记录。

## 参与项目

### 联系方式

- QQ 群：**891209383**
- X：[@Yoan_Huang](https://x.com/Yoan_Huang)

### 反馈与贡献

- 问题、需求与提问：[Issues](https://github.com/Yoan98/Ncurator/issues)
- 代码、测试与文档贡献：[贡献指南](./CONTRIBUTING.md)

### 开发环境

环境要求、启动命令和测试步骤见[贡献指南 · 开发与验证](./CONTRIBUTING.md#开发与验证)。

## 浏览器插件

独立维护的收藏夹查看与链接复制工具：[源码仓库](https://github.com/Yoan98/Ncurator-Extension) · [Chrome](https://chromewebstore.google.com/detail/ncurator-knowledge-base-a/jdlfflbeekclkgcckcfombmfojmcdeio?hl=zh-CN) · [Microsoft Edge](https://microsoftedge.microsoft.com/addons/detail/hkdfdbpkmkpooopbkdghecbaipeoijpj)。

## 许可证

采用 [AGPL-3.0-only](./LICENSE)，允许遵守许可证的商业使用。第三方组件保留各自许可证。

## 友链

- [LinuxDo 社区](https://linux.do/)

## 常见问题

### Mac 安装问题

macOS 安装后提示“已损坏”或无法打开，请查看[Mac 安装问题解决指南](https://www.guanzhangai.cn/zh/manual#mac-download)。

## 贡献者

感谢所有为馆长贡献代码、文档、测试和反馈的朋友！以下展示仓库的代码贡献者，点击可查看完整列表。

[![贡献者](https://contrib.rocks/image?repo=yoan98/ncurator)](https://github.com/Yoan98/Ncurator/graphs/contributors)
