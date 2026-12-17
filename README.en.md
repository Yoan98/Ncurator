<p align="center">
  <img src="./assets/brand/ncurator-logo.svg" alt="NCurator" width="96" />
</p>

<h1 align="center">NCurator</h1>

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

## Capabilities

### Office work and content creation

- 📄 **Office documents** — Read, create, and edit DOCX, PPTX, XLSX, and plain text files. Read PDFs.
- 🎬 **Video editing** — Combine clips, images, and audio, add subtitles, preview sections, and request changes before exporting the video.
- ✍️ **Change review** — Compare versions and revert supported file edits.
- 🔗 **WPS integration** — Click a change to jump to it in WPS. Documents refresh automatically after AI edits or reverts.

Enable the WPS add-in for integration. Word and Excel changes open in the app by default. You can choose WPS for these changes in General settings. For PowerPoint changes, set WPS as the default app. Save any edits in WPS before a refresh. See the [setup guide](https://www.ncurator.com/en/manual#right-panel-wps).

### Task automation

- 🤝 **Subagents** — A partner can delegate work to several subagents in parallel. Track progress, review actions, or stop individual subtasks.
- 🖱️ **Desktop control** — Let AI view windows, click, scroll, and type in approved apps. This is off by default. Your model may receive window screenshots when needed.
- 💻 **Local terminal** — Run commands and scripts to process data or automate repetitive tasks.
- ⏰ **Scheduled tasks** — Run tasks on a schedule using a partner’s materials and model settings.

### Knowledge management

- 🧠 **Local knowledge base** — Index local files and web pages, search in Chinese and English, and cite sources.
- 🔍 **Web search** — Search and read web pages or use the built-in browser.
- 🗂️ **Long-term memory** — Each partner remembers preferences and project context you approve. Review or edit them at any time.
- 🧩 **Skills** — Download official Skills or create, import, and edit your own. Enable them per partner, load them as needed, and update them in chat.

See the [website](https://www.ncurator.com/en) for demos and real task examples.

## Architecture Design

<p align="center">
  <img src="./assets/readme/architecture.en.png" alt="A task goes to a language model, which chooses file, web, and terminal tools, then delivers the result for human review" width="1100" />
</p>

## Get started

1. Install the app for Windows x64 or macOS on Apple silicon.
2. Create a partner and select a model, or configure your own endpoint and API key. Enter a task to get started. Adding a folder is optional.
3. To use the knowledge base, add folders or web sources in Settings. Download a local embedding model or configure a remote one, then update the index.

**Language and editions**

Choose Simplified Chinese or English in General settings and restart the app. Changing the language keeps your existing services and update channel. The domestic edition (馆长) continues to receive updates. New releases of the international edition (NCurator) are on hold.

**Data and costs**

Remote models receive the messages and material needed for your request. Remote embedding models receive the text being indexed and your search queries. Check that you can share this material and review your provider’s rates before use.

## Roadmap

### ✅ Completed

- **English knowledge base support** — Index English documents and search across Chinese and English content.
- **Skill integration** — Download and update official Skills, import third-party Skills, and manage them per partner.
- **Desktop control** — Authorize AI to operate apps on Apple silicon Macs and Windows x64, and stop tasks at any time.
- **Video creation and editing** — Edit source material, preview sections, and export the finished video.
- **Partner memory** — Let partners remember preferences and project context you approve.

### ⏳ Planned

- **Integrations** — Connect WeCom, email, and other services through official Skills.
- **Mobile client** — Connect your phone and computer.
- **Browser data import** — Import browser data, starting with bookmarks and history.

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

If macOS reports that the app is damaged or cannot be opened, see the [Mac installation troubleshooting guide](https://www.ncurator.com/en/manual#mac-download).

## Contributors

Thank you to everyone who contributes code, documentation, testing, and feedback to NCurator! The image below shows the repository's code contributors. Click it to see the full list.

[![Contributors](https://contrib.rocks/image?repo=yoan98/ncurator)](https://github.com/Yoan98/Ncurator/graphs/contributors)
