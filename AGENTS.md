# NCurator-Desktop 项目规则

## 1. 文档引用

以下文档位于 `doc/`。AI 根据实际问题和文档职责自行查找、选择和补充阅读。

### 架构与存储

- [architecture.md](doc/architecture.md) 说明系统分层、模块关系、主要数据流和设计取舍。
- [ai-harness/human-harness.md](doc/ai-harness/human-harness.md) 说明 human graph、消息与投影、工作区指令、资料范围、Brain 上下文、压缩与恢复机制。
- [ai-harness/tool-design.md](doc/ai-harness/tool-design.md) 定义工具 schema、参数校验、modelResult、结果投递和执行边界。
- [ai-harness/engines.md](doc/ai-harness/engines.md) 规定面向模型的引擎设计原则、能力发现、绘画与剪辑及四种文档的原生语义、交付与对照验收。
- `ai-tool-prompt-audit.md` 展示实际工具契约和输入输出示例。由 `pnpm doc:ai-tool-prompt-audit` 按需生成，不手改、不入库。
- [storage/design.md](doc/storage/design.md) 说明数据库、索引、文件资源的布局、关联与生命周期。
- [storage/tables.md](doc/storage/tables.md) 记录 SQLite 和 LanceDB 各表的用途、字段与约束。

### 产品与界面

- [prd/account.md](doc/prd/account.md) 定义账号菜单、登录授权、余额、退出、免登录能力与官网分工。
- [prd/settings.md](doc/prd/settings.md) 定义应用偏好、通知、模型连接、文件与网页资料、索引管理。
- [prd/workbench.md](doc/prd/workbench.md) 定义伙伴、输入与发送、消息与运行交互、文件处理、定时任务、技能和记忆。
- [brand.md](doc/brand.md) 统一中英文品牌、安装与下载名称、缓存和技术标识。
- [ui-style.md](doc/ui-style.md) 定义前端主题、视觉系统和通用交互规范。

### 测试

- [test.md](doc/test.md) 定义测试分层、用例登记、执行规则、runner 和日志规范。
- [test-plan/ai-test.md](doc/test-plan/ai-test.md) 记录工具、面向模型的引擎与 Human Harness 的回归场景、真实模型和模拟模型的验证边界。
- [test-plan/knowledge-test.md](doc/test-plan/knowledge-test.md) 记录知识库功能、索引与检索效果的验证范围。
- [test-plan/account-test.md](doc/test-plan/account-test.md) 记录账号、授权、余额、官网跳转和免登录路径的回归用例。
- [test-plan/settings-test.md](doc/test-plan/settings-test.md) 记录设置页回归用例与发布前系统级检查。
- [test-plan/workbench-test.md](doc/test-plan/workbench-test.md) 记录工作台端到端用例、真实运行条件和自动化覆盖边界。

### 构建与发布

- [deploy/design.md](doc/deploy/design.md) 说明构建约束、存储布局、下载与更新通道、Windows 覆盖升级验证。
- [deploy/release.md](doc/deploy/release.md) 规定平台 Tag、候选包、正式包回归、发布与中断恢复流程。
- [deploy/tencent-cdn-billing.md](doc/deploy/tencent-cdn-billing.md) 记录国内 COS/CDN 下载通道的计费、采购和控费策略。

### 项目维护

- [doc-guidelines.md](doc/doc-guidelines.md) 规定各类文档的职责、结构和编写要求。
- [tidy.md](doc/tidy.md) 规定项目文档与代码的清理、整理和复验流程。

## 2. 项目目录

| 位置 | 用途 |
| --- | --- |
| `README*.md`、`CONTRIBUTING*.md`、`LICENSE` | 中英文项目介绍、贡献指南及许可证 |
| `doc/` | 设计、产品、测试与工程规范 |
| `src/` | Electron Main、Preload、Renderer 与跨进程契约，归属见下节 |
| `tests/` | `case/` 用例、`fixtures/` 复用输入、`harness/` 测试设施、`logs/` 原始日志 |
| `resources/` | 原生模块、系统打开方式、WPS 加载项与网页抓取 sidecar 等运行资源 |
| `scripts/` | `postinstall.mjs` 是安装后唯一根入口。开发、文档、构建、发布、测试分别归 `dev/`、`doc/`、`build/`、`release/`、`test/` |
| `build/`、`assets/` | 构建资源、项目展示与品牌素材，Logo 放 `assets/brand/` |
| `.vscode/`、`.codex-tmp/`、`.pip-cache/`、`.runvenv/` | 编辑器配置、临时产物、依赖缓存和本地环境。临时目录不放长期源码、文档和测试样本 |

## 3. 目录规范

- **Main**（`src/main/`）的 IPC 入口放 `ipc/`，业务编排、领域服务与适配放 `services/`，存储与 AI 分别归 `services/storage/` 和 `services/ai/`。`utils/` 只放通用工具，`types/` 只放 Main 侧 ambient / 适配声明。系统提示词和消息模板尽量集中在对应的 `prompts/` 目录，工具描述与参数说明按现有工具契约就近维护。
- **Preload**（`src/preload/`）负责进程桥接。
- **Renderer**（`src/renderer/src/`）的页面、通用组件、前端服务分别放 `pages/`、`components/`、`services/`。展示类型放 `types/`，通用工具放 `utils/`，跨页状态放 `contexts/`，测试选择器放 `testing/`。
- **Shared**（`src/shared/`）只放 IPC 请求与响应、跨进程运行事件和确实由两端消费的数据结构。单侧类型与常量留在所属领域。

## 4. 必须遵守的规则

- 允许破坏性重构，无需保留旧内部逻辑。优先采用简单、可读、易维护的实现。合并重复逻辑和类型，按职责拆分或合并文件，避免过度抽象和无语义的公共目录。
- 字段只保留必要信息，禁止非必要的 `any` 和 `unknown`。
- 公开仓库只保留客户端必需的公开接口信息。源码、文档、配置和资源不得包含私有服务端仓库名、地址、路径、内部文档或实现信息。
- 代码变更必须检查相关 PRD 和测试文档是否需要同步。工具契约变更须用本地生成的契约示例核对。
- 新增或修改文档前阅读文档准则。只维护当前有效内容，不累积历史记录。修改后运行 `pnpm doc:check`。
- 面向模型的设计必须精简、通用，禁止针对特定测试用例、业务场景或模型行为编写特殊逻辑和提示词。
- 禁止直接修改任何提示词，要改动前必须经过确认才能改。
