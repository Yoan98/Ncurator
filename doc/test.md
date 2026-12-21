# NCurator-Desktop 测试架构

## 1. 测试体系总览

`tests/logs/**` 只保存原始运行记录。失败分析和改进建议留在本次讨论或 PR。

### 1.1 测试分类

| 领域 | 验证范围 | 执行方式 |
| --- | --- | --- |
| AI | [工具、引擎与 Human Harness](test-plan/ai-test.md) | backend |
| Knowledge | [扫描、索引与检索效果](test-plan/knowledge-test.md) | backend |
| Account、Settings、Workbench | 按 PRD 验证[账号](test-plan/account-test.md)、[设置](test-plan/settings-test.md)与[工作台](test-plan/workbench-test.md) | 真实 UI E2E |
| Unit | `tests/case/unit/**` 补足领域计划未覆盖的函数、类和底层逻辑。禁用 Renderer、React、jsdom 和 Electron UI | backend，独立发现 |

Unit 不进领域计划。未落测试文件的临时排查无需登记。

### 1.2 目录结构

- 领域用例放 `tests/case/<domain>/<suite>/<groups...>/<case>.test.ts`，E2E 使用 `.e2e.test.ts`。目录使用 kebab-case。领域计划定义稳定的 suite，下面可按需增加 group。通用基础设施放 `tests/harness/`。
- `tests/fixtures/workspace/` 是统一的只读用户工作区，文件按业务归档。需要用户资料的 AI Backend Live 和工作台 E2E 默认声明整个目录。引擎专项可以选择其中的文件或子目录。空目录、无目录和多目录行为按用例准备。
- `tests/fixtures/settings/` 只存设置页验证固定目录树、文件数量、索引状态或损坏文件所需的独立输入。`skills/` 和 `sqlite/` 分别提供安装包和数据库迁移样本，不随工作区复制。
- Backend 和 E2E 共用复制规则。用例通过 `fixtures` 声明输入，工作区内的路径相对工作区根保持不变。声明空数组时不预置用户文件。每个用例独立复制，多轮任务共用该副本。禁止跟随符号链接或覆盖同名目标。测试后清理副本，原件不参与写入。
- 后端将副本绑定为伙伴的工作目录，E2E 通过应用添加目录。运行程序、数据库、审核备份和日志放在工作区之外。
- 用例独立分配用户数据目录，审核、临时版本与伙伴运行数据随用例清理，模型文件沿用已配置的缓存。
- 仅使用已核对来源的公开文件或合成资料。禁止提交个人及公司内部资料、真实工作区路径、密钥和运行日志。公开真实文档保留发布方原始字节。仅在隔离副本注入异常格式。更新 fixture 直接提交新二进制，禁止引入生成器脚本。

### 1.3 稳定映射模型

用 `domain / suite / groups... / caseId` 关联计划、测试定义、运行过滤与日志。

## 2. 测试用例规则

### 2.1 准入规则

- 新增任何测试文件前，必须先与用户确认目标分类。
- 尚未实现的 case 在计划覆盖边界用“待实现用例：`caseId`”集中声明；门禁仍检查规格和验收归属，不将其计为已实现或已通过。代码落地时移出待实现列表。
- `doc/test-plan/**` 是测试 case 的唯一规格来源；新增、修改或补齐测试 case 时，必须先更新对应测试计划，再修改测试代码。
- `tests/case/<domain>/**` 只能放已登记的测试 case；`tests/case/unit/**` 不进入领域测试计划，但仍必须满足 Unit backend 边界。
- 每个测试 `caseId` 都必须稳定映射到唯一测试定义与唯一日志目录。一个测试文件可以承载多个紧密相关的 case，但 `--case <caseId>` 必须能只执行目标 case。

### 2.2 测试 case 共享字段

测试计划在 case 标题下按顺序写以下字段，每个字段从行首的列表项开始。

| 字段 | 内容 |
| --- | --- |
| 测试类型 | `backend` 或 `e2e`，按需追加 `/ live`、`/ exclusive` 等执行方式 |
| What | 要验证的行为 |
| Why | 要防止的实际风险 |
| How | 输入、前置条件、fixture 与关键执行步骤 |
| Oracle | 必须成立的断言。多组断言可分行，每行保留 `- Oracle：` 前缀 |

Account / Settings / Workbench 每项 PRD 验收必须通过完整 AC 编号登记到具体 case 的 Oracle，或本域计划的人工验收 / 自动化覆盖边界；可使用同需求的 `AC1/AC2` 缩写与明确的闭区间。仅引用需求编号不能代替逐项登记。跨 AI / Unit 的证据须指明实际 case / 文件和覆盖层次。架构校验核对需求与验收编号的归属、重复和缺失，以及验收登记与 case 文件关系。它无法判断行为是否执行或断言是否充分。

改文档后运行 `pnpm doc:check`。它扫描根目录和 `doc/` 维护的 Markdown，核对本地链接、文档标题锚点和示例中的 pnpm 脚本名，再执行 `node scripts/test/validate-test-architecture.mjs` 核对登记。跳过本地生成的工具审计，外链与命令参数需另查。测试 runner 也会先检查登记。用例通过以执行产物为准。

### 2.3 backend 正式 case 规则

- `ai` / `knowledge` 正式 backend 必须打到页面或 IPC 会调用的生产实现（真实 store、真实服务、真实文件、真实工具）。
- 禁止用假 executor、假 store、假 `assert*`、`vi.fn` / `vi.mock` / `vi.spyOn` 顶替被测依赖。
- 纯函数和假对象只属于 `tests/case/unit/**`，不能充当正式计划里的功能 case。
- How 必须写明生产入口。vitest 起不了 Electron `utilityProcess` / Worker 时，允许同一份生产实现 in-process，缺口写进 How，禁止另写假类。
- 新增任何模拟路径必须先说明必要性、取得用户确认，并写入该 case 所在测试计划。

### 2.4 UI E2E 测试规则

- UI E2E 必须通过真实 UI 和产品链路完成被测行为；禁止用 fake、mock、stub 替代被测桌面 UI、生产 Main 服务和本地持久化结果，禁止直接写状态或内部写 IPC 绕过。
- fixture 和 helper 只能准备真实输入、执行用户可见操作、等待结果和收集证据，不能替代产品输出。
- 工作台用例通过 `@` 选中文件后，使用 `sendWorkbenchMessageWithReferences` 追加正文并核对引用。普通的 `sendWorkbenchMessage` 会替换整份草稿。
- Account / Settings / Workbench E2E 默认使用 `serviceMode: real`；仅自动更新、数据库版本恢复等受控状态的 case 可使用 `fixture`，并在对应 `doc/test-plan/**` 说明原因。
- Account 跨端测试的后端及外部服务边界见 [Account 测试计划](test-plan/account-test.md#2-suite-与验证边界)。
- 允许的模拟、种子或受控注入只写在对应 `doc/test-plan/**` case 的 How；新增假数据或模拟路径须先说明必要性、取得用户确认，并写入该 case 所在测试计划。
- observer、只读 IPC 和截图只能收集证据，不能触发被测行为或改变运行结果。
- 产品缺少必要 testability 入口时，应记录缺口，不能改用模拟路径绕过。不为 E2E 增加生产环境变量、故障开关、全局探针或其他生产代码入口；确需修改生产代码时，必须先取得用户确认。

### 2.5 真实模型实验

一次 Live 对应一件用户任务。一个任务可以有多轮请求，轮次、调用次数和重跑次数都不计作新用例。Backend 研究生产 Harness 的实际效果，工作台 E2E 验证真实界面链路。领域分组、前置条件和单独执行的用例见各自测试计划。

1. 从用户目标写题面。除非请求本身要求指定方式，否则不透露工具、引擎、操作顺序或标准答案。验收读取原始资料与实际成品，不向模型发送判定结果。
2. 硬断言核对完成态、关键事实、可回读产物和必要事件。只在测试对象就是工具行为时约束调用。自然语言允许等价表达，不以最终回复替代文件检查。
3. 逐轮留存证据。分别记录任务完成、错误恢复、误改、交付质量、耗时和用量。人工复核原始结果，区分模型失误、工程故障、资料歧义与断言错误。更正判据后重新验证，不改写旧日志。
4. 对比时固定题面、输入、权限和预算，记录代码版本、模型、思考强度及实际运行范围。报告首次成功、重试、未执行与缺失数据。保留题只在常规调优完成后独立运行，若用其结果调优，下一次泛化评估应更换保留题。

## 3. 测试执行闭环

### 3.1 固定顺序

1. 先确认是否新增或调整测试，以及目标分类。
2. 如果是测试用例，先更新对应 `doc/test-plan/**`，再修改 `tests/case/<domain>/**`。
3. 如果是 Unit，放入 `tests/case/unit/**`，保持 backend-only，不更新测试计划。
4. 通过 `scripts/test/workflow.mjs` 执行并产出日志。
5. 先看 `timeline.jsonl`；不足时再看 `runtime-events.jsonl`、`meta.json` 和 `artifacts.json`。
6. 最后基于 raw logs 回流结论，决定是否需要更新测试计划或实现代码。

### 3.2 runner 与常用命令

Backend Live 和 Workbench AI E2E 共用根目录 `.env`。进程中已有的非空值优先。`.env-example` 只提供占位地址和空密钥。

| 连接方式 | 配置 |
| --- | --- |
| 自定义 OpenAI 兼容连接 | `AI_LIVE_PROVIDER=custom` 只声明一次。每次启用一组相邻的 `AI_LIVE_MODEL`、`AI_LIVE_BASE_URL`、`AI_LIVE_API_KEY`，其他组整组注释 |
| 内置服务商 | `AI_LIVE_PROVIDER` 选 deepseek、dashscope、mimo 或 zhipu，未指定时默认 dashscope。填写 `AI_LIVE_KEY_<服务商大写名>`，地址和协议来自产品注册表。模型名留空时用该服务商的默认测试模型 |

`AI_LIVE_EFFORT` 只用于 Backend Live 主模型，留空时不指定。设置 `LANGSMITH_TRACING=false` 可关闭外部追踪，本地日志照常写入。

统一入口默认是 `scripts/test/workflow.mjs`。

runner 的职责：

1. 找到目标测试文件并执行。
2. 落原始日志到 `tests/logs/**`。
3. 在不带 `--type` 时按“普通测试 -> 源码 E2E”顺序执行。
4. Windows E2E 默认使用 `~/.ncurator/e2e`，其他平台使用 `tests/.tmp/e2e`。可通过 `NCURATOR_E2E_TEMP_ROOT` 覆盖。启动前检查目录可创建和删除，清理超过 24 小时未活动的 `ncurator-*` 目录。
5. 按 `--target` 准备并构建源码应用，或校验并安装已构建的正式包；正式包构建与审计遵循 `doc/deploy/release.md`。

runner 不负责：

- 写事实汇总稿。
- 写失败原因分析。
- 写优化建议。

#### 运行目标与隔离

- `source` 构建当前源码并直接启动应用。
- `package` 校验既有 release bundle，安装后运行所选 E2E，不重新构建。macOS 经 Launch Services 打开隔离安装的 `.app`；Windows 经安装器创建的快捷方式启动，保留其目标与起始位置。工作目录由系统入口决定，日志记录实际程序路径、版本与工作目录。
- runner 统一准备 native 依赖、临时应用和知识库缓存；各 case 使用隔离的用户数据与工作区。
- Windows E2E 在测试启动参数中声明桌面鼠标的悬停与精细指针能力，使用真实鼠标事件和产品链路执行；不修改页面样式或业务状态。启动日志只读记录实际识别到的鼠标悬停、精细指针、触点和设备像素比例，其他平台使用原生输入能力。
- Windows 真实目录选择先定位目标应用 PID 的原生对话框，操作系统地址栏控件并等待实际导航路径与目标完全一致后再确认；不依赖全局快捷键焦点，也不把设置地址文本直接视为导航完成。
- 正式包结果记录实际完成的 case、状态、原始日志位置和被验证的安装包身份；仅进程退出成功或用例被跳过不算通过。测试提交、缓存门槛与复测依据见[发布流程](deploy/release.md#22-影响评估)，普通测试命令仍按所选范围运行。
- 功能断言已通过且无页面崩溃时，若 teardown 先记录框架主动终止进程，再观察到 Unix `SIGKILL` 或 Windows `taskkill` 的退出码 1，保留强制退出警告，不记为产品崩溃；无主动终止证据、退出早于清理或功能失败时不能沿用此分类。
- Windows 已知 Inspector 清理退出状态按同一 32 位 NTSTATUS 识别，兼容启动器返回的有符号与无符号表示；仍要求功能断言通过、清理已开始且无页面崩溃。运行中退出或其他状态码不能归为清理警告。

#### 调度与缓存

- macOS 和 Windows 的 `real` E2E 默认在 `~/.ncurator/test-models/` 复用嵌入模型，独立于用户模型、发布工作区和临时目录。沿用模型服务的文件检查与下载锁，缺失时自动准备，下载失败即报错。用例显式指定的 `NCURATOR_MODELS_PATH` 优先，`fixture` 模式不注入模型目录。
- E2E 的 `execution` 只控制调度：默认 `normal`；真实 AI / 服务调用为 `live`；需要桌面焦点或原生对话框为 `exclusive`。原有 Settings 索引 UI case 独立执行，不再作为批量测试的自动前置。
- case 通过 `knowledge: 'none' | 'cached' | 'cold'` 声明知识库需求，默认 `none`；仅需直接读取文件的 Skill / 文档任务不预热知识库。需要真实索引的 case 声明 `cached`，模型安装/损坏、冷启动、线程预算与嵌入专项声明 `cold`。
- 初始工作空间来自固定 fixture。设置专项输入位于 `tests/fixtures/settings/<case>/`，不得将时间/随机值写入预置正文或文件名来制造 cache miss。空目录在隔离根中创建；仅测试行为本身要求新增/修改时才动态写入隔离副本，例如绑定空目录后复制扫描 fixture、UI 编辑保存或外部修改刷新。[WPS 真机用例](test-plan/workbench-test.md#wps-office-reload-on-write-and-revert)为避免与恢复窗口重名，在注册工作区前仅重命名隔离副本。
- `cached` E2E 从 case 的 `fixtures` 声明准备外侧纯计算 seed，不维护第二份文件清单。仓库外持久根默认 `~/.ncurator/test-knowledge-seeds/v3/<platform>-<arch>`，可用 `NCURATOR_TEST_KNOWLEDGE_SEED_ROOT` 显式覆盖；不随发布临时源码清理。源文件、目标实际管线身份、模型字节身份未变且条目完整时，只复制，不再准备或嵌入。
- 缺失或变化的 seed 在测试调度前置阶段的互斥准备锁下使用本次被测 Electron 的真实生产索引路径补齐；等待与准备受 runner 总截止时间约束，不占用单条功能用例的 Vitest 超时预算，也不延长其原有时限。已存在的有效计算结果继续命中。成功条目经完整性校验原子发布，manifest 最后发布；坏文件只保留已成功的结果，不伪造失败文件缓存或完成 manifest。此步骤是输入准备，不属于功能测试通过证据。
- 每个 case 拥有独立 split/vector 副本，不复制 locks、stats、SQLite、LanceDB、权限或会话；case 修改不回写外侧 seed。只有固定外侧 fixture 的准备可以更新 seed。三个相同 fixture 的并发请求先协调一次准备，再各自复制，不启动三份相同冷计算。模型文件位置改变不改变字节身份，业务索引绑定本用例路径和 IDs。
- 解析缓存由文件内容、扩展名、影响解析的名称信息及解析/切分依赖指纹决定；向量缓存由实际嵌入文本序列、模型资产和嵌入依赖指纹决定。构建时自动收集生产入口依赖及相关库版本；Main/Preload 整体构建哈希与日期仅为运行证据，不参与缓存有效性判断。
- 各 case 保留独立工作区、SQLite、LanceDB、job 和权限；只复用纯计算结果，查询向量仍按真实检索计算。日志分别记录解析/向量命中、实际计算量与失效原因；模型初始化、索引写入和资料向量化分别取证。
- backend 普通测试并发上限为 6；`unit/ai/docx-diff.test.ts` 含真实耗时门槛，精确匹配该文件并在普通测试前以 1 worker 独占执行，保留原有 15 秒性能断言与 20 秒测试超时，不与普通或 live 分组并跑；E2E 总并发上限为 3，其中 `live` 上限为 3；`exclusive` 用例串行独占。case 失败后不自动重跑，继续收集其余 case 的结果。
- `--fresh-knowledge-cache` 在准备锁内清空当前平台 seed 的条目与完成清单，强制重新准备；缓存完整性与指纹始终校验，不提供绕过有效性校验的复用方式。source/package 使用各自实际构建携带的索引指纹；没有指纹的旧正式包禁用计算缓存，安全冷跑。

#### 常用命令与参数

完整 non-live backend 可用 `node scripts/test/workflow.mjs --type backend --exclude-group live --backend-evidence <manifest.json>` 续跑。首次运行自动创建目录和清单，已有清单损坏时停止。清单只能用于干净工作树，不能同时缩小用例范围或重复运行。每次先重新核验所有原始报告 SHA-256、原提交文件内容、平台、Node 版本及环境摘要，再按当前完整文件清单计算覆盖；失败、变更、新增或缺失项必须实际执行，后续失败不能回落到旧通过。新执行保存独立 Vitest JSON 报告，清单只追加来源并聚合覆盖，不改写旧结果或把跳过测试记为通过。

产品、依赖、harness 与测试配置内容变化拒绝沿用。仅测试调度入口变更可由影响评估逐路径列明原/新 SHA-256 与理由后认可，禁止通配批准。历史文本报告必须有完整且唯一的 Vitest 汇总、逐文件统计一致、明确原提交及当时干净工作树的可追溯说明；这属于人工溯源，不是报告自动证明源码身份。缺少这些信息时不得导入。测试文件自身的变更只使该文件失效，当前完整覆盖全部满足后才返回成功。

历史运行没有完整环境摘要时必须记录为未采集，不得用当前值补写。只有独立审计确认不依赖缺失环境的文件，才可逐项附原 attempt ID、测试与传递依赖内容哈希、具体审计方法及当前运行环境哈希后沿用；未审计、依赖不明或哈希不匹配均补测。平台、架构及 Node 版本仍须一致，框架、配置和依赖保护不豁免。新报告必须绑定真实进程退出码；成功 JSON 与非零退出、信号终止或未处理错误不形成可复用通过证据。

当前常用命令按域收口如下。

- AI
  - `pnpm test:ai:backend`
  - `pnpm test:ai:non-live`
  - `pnpm test:ai:tool`
  - `pnpm test:ai:engine`
  - `pnpm test:ai:human:mock-llm`
  - `pnpm test:ai:human:live`，按[实验室分组](test-plan/ai-test.md#live-实验室)筛选。
  - `pnpm test:ai:computer-use`，独占执行微信文件传输助手真实发送与回读，单次运行，不随常规 Live 批量执行。
- Knowledge
  - `pnpm test:knowledge:backend`
- Unit
  - `pnpm test:unit`
  - `pnpm test:unit:ai`
  - `pnpm test:terminal`：直接 `vitest` 运行终端相关 unit 文件。
- E2E（源码 / 正式包）
  - `pnpm test:e2e:source`：构建当前源码并运行常规全量 E2E；独立执行范围见本节。
  - `pnpm test:e2e:package --bundle <release-bundle.json>`：校验并安装已经构建的正式包，再对安装后的可执行程序运行所选正式 E2E。安装落在本机 `NCurator-E2E` 目录；Windows 可能覆盖本机已安装的正式包。测完删除 E2E 安装目录及指向它的入口。
- Settings
  - `pnpm test:settings:e2e`
- Workbench
  - `pnpm test:workbench:e2e`
  - `pnpm test:workbench:computer-use`，独占执行系统编辑器的授权和停止测试，可用 `--case` 在标准 runner 中单独选择一条。常规批量回归排除该组。
  - `pnpm test:workbench:provider-matrix`：独立执行全内置服务商与免费模型连通性冒烟。
- 更新
  - `pnpm test:update:backend`、`pnpm test:update:e2e`
  - `pnpm test:update:real:win`：Windows 真实覆盖升级测试，独立脚本，不属于 runner。

runner 支持的过滤参数：

- `--domain`
- `--type`
- `--suite`
- `--group`，可重复传入
- `--exclude-group`，可重复传入
- `--case`
- `--runs`
- `--target`，取值为 `source` 或 `package`，默认 `source`。
- backend 和 E2E 按完整 caseId 匹配，Unit 按测试文件名去掉 `.test.ts` 匹配。多个 `--case` 必须全部命中当前范围，任一漏选即报错。
- `--bundle`，正式包 E2E 必填，指向已构建候选包的 `release-bundle-*.json`。
- `--fresh-knowledge-cache`，清理当前平台的索引计算缓存，强制从零验证完整索引。
- `--result`，正式包回归的结果输出路径。
- `--help`（或 `-h`），打印 runner 用法后直接退出；传入未识别的参数会立即报错并退出（退出码 2），防止未知参数被静默忽略而误触发全量执行。

### 3.3 读取与分析 raw logs

- 默认先读取目标 run 的 `timeline.jsonl`，理解语义步骤、断言事实和失败位置。
- 如果 `timeline.jsonl` 仍不足以解释结果，再继续读取 `runtime-events.jsonl` 与关键附件。
- 压缩切点先看 `runtime-events.jsonl` 的 `context_compaction_*` 字段；prompt 原文看 `llm-io.jsonl`；伙伴 bookmark 看可选 `artifacts/message-log-annotations.json`。
- 必要时回看 `meta.json` 与 `artifacts.json`，确认 run 摘要、统计值和附件索引。
- 所有分析结论都必须可回溯到 raw logs 与 artifacts，不得脱离证据做推断。

## 4. runner 与原始产物契约

### 4.1 run 目录

每个 run 固定目录：

```text
tests/logs/<domain>/<suite>/<groups...>/<caseId>/<runId>/
  meta.json
  timeline.jsonl
  runtime-events.jsonl
  llm-io.jsonl
  artifacts.json
  cache-summary.json
  seed-manifest.json
  artifacts/
```

固定原始文件：

- `meta.json`
  - 单次 run 的摘要索引。
  - 用来回答“本次 run 是谁、结果是什么、统计值是什么”。
- `timeline.jsonl`
  - 单次 run 的事实事件流。
  - 用来回答“本次 run 按顺序发生了什么”。
  - `data` 只放按需原始观测值；压缩等长文本回看 `llm-io.jsonl`，不要把整段 prompt 再拷进 assertion `data`。
- `runtime-events.jsonl`
  - 单次 run 的完整运行时原始事件流。
  - 用来回答“底层 runtime 真实发出了哪些事件”。
  - 压缩切点以 `context_compaction_started` / `completed` 上的 `throughSeq`、`firstKeptSeq`、`historyFloorSeq`、`historyFloorKind`、`isSplitTurn`、`foldedCount`、`tailCount` 为准。
- `llm-io.jsonl`
  - 发给模型的 conversation / system / usage / requestWire。
  - backend 始终写入；e2e 由 observer 桥接生产 `recordLlmIo` 写入 `llm-io.jsonl`（无 LLM 调用时为空文件）。
- `artifacts.json`
  - 单次 run 的附件索引。
  - 用来回答“本次 run 产生了哪些可回看的附件”。
- `artifacts/`
  - 可选目录。
  - 只有确实生成 trace、截图、HTML 诊断页、可选 human bookmark 快照等实体附件时才创建。
- `cache-summary.json`
  - 本次 run 的知识库/向量缓存摘要。
- `seed-manifest.json`
  - 本次 run 的 fixture seed 清单。

目录与命名规则：

- `<domain>/<suite>/<groups...>`
  - 目录层级体现业务域与 suite 树。
  - runner 通过目录过滤测试范围。
- `<caseId>`
  - 对应用例稳定标识。
  - 以用例声明为准，不含文件后缀。同文件的多个用例各自记录日志。
- `<runId>`
  - 单次执行唯一标识。
  - E2E 格式为 `YYYYMMDD-HHmmss-SSS`；backend 在该时间戳后追加 8 位 UUID 前缀，以隔离并发运行。
- backend 正式 case 运行开始后，runner 应尽快创建对应 run 目录，并对 `timeline.jsonl / runtime-events.jsonl / llm-io.jsonl` 采用渐进式落盘；不得要求等到 run 结束后才首次出现日志目录。
- backend raw logs 的完整记录以磁盘上的 JSONL 文件为唯一真相源；测试进程内允许不再长期保留这些日志的全量副本。

### 4.2 `meta.json`

固定字段：

- `schemaVersion`
- `runId`
- `caseId`
- `scope`
- `status`
- `startedAt`
- `finishedAt`
- `stats`
- `runtime`

关键约束：

- `schemaVersion` 固定值为 `5`。
- `scope` 格式为 `<domain>/<suite>/<groups...>`，不包含 `caseId`。
- `status` 当前值域是 `passed` / `failed`。
- backend run 在执行中允许临时写出 `running`；正式结束后必须收口为 `passed` 或 `failed`。
- `stats` 当前固定字段：
  - `durationMs`
  - `steps`
  - `assertions`
  - `errors`
  - `artifacts`
- `runtime` 当前固定字段：
  - `driver`
  - `target`
  - `modelName`
- `meta.json` 顶层只保留上述固定字段。
- 如果测试需要保留 fixture 依赖信息，应写在 `timeline.jsonl` 的 `run/start` 事件 `data` 中。
- 为降低长 live run 的内存压力，`stats` 可以来自运行中计数器或基于磁盘日志的回读统计；不要求依赖内存里的全量 timeline 副本。

### 4.3 `timeline.jsonl`

固定字段：

- `ts`
- `type`
- `name`
- `status`
- `id`
- `message`
- `data`

字段规则：

- `type` 当前值域：
  - `run`
  - `step`
  - `assertion`
  - `artifact`
  - `signal`
  - `error`
- `status` 当前值域：
  - `info`
  - `ok`
  - `failed`
  - `skipped`
- `message` 只写“发生了什么”，不写失败原因、优化建议或能力判断。
- `data` 只放按需原始观测值，不要求统一业务 schema。

约束：

- `timeline.jsonl` 只记录高价值语义事件，不记录底层噪音。
- `signal` 用于记录可观察到的外部信号，例如路由变化、IPC 调用、AI 事件。
- 当失败事件存在明确证据时，优先把证据放进 `data` 或 artifact，不要在 `message` 中写大段解释。
- e2e 下不把所有 Playwright 底层调用逐条倾倒进 timeline；底层重放依赖 `trace.zip`，timeline 只保留语义 step / assertion / signal。
- 不得持久化真实完整凭据；保留足够的脱敏诊断用于排查。具体采集边界由对应测试计划定义，普通测试默认日志不变。
- `run` 之外的业务状态不要塞进 `timeline.status`。
  - 例如 `blocked`、`completed`、`cancelled` 应保留在 `runtime-events.jsonl` 或写进 `data`。

### 4.4 `runtime-events.jsonl`

- 文件内容是逐行原始运行时事件 JSON，不包额外 wrapper，不做 schema 投影。
- 范围固定为完整 runtime 原始事件流。
- 普通测试与 e2e 的采集路径可以不同，但最终落盘契约必须一致。
- `runtime-events.jsonl` 始终写出；如果本次 run 没有 runtime 事件，则写空文件。E2E observer 为每条事件分配独立标识，重复采集按该标识去重；同毫秒的并行事件或流式片段均保留。
- 当 `Oracle`、断言 `data` 或 `timeline.jsonl` 仍不足以解释失败原因时，必须继续回看 `runtime-events.jsonl`。

### 4.5 `artifacts.json`

固定字段：

- 顶层：
  - `schemaVersion`
  - `items`
- `items` 每项固定字段：
  - `id`
  - `kind`
  - `path`
  - `refs`
  - `fileName`（可选）
  - `capability`（可选）

关键约束：

- `schemaVersion` 固定值为 `5`。
- `kind` 当前值域：
  - `trace`
  - `screenshot`
  - `video`
  - `playwright-report`
  - `jsonl`
  - `other`
- `path` 是相对当前 run 根目录的稳定路径。
- `refs` 当前支持：
  - `stepId`
  - `assertionId`
- `artifacts.json` 必须始终写出，即使 `items` 为空数组。
- `artifacts/` 目录只有在确实存在实体附件文件时才创建。
- Backend 在收到 `file_artifact` 事件时按附件 ID 保存当时的文件，收尾只索引已保存的副本。同一路径的后续编辑、删除和回退不改变先前附件。
- human live 可按 case 选择写出 `artifacts/message-log-annotations.json`（`kind=other`）：只含 `compaction_checkpoint` 的 seq、`throughSeq`、`compactBlockId` 与摘要长度，不含摘要全文。默认关闭。

### 4.6 不同测试类型的统一约束

- 普通测试与 e2e 共用同一份 `meta.json` / `timeline.jsonl` / `runtime-events.jsonl` / `artifacts.json` 基础契约。
- 两类测试的差异只体现在：
  - `meta.runtime.driver`
  - `meta.runtime.target`
  - `artifacts.json.items[].kind`
  - `runtime-events.jsonl` 的采集路径
  - `timeline.jsonl` 中出现的语义事件名与信号类型

### 4.7 e2e 默认附件策略

- 成功 run：
  - 始终保留 Playwright trace。
  - 只有测试或 runtime 显式要求保留的关键截图才写入。
  - 默认不生成 Playwright HTML 诊断页。
- 失败 run：
  - 始终保留 Playwright trace。
  - 始终生成失败截图，并通过 `refs.assertionId` 或 `refs.stepId` 绑定。
  - 生成位于 `artifacts/playwright/report/index.html` 的 HTML 诊断页。
- 默认不保留 video。
