# NCurator-Desktop 项目规则

## 1. 文档引用

以下文档位于 `doc/`。AI 根据实际问题和文档职责自行查找、选择和补充阅读。

### 架构与存储

- [architecture.md](doc/architecture.md) 说明系统分层、模块关系、主要数据流和设计取舍。
- [ai-harness/human-harness.md](doc/ai-harness/human-harness.md) 说明 human graph、消息与投影、工作区指令、资料范围、Brain 上下文、工具调度与结果投递、压缩与恢复机制。
- [ai-harness/tool-design.md](doc/ai-harness/tool-design.md) 规定工具的职责、命名、参数契约与模型反馈格式。
- [ai-harness/engines.md](doc/ai-harness/engines.md) 规定面向模型的引擎抽象原则、领域语义与评价依据。
- `ai-tool-prompt-audit.md` 展示实际工具契约和输入输出示例。由 `pnpm doc:ai-tool-prompt-audit` 按需生成，不手改、不入库。
- [storage/design.md](doc/storage/design.md) 说明数据库、索引、文件资源的布局、关联与生命周期。

### 产品与界面

- [prd/account.md](doc/prd/account.md) 定义账号菜单、登录授权、余额、退出、免登录能力与官网分工。
- [prd/settings.md](doc/prd/settings.md) 定义应用偏好、通知、模型连接、文件与网页资料、索引管理。
- [prd/workbench.md](doc/prd/workbench.md) 定义伙伴、输入与发送、消息与运行交互、文件处理、定时任务、技能和记忆。
- [brand.md](doc/brand.md) 统一中英文品牌、安装与下载名称、缓存和技术标识。
- [ui-style.md](doc/ui-style.md) 定义前端主题、视觉系统和通用交互规范。

### 测试

- [test.md](doc/test.md) 定义测试架构、隔离、调度、证据和产品验收关联。
- [test-plan/ai-test.md](doc/test-plan/ai-test.md) 规定工具、引擎与 Human Harness 的验证分工和真实模型实验方法。
- [test-plan/knowledge-test.md](doc/test-plan/knowledge-test.md) 规定知识库功能验证与检索效果评测方法。

### 构建与发布

- [deploy/design.md](doc/deploy/design.md) 说明构建约束、存储布局、下载与更新通道、Windows 覆盖升级验证。
- [deploy/release.md](doc/deploy/release.md) 规定平台 Tag、候选包、正式包回归、发布与中断恢复流程。
- [deploy/tencent-cdn-billing.md](doc/deploy/tencent-cdn-billing.md) 记录国内 COS/CDN 下载通道的计费、采购和控费策略。

### 项目维护

- [项目整理（Tidy）](doc/tidy.md) 规定审查范围、方案确认、执行与逐项交付要求。

## 2. 工程规范

- 非必要不设计。优先保证可读性、职责清晰和长期可维护性。字段只保留必要信息，禁止非必要的 `any` 和 `unknown`。允许重构，无需兼容旧接口和旧内部逻辑。
- 新增、修改或下线产品功能前，先核对相关 PRD，同步维护需求、实现和对应的产品 E2E。其他技术变更按实际影响更新设计文档和测试。验证与回归遵循[测试规范](doc/test.md)，结论以实际证据为准。
- 文档按职责记录需求、设计取舍和必要的操作规范。同一规则只维护一处，其他文档按需引用。修改时合并重复内容、清理过期说明，避免复述代码和配置。
- 增删或移动文档时同步本页索引和相关引用。文档改动后运行 `pnpm check:docs`，涉及需求或测试时另跑 `pnpm check:tests`。

### 目录规范

- **Main** 的 IPC 入口放 `src/main/ipc/`，业务编排和适配按领域放 `src/main/services/`。`utils/` 只放通用工具，`types/` 只放 Main 环境和适配声明。
- **Preload** 负责进程桥接。`src/shared/` 只放 IPC 契约、跨进程事件和两端共用的数据结构。单侧类型与常量留在所属领域。
- **Renderer** 的页面、组件、服务分别放在 `src/renderer/src/` 下的 `pages/`、`components/`、`services/`。展示类型、工具、跨页状态和测试选择器分别归 `types/`、`utils/`、`contexts/`、`testing/`。
- `scripts/postinstall.mjs` 是唯一安装后入口。运行资源放 `resources/`，构建资源放 `build/`，Logo 放 `assets/brand/`。临时目录不放长期源码、文档和测试样本。

## 3. 特殊约束

- 公开仓库只保留客户端必需的公开接口信息。源码、文档、配置和资源不得包含私有服务端仓库名、地址、路径、内部文档或实现信息。
- 面向模型的设计保持精简、通用，禁止为特定测试用例、业务场景或模型行为编写特殊逻辑或提示词。修改任何提示词前必须取得确认。
