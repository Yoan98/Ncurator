<p align="center">
  <img src="./assets/brand/ncurator-logo.svg" alt="NCurator" width="96" />
</p>

<h1 align="center">NCurator</h1>

<p align="center">An AI assistant for <strong>📄 office work, 🎬 video editing</strong>, coding, and everyday computer tasks</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue" alt="License: AGPL-3.0-only" /></a>
  <img src="https://img.shields.io/badge/Windows-x64-0078D4" alt="Windows x64" />
  <img src="https://img.shields.io/badge/macOS-Apple%20silicon-333333" alt="macOS Apple silicon" />
</p>

<p align="center">
  <a href="https://www.ncurator.com/en">Website & demos</a> ·
  <a href="https://www.ncurator.com/en/manual">Manual</a> ·
  <a href="https://github.com/Yoan98/Ncurator/releases">GitHub Releases</a> ·
  <a href="https://x.com/Yoan_Huang">Author on X</a> ·
  <a href="#get-involved">QQ group</a>
</p>

<p align="center">
  <a href="https://www.ncurator.com/api/download/windows-x64"><strong>Download for Windows</strong></a> ·
  <a href="https://www.ncurator.com/api/download/mac-arm64"><strong>Download for macOS (Apple silicon)</strong></a>
</p>

## Architecture Design

<p align="center">
  <img src="./assets/readme/architecture.en.png" alt="A task goes to a language model, which chooses file, web, and terminal tools, then delivers the result for human review" width="1100" />
</p>

## Capabilities

| Capability              | What it does                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| 📄 Office documents     | Read, create, and edit DOCX, PPTX, XLSX, and plain text; read PDFs                                      |
| 🧠 Local knowledge base | Index local folders and web material, retrieve content, and cite sources                                |
| 🗂️ Long-term memory    | Each partner remembers approved working preferences and project context for future tasks; view and edit them anytime |
| 🔍 Web search           | Search the web, read page content, and use the built-in browser                                         |
| 💻 Local terminal       | Run local commands and scripts for data processing and task automation                                  |
| 🖱️ Computer Use         | **In testing** · Let AI read, click, scroll, and type in approved apps. Off by default. Window screenshots may be sent to your model.                   |
| 🧩 Custom Skills        | Create, import, and edit Skills; enable them per partner and load them as needed. Maintain reusable workflows and delivery requirements through chat |
| ✍️ Change review        | Preview results, inspect changes, and revert supported file edits                                       |
| 🔗 WPS integration      | Click an AI change to open the document at that location in WPS; auto-refresh after AI edits or reverts |
| ⏰ Scheduled tasks      | Run tasks on a schedule using a partner's material and model configuration                              |

Enable the WPS add-in for integration. Word and Excel changes open in the app by default. You can choose WPS for these changes in General settings. For PowerPoint changes, set WPS as the default app. Save any edits in WPS before a refresh. See the [setup guide](https://www.ncurator.com/en/manual#wps-integration).

See the [website](https://www.ncurator.com/en) for demos and real task examples.

## Get started

1. Install the app for Windows x64 or macOS on Apple silicon.
2. Create a partner and select a model, or configure your own endpoint and API key. Enter a task to get started. Adding a folder is optional.
3. To use the knowledge base, add folders or web sources in Settings. Download a local embedding model or configure a remote one, then update the index.

**Language and editions**. Choose Simplified Chinese or English in General settings and restart the app. The installer determines the official services and update channel regardless of language. The domestic edition (馆长) updates through COS. The international edition (NCurator) uses R2 and new releases are on hold.

**Data and costs**. Remote models receive the messages and material needed for your request. Remote embedding models receive the text being indexed and your search queries. Check that you can share this material and review your provider’s rates before use.

## Roadmap

Current progress and planned work. Join the discussion and help shape what comes next:

| Direction                    | Description                                                                                                   | Status       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------ |
| 🔤 English knowledge base    | English embedding models and indexing                                                                         | ⏳ Planned   |
| 🧩 Skill integration         | Connect and manage custom and third-party Skills. Implemented by [@AntonyLang](https://github.com/AntonyLang) | ✅ Completed |
| 🔌 Integration ecosystem     | Connect WeCom, email services, and other workplace platforms (through official Skills)                         | ⏳ Planned   |
| 📱 Mobile client             | Enable communication between your phone and computer                                                          | ⏳ Planned   |
| 🧭 Browser data import       | Import data from your browser, starting with bookmarks and history                                            | ⏳ Planned   |
| 🖱️ Computer Use              | Validate permissions, background input, window capture, and stopping tasks on Apple Silicon Macs and Windows x64 | 🚧 In testing   |
| 🎬 Video creation and editing | Create and edit video content                                                                                 | 🚧 In development |
| 🧠 Partner memory            | Build long-term memory                                                                                        | ✅ Implemented |

## Get involved

### Contact

- QQ group: **891209383** (Chinese)
- X: [@Yoan_Huang](https://x.com/Yoan_Huang)

### Feedback and contributions

- Bugs, feature requests, and questions: [Issues](https://github.com/Yoan98/Ncurator/issues)
- Code, tests, and documentation: [Contribution guide](./CONTRIBUTING.en.md)

### Development environment

Recommended: Node.js 22 with Node-API 10, pnpm 9.12.2, and Python 3.12. For local Computer Use development, run `pnpm build:computer-use` to prepare the native component. See the [build requirements](doc/deploy/design.md#1-平台与构建).

## Browser extension

A separately maintained bookmark viewer and URL copying tool: [Source repository](https://github.com/Yoan98/Ncurator-Extension) · [Chrome](https://chromewebstore.google.com/detail/ncurator-knowledge-base-a/jdlfflbeekclkgcckcfombmfojmcdeio?hl=zh-CN) · [Microsoft Edge](https://microsoftedge.microsoft.com/addons/detail/hkdfdbpkmkpooopbkdghecbaipeoijpj).

## License

Licensed under [AGPL-3.0-only](./LICENSE). Commercial use is permitted subject to compliance with the license. Third-party components retain their own licenses.

## FAQ

### Mac installation issues

If macOS reports that the app is damaged or cannot be opened, see the [Mac installation troubleshooting guide](https://www.ncurator.com/en/manual#mac-download).

## Contributors

Thank you to everyone who contributes code, documentation, testing, and feedback to NCurator! The image below shows the repository's code contributors. Click it to see the full list.

[![Contributors](https://contrib.rocks/image?repo=yoan98/ncurator)](https://github.com/Yoan98/Ncurator/graphs/contributors)
