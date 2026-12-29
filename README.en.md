<p align="center">
  <img src="./assets/brand/ncurator-logo.svg" alt="CubeBun" width="96" />
</p>

<h1 align="center">CubeBun</h1>

<p align="center">An AI assistant for 📄 office work, 🎬 video editing, 💻 coding, and 🖱️ everyday computer tasks</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue" alt="License: AGPL-3.0-only" /></a>
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64" />
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-333333" alt="macOS Apple silicon" />
</p>

<p align="center">
  <a href="https://global.cubebun.com/en">Website & demos</a> ·
  <a href="https://global.cubebun.com/en/manual">Manual</a> ·
  <a href="https://github.com/Yoan98/Ncurator/releases">GitHub Releases</a> ·
  <a href="https://x.com/Yoan_Huang">Author on X</a> ·
  <a href="#get-involved">QQ group</a>
</p>

<p align="center">
  <a href="https://global.cubebun.com/api/download/windows-x64"><strong>Download for Windows</strong></a> ·
  <a href="https://global.cubebun.com/api/download/mac-arm64"><strong>Download for macOS (Apple silicon)</strong></a>
</p>

## Capabilities

- 📄 **Office documents** — Read, create, and edit Word, PowerPoint, Excel, PDF, and text files.
- 🎬 **Video creation and editing** — Edit videos in natural language, with a dedicated UI for interacting with them.
- ✍️ **Change review** — Review and revert AI changes to Word, PowerPoint, Excel, PDF, and text files.
- 🔗 **WPS integration** — Click the corresponding changed text in an Office file to open it in WPS and scroll to the change.
- 🤝 **Subagents** — Assign tasks to multiple subagents to get them done.
- 🖱️ **Desktop control** — As the name suggests, it can operate your computer — this is the Computer Use feature.
- 💻 **Local terminal** — The basics: run scripts and commands in a terminal.
- 📱 **Remote control** — In the domestic edition, use managed models from your phone to send tasks, track progress, review actions and download results. Dictate in Mandarin, English or both. Your phone or computer transcribes speech locally so you can edit the draft before sending.
- ⏰ **Scheduled tasks** — Runs the task automatically at the time you set.
- 🧠 **Local knowledge base** — Build a knowledge base (vector index) from local files and configured web addresses (by crawling the web pages). This makes searching large volumes of data faster and more accurate, and reduces token use to some extent.
- 🔍 **Web search** — Another basic: search the web like a person would, and operate the built-in browser.
- 🗂️ **Long-term memory** — AI automatically updates the long-term memory it needs from your conversations; you can also edit it by hand.
- 🧩 **Skills** — Works with the standard Skill format used by the community. Freely add the Skills you like, or have AI generate or find the ones you want. Officially maintained Skills are available too.

See the [website](https://global.cubebun.com/en) for demos and real task examples.

## Architecture Design

<p align="center">
  <img src="./assets/readme/architecture.en.png" alt="A task goes to a language model, which chooses file, web, and terminal tools, then delivers the result for human review" width="1100" />
</p>

## Get started

1. Install the app for Windows x64 or macOS on Apple silicon.
2. Create a partner and select a model, or configure your own endpoint and API key. Enter a task to get started. Adding a folder is optional.
3. To use the knowledge base, add folders or web sources in Settings. Download a local embedding model or configure a remote one, then update the index.
4. In the domestic edition, turn on **Settings → Remote control** on your computer. Scan the QR code with your phone, sign in with the same account and approve the first connection on your computer. See the [remote control guide](https://cubebun.com/en/manual#remote-control).

## Roadmap

### ✅ Completed

- **English knowledge base support** — Index English documents and search across Chinese and English content.
- **Skill integration** — Download and update official Skills, import third-party Skills, and manage them per partner.
- **Desktop control** — Authorize AI to operate apps on Apple silicon Macs and Windows x64, and stop tasks at any time.
- **Video creation and editing** — Edit source material, preview sections, and export the finished video.
- **Partner memory** — Let partners remember preferences and project context you approve.

### ⏳ Planned

- **Integrations** — Connect email and other everyday services through official Skills.

## Get involved

### Contact

- QQ group: **891209383** (Chinese)
- X: [@Yoan_Huang](https://x.com/Yoan_Huang)

### Feedback and contributions

- Bugs, feature requests, and questions: [Issues](https://github.com/Yoan98/Ncurator/issues)
- Code, tests, and documentation: [Contribution guide](./CONTRIBUTING.en.md)

### Development environment

For prerequisites, setup commands, and tests, see [Development and validation](./CONTRIBUTING.en.md#development-and-validation).

## Browser extension

A separately maintained bookmark viewer and URL copying tool: [Source repository](https://github.com/Yoan98/Ncurator-Extension) · [Chrome](https://chromewebstore.google.com/detail/ncurator-knowledge-base-a/jdlfflbeekclkgcckcfombmfojmcdeio?hl=zh-CN) · [Microsoft Edge](https://microsoftedge.microsoft.com/addons/detail/hkdfdbpkmkpooopbkdghecbaipeoijpj).

## License

Licensed under [AGPL-3.0-only](./LICENSE). Commercial use is permitted subject to compliance with the license. Third-party components retain their own licenses.

## FAQ

### Mac installation issues

If macOS reports that the app is damaged or cannot be opened, see the [Mac installation troubleshooting guide](https://global.cubebun.com/en/manual#mac-download).

## Contributors

Thank you to everyone who contributes code, documentation, testing, and feedback to CubeBun! The image below shows the repository's code contributors. Click it to see the full list.

[![Contributors](https://contrib.rocks/image?repo=yoan98/ncurator)](https://github.com/Yoan98/Ncurator/graphs/contributors)
