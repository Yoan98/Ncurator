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

- 📄 **办公文件处理**　读取、新建和编辑 Word、PPT、Excel、PDF 和文本文件。
- 🎬 **视频创作与剪辑**　用自然语言就能剪辑视频，还配有一套专门的 UI 来交互。
- ✍️ **改动审核**　查看 AI 对 Word、PPT、Excel、PDF 和文本文件的修改差异，按需回退。
- 🔗 **WPS 联动**　点一下对应office的改动文本，就能在 WPS 打开并滚动到改动位置。
- 🤝 **子 Agent**　支持分配多个子agent完成任务。
- 🖱️ **电脑操作**　顾名思义，就是能操作你的电脑，也就是 Computer Use 功能。
- 💻 **本地终端**　基操，终端跑脚本与命令。
- 📱 **远程控制**　国内版支持用手机控制电脑上的馆长。使用馆长模型发任务、看进度、审批操作和下载结果。电脑和手机均支持在本机将中英文语音转成草稿，确认后再发送。
- ⏰ **定时任务**　按你定好的时间自动执行对应任务。
- 🧠 **本地知识库**　支持将本地文件和配置的网页地址（爬取网页）构建成知识库（向量索引），提升大量数据下的搜索速度与准确性，一定程度降低token消耗。
- 🔍 **网页搜索**　基操，像人一样搜网页资料，操作内置浏览器。
- 🗂️ **长期记忆**　AI自动根据对话信息更新所需要的长期记忆，也支持手动修改。
- 🧩 **Skill**　支持市面上标准的skill格式，你可以自由添加你喜欢的skill，也可以让AI帮你生成或找到你想要的skill；也有官方维护的skill。

功能演示和真实任务案例见[官网](https://www.guanzhangai.cn/zh)。

## 架构设计

<p align="center">
  <img src="./assets/readme/architecture.zh.png" alt="任务交给大模型，由其自主调用文件、网络和终端能力，最终交付后由人审核阅读" width="1100" />
</p>

## 快速开始

1. 下载并安装 Windows x64 或 macOS（Apple 芯片）版本。
2. 创建伙伴，选择可用模型，或配置自己的服务地址和 API Key。输入任务即可开始，无需先添加文件夹。
3. 需要知识库时，在设置中添加文件地址或网页资料，下载本地向量模型或配置远程向量模型，再更新索引。
4. 国内版用户想用手机时，在电脑的「设置 → 远程控制」中开启连接。手机扫码后登录同一账号，首次连接在电脑上确认。详见[远程控制使用手册](https://www.guanzhangai.cn/zh/manual#remote-control)。

## Roadmap

### ✅ 已完成

- **知识库英文支持**　索引英文资料，支持中英文混合检索。
- **Skill 集成**　下载和更新官方 Skill，导入第三方 Skill，按伙伴管理。
- **电脑操作**　在 Apple 芯片 Mac 和 Windows x64 上授权 AI 操作应用，随时停止任务。
- **视频创作与剪辑**　剪辑素材、分段预览并导出成片。
- **伙伴记忆**　长期保存你确认过的合作偏好与项目背景。

### ⏳ 计划中

- **扩展生态**　通过官方 Skill 接入邮箱等常用服务。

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
