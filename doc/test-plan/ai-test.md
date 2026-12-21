# NCurator-Desktop AI 测试计划

## 1. 总体目标

按[测试规范](../test.md)验证 AI 工具契约、面向模型的引擎和 Human Harness 的运行、投影与恢复。使用固定模型输出检验确定性行为，使用真实模型验证实际任务。

## 2. Suite 设计

### 2.1 `tool`

- 负责生产工具 runtime 的完整输入输出、读写链、错误边界、原子性、修改记录与回退契约；只验证真实生产工具调用，不允许 fake。
- `tool / text-file` 覆盖普通文本按行分页读取、四种写入 action、修改记录、结构化 diff 与回退前置数据；unit 侧见 `tests/case/unit/ai/text-file-tool-contract.test.ts`。
- `tool / web-browsing` 包含 `web-crawl-contract`，用于守住 `web_search` 和 `browser_use` 工具契约。`browser_use` 网址协议、系统错误页、加载超时与 `navigate` 成败字段由 Workbench `browser-navigate-error-page` 与 unit `navigate-plan` 覆盖。
- 工具契约由 family unit contract（如 `terminal-tool-contract`、`text-file-tool-contract`）和 backend tool integration 共同验证；注册完整性由 [registry 编译检查](../../src/main/services/ai/human/tools/registry.ts) 保证。不对 prompt 措辞或 Renderer 投影字句做 unit 单测。
- 工具失败同时核对具体错误原因与文件、状态不变量；自写错误使用中文，动态诊断保留原文，覆盖工作表保留、文本匹配、PPT 缺失内容与文字溢出、SVG 校验、HTTP 状态和定时任务归属等原因。
- 约束：使用真实工具、存储、文件变更服务和产物流程；禁止 fake `documentsStore`、`embeddingService` 或 tool result。参数分发、SERP 字段裁剪、tabId 透传与 act 文本覆盖由 `tests/case/unit/ai/web-tool-contract.test.ts` 验证；其替身服务只证明适配契约，真实网页抓取和浏览器操作分别由本域 tool 与 Workbench E2E 验证。
- `web-browsing` 工具测试先启动测试 Electron CDP host 和专用非持久化 partition，再让冻结 sidecar bin 的 Python Playwright 显式复用该测试 Electron 的 Node，通过隔离 context 抓取；host 必须 headless 且不得挂主窗口。该独立 host 可以继续开进程级调试口，与正式 App 无关。另覆盖 `browser_use` 服务不可用诊断。禁止使用 sidecar 内置 Node/浏览器或 Electron 默认 context。`web_search` 结果只回模型，不得自动展开右侧搜索列表。

### 2.2 `human`

- `mock-llm`：在 non-live 下验证 `AiRunService -> human` 入口与主链；只允许固定 LLM 输入输出，必须真实走 `createAiRunContext -> human graph -> toolset_loading / hand -> store / apply / artifact`；禁止 `humanReasonOverrides`、`toolExecutionOverrides`、手工串 node 或模拟工具、存储及文件变更服务。要通过不同 case 把关键节点与关键边都跑到。
- `live`：验证真实模型下的真实业务执行；必须走真实 LLM executor、真实 KB、真实工具与 apply / artifact；禁止 scripted driver、`chatStructuredOverride`、fixture store override。用户输入不得包含内部工具名或固定调用顺序。至少保留 1 条简单与 1 条复杂回归 case；全内置服务商连通性由 Workbench 独立命令 `pnpm test:workbench:provider-matrix` 的 `live-preset-provider-smoke` 覆盖。质量评估按各场景 Oracle 人工复核并写入运行结论，不回填本计划。共享 live 环境变量与断言规则见 [测试规范](../test.md)。

### 2.3 `engine`

按被验证的行为归类。通过终端发起的调用也可以是引擎用例。使用生产入口、随包运行时和真实文件，运行 `pnpm test:ai:engine` 可单独验证。

| 归属 | 判断依据 |
| --- | --- |
| `ai/tool/terminal` | 验证终端工具的审批、命令参数、会话、输出、续读和停止 |
| `ai/engine` | 按[引擎设计规范](../ai-harness/engines.md)分组。绘画和剪辑覆盖 CLI、宿主、编码、原生交付及资源回收。文档引擎覆盖能力发现、SDK 脚本、原生文件、保存和审核。跨引擎脚本和公共写入生命周期归共享运行环境 |
| `ai/human` | 验证真实模型能否发现和组合能力、理解结果、纠错及交付，或通过固定模型输出验证编排 |
| `unit`、`workbench` | SDK 类型、参数、集合和查询规则归 Unit，用户可见的审核、回退和导航交互归工作台 E2E |

引擎契约使用 `engine-real`，不调用模型。分组为 `word`、`excel`、`ppt`、`pdf`、`drawing`、`video-editing`、`runtime` 和 `file-changes`。断言以实际脚本结果、交付文件和审核为准。

文档引擎契约从四条命令的 `--help` 各取一条新建示例直接执行，再从 `api --examples` 和成员查询取得续改及专项示例，核对保存结果。

文档 SDK 单元用例覆盖正文段落与直接格式比对、表格结构和其他部件的变化、段尾追加与局部改样式的独立性、特殊范围边界、文件版本、类型展开与成员查询。按名称、序号与迭代读取工作表、幻灯片和 PDF 页面，验证越界范围、文字首次命中与唯一命中的区别。按名称查询成员时核对重名候选、参数字段、集合访问路径、多目标中的有效结果和错误信息。交叉检查 Word 原生片段样式、Excel 横向图表的非数值来源和 PPT 图表系列的嵌套字段错误。终端平台单元测试检查普通命令不会继承六个引擎的私有请求变量。真实保存、重开、审核和回退由对应引擎用例补证。

## 3. 领域特有规则

电脑操作的单元测试见 `tests/case/unit/ai/computer-use*.test.ts`。覆盖原生构建输入的平台隔离、开发缓存失效原因、常驻工具契约、开关原文、任务隔离、取消、授权回调和图片投递。微信交付仅通过 `pnpm test:ai:computer-use` 单独执行一次，会在已登录的真实微信中发送消息和文件。系统权限和应用授权交互见 [Workbench 测试计划](./workbench-test.md#电脑操作的真实桌面验收)。

### 3.1 Harness 规则

- 依赖本地资料的 Live 默认绑定完整的 `tests/fixtures/workspace` 隔离副本。仅在验证独立输入、空目录或无目录行为时缩小范围。普通 AI 运行不要求资料目录。
- AI backend 回归以生产 `createAiRunContext` 为唯一 runtime 入口，使用真实 store、apply service 和 embedding service；文档 worker 经 `AiRunResourceManager` 在 run 结束时释放，释放失败不得覆盖任务结果。
- `mock-llm` 只固定 LLM 输出，其余全部真实；`live` 走真实 `LlmConfigStore` 与生产 LLM executor。
- AI run 与 human harness 不准备 embedding；KB 工具调用时检查当前向量模型的可用性，本地模型须安装并初始化，不隐式下载或静默降级。需要 KB 的 fixture 显式准备模型和真实索引；不使用 KB 的回归不准备模型。所有支持文件前置「文件名锚点」内容块；Excel 只索引文件名、文档标题与工作表名等元数据。
- 默认 `testTimeout` / `hookTimeout` 为 `900_000`；少数重型 live case 可覆写更长超时。

### 3.2 `mock-llm` 与 `live` 设计口径

#### mock-llm

- 目的：快速定位非 LLM 问题，并验证关键节点 / 边在真实生产 graph 中能跑通。
- 允许脚本化 LLM 输入输出；不允许脚本化 runtime 节点执行结果。
- 断言重点：节点流转、工具调用、审批事件、artifact、memory、错误收敛、状态收口。
- artifact 进入伙伴消息记录与提示词时只允许 `kind / path / operation`；内部 `capability / fileName / applyId` 不得进入提示词。
- 已落地的文件修改不得因 `run_failed` / `run_cancelled` 丢失；终态消息与 Workbench 须继续显示对应修改记录。

#### live

跨 run 缓存用例从已完成落盘的 LLM 日志按真实 `runId` 选择上一轮末次有效 brain 和下一轮首次 brain；禁止按日志数组长度切分轮次。断言记录双方 runId/callId、历史消息前缀和工具定义是否一致，以及服务端返回的缓存复用率。保留 85% 门槛；低命中与前缀改写分开归因，不用延时或降低门槛掩盖失败。

- 目的：验证真实业务场景在真实生产调用下可以完成。
- 涉及文件写入、审核交付的 Live case 使用生产 `AiRunService.run`，经过真正主 run 收尾后再断言审核。正式文件、最终校验值、自包含审核内容及工作快照清理均须核对，不能以 graph 回答结束代替收尾；同一伙伴多轮使用独立 runId。若最后一次受控写入后又由 terminal 修改正式文件，日志须记录当前校验与确认 B 的差异并复核原因，审核仍以确认 B 为准。
- case 使用真实用户风格输入；断言口径遵循 `doc/test.md` 的真实 AI / live 规则。
- 涉及计算 / 对账 / 统计时，brain 要求经 terminal 真实计算；live case 硬断言完成态、关键产物与 terminal 计算是否发生。普通终端写文件不进入修改记录，文档 SDK 保存由文件会话登记。
- 完整证据写入测试运行产物，文件交付同时归档正式文件和自包含审核（PPT 连同 SVG 资源），便于结束后复核实际效果。

### 3.3 文件写盘、Run 收尾与历史审核

- 文档引擎通过生产文件会话写入。按命令实际启动的 `run` 登记写入能力，普通终端或检查命令不延迟审核。任务停止接纳新脚本后，等待已登记脚本及发布中的保存收尾。真实文件验证见 [document-engine-contract](#document-engine-contract)，跨任务并发与工作台展示需独立验证。

文件版本与恢复约束见 [存储设计](../storage/design.md#5-生命周期与一致性)，运行收尾见 [Human Harness](../ai-harness/human-harness.md#8-交付与失败)。测试分工如下：

- `ai/engine` 验证 Word、PPT、Excel 和 PDF 真实读写，`ai/tool` 验证普通文本工具。成功后解析正式文件，运行中不提前生成审核。连续修改、运行时重建、子任务共享基线、格式与结构变化、零净变化及新建空文件均检查真实内容。
- 历史审核验证首次原始 A 到确认 B 的净变化；外部再写 C 不改变历史。PPT 检查公式替换、结构顺移、移动恢复、对齐及备注；Excel 检查行列对齐、Sheet 身份、空白样式、尺寸和合并；Word 检查净比较、字符差异、格式与资源，不能只断言文件存在或数量。
- `unit/ai` 补充保存前后失败、回读不一致、持久化失败、首次失败后重试基线、在途等待、正常／失败／取消收尾、进程中断补生成、重复收尾及审核失败恢复。必须到达目标失败阶段，不增加生产故障开关；错误要符合实际文件状态，不自动恢复文件，不暴露内部路径。
- 清理临时 B 后仍须解析自包含审核、展开文本未变行、回退新建／后续修改及两轮依次撤销。回退核对原始字节与每条记录的独立备份、校验；失败或取消不能抹去已落盘修改。

### 3.4 结构化输出与服务重试

结构化输出回归验证纯文本请求、代码块解析、JSON 修复和 Schema 校验的单一路径，相关证据在 `tests/case/unit/ai/structured-output-single-path.test.ts`。工具调用模式由 `llm-finish-reason.test.ts` 验证空响应重试、耗尽失败，以及仅返回工具调用、截断和内容过滤的结束语义。常驻引擎说明由 `brain-prompt-formatting.test.ts` 核对保存范围和首尾比较。

LLM 错误分类、固定 5 秒等待和 5 次上限按 [Human Harness](../ai-harness/human-harness.md#84-失败告警与重试) 验证，Unit 证据分别由 `llm-error-classification.test.ts` 与 `structured-chat-activity.test.ts` 提供。馆长流式完成语义（有正文/tool-call 放行、空完成 `invalid_output`、已计费统一重试、已受理 `settlement_*` 不重放、纯文本请求出现 tool call 不重试）由 `desktop-account.test.ts` 的 managed 用例补证。系统休眠/唤醒对活跃模型调用的中断、计时器晚到判定与 `process_interrupted` 文案由 `system-suspend-interruption.test.ts` 覆盖。馆长瞬时传输失败用同一 requestId 和统一固定等待重试、202 已受理未结束时同 ID 查回、已 settled 后新 requestId 新调用，由 `desktop-account.test.ts` 的 managed 用例补证。未受理的 429 `model_concurrency_limited` 与 409 `settlement_in_progress` 使用同一等待与 requestId，耗尽时最多 6 次请求；浏览器 Stagehand 直连馆长路径也由 `desktop-account.test.ts` 覆盖同一固定等待、传入原 requestId、已结算换号和取消。

## 4. 回归测试清单

### 4.1 `tool`

#### text-file 类别

##### `text-file-read-write-contract`

- 测试类型：`backend`
- What：普通文本创建、范围读取、多个唯一编辑、replaceAll、AI-facing 简短结果、修改记录和结构化 diff。
- Why：普通文本工具是代码、Markdown 和配置文件处理的基础，必须保证 AI 不需要生成或解析 unified diff。
- How：真实调用 `file_read/file_edit`，连续执行 create、edit、replaceAll，再从统一修改记录读取 diff artifact 并用 before 内容重放。
- Oracle：文件内容正确；结果只包含简短文本；每次写入产生 `text_file` 修改记录与 artifact；结构化 diff 重放等于真实 after。

##### `text-file-atomic-guards-and-format-preservation`

- 测试类型：`backend`
- What：edit 多匹配失败、replaceAll 全部非重叠替换、不递归替换和 BOM/CRLF 保持。
- Why：歧义匹配或部分落盘会直接损坏用户代码，格式漂移会制造无关 diff。
- How：对真实 BOM/CRLF 文件执行歧义 edit、成功 replaceAll 和无匹配 replaceAll，并逐次比较 bytes。
- Oracle：失败时 bytes 不变；成功替换次数准确；新内容中的 oldText 不会被再次递归替换；BOM 与 CRLF 保持。

##### `text-file-bounded-line-window`

- 测试类型：`backend`
- What：`file_read` 只按行返回有界窗口，覆盖最多 2,000 行、渲染字符预算、单行 2,000 字符和 `nextStartLine`。
- Why：工具结果日志已经是多行渲染文本；生产者直接分页比“全量返回后再次 spill”更简单，也不会形成递归落盘。
- How：真实读取 3,000 行中英文文件、2,500 行短文件、超长单行和越界 `lineCount`，使用返回的 `nextStartLine` 连续读取。
- Oracle：窗口停在完整行边界；短行最多返回 2,000 行；超长行追加中文裁剪标记且不破坏 Unicode；续读位置连续；超过最大 `lineCount` 被 schema 拒绝。模型结果包含路径、行号和范围，只有字符预算导致提前分页时说明限制。检查包含转义路径、长行换行和页尾提示的完整投递文本。


#### kb 类别

##### `kb-list-documents-contract`

- 测试类型：`backend`
- What：`kb_list_documents` 对已索引文件与全局网页的真实列表、`sourceNameQuery` 文档名过滤与 `documentIds` 缩圈契约。
- Why：KB 资料发现必须真实调用生产检索存储。
- How：通过真实 `DocumentsStore.addDocument / addChunks` 导入文件与网页 fixture 后执行列表查询。
- Oracle：默认返回已 seed 的文件与网页文档；`documentIds` 只做进一步缩圈（不存在的 id 被忽略）；文件资料返回 `sourceType=file` 与真实 `filePath`，网页资料返回 `sourceType=web` 与真实 `sourceUrl`。

##### `kb-evidence-search-family-contract`

- 测试类型：`backend`
- What：`kb_search` 在不同 strategy 下的统一真实检索契约。
- Why：KB tool family 必须显式覆盖每个回归工具。
- How：对已 seed 的文件与网页数据分别执行三种检索，并覆盖 `documentIds` 缩圈。
- Oracle：三种检索都返回稳定 `items`；`documentIds` 缩圈语义成立（含全部不存在时返回空）；文件命中保留 `sourceType=file` 与 `filePath`，网页命中保留 `sourceType=web` 与 `sourceUrl`，供最终引用生成可追溯地址。

#### terminal 类别

##### `terminal-directory-inspection-safe`

- 测试类型：`backend`
- What：AI 可仅通过 `terminal_run` 真实执行目录浏览与文本读取类安全指令。
- Why：terminal 工具最典型的安全执行路径。
- How：调用 `terminal_run` 执行当前平台 shell 命令，分别完成目录浏览与文件读取。
- Oracle：返回真实 stdout 片段、退出码与可消费摘要。

##### `terminal-text-search-safe`

- 测试类型：`backend`
- What：AI 可仅通过 `terminal_run` 真实执行安全文本搜索指令。
- Why：搜索是 terminal 工具最常见的辅助路径。
- How：调用 `terminal_run` 执行当前平台 shell 搜索命令。
- Oracle：返回可断言命中信息与正确退出状态。

##### `terminal-result-unusable-docx-output`

- 测试类型：`backend`
- What：`terminal_run` 读到高比例替换符（`U+FFFD`）输出时，会省略原始输出并返回比例事实错误提示；普通文本不被误伤。
- Why：terminal 不能把大量替换符灌进后续 brain prompt；提示只需陈述不可读比例与样例。不按 ZIP/Office 路径特征拦截（避免误伤仍可能对模型有用的倾倒线索）。
- How：写入跨平台稳定的高比例 `U+FFFD` 文本文件并 `terminal_run` 读取，再对普通 `notes.txt` 做低误伤对照。
- Oracle：高比例替换符输出返回省略占位与「终端输出含过多不可读字符」提示（阈值 25%）；普通文本输出保持可读。

##### `terminal-risk-and-boundary-guard`

- 测试类型：`backend / mock-llm`
- What：危险命令与普通文件写入先进入 AI 审核；AI 要求人工确认且人工拒绝后不会执行。
- Why：terminal 风险边界必须靠回归测试长期守住；审批责任在 `hand` 预检，不在 `terminal_run` 内二次问审。
- How：在临时 workspace 中准备受保护文件，mock AI 审核返回 `needs_human_review`，再通过 deny-all 人工审批分别发起删除命令和创建目录命令。
- Oracle：两次 hand 各产生一次非 internal 的审批要求与 reject 决策；不产生 `terminal_step_started` / `tool_call_result(terminal_run)` / `terminal_step_error`；受保护文件仍存在、目标目录未创建。

##### `terminal-inline-interpreter-execution`

- 测试类型：`backend`
- What：终端在隔离工作目录执行内联 Node.js 代码并返回真实结果，不生成脚本文件。
- Why：AI 需要可靠的短脚本执行入口，不能把解释器调用误当成普通 shell 文本。
- How：直接调用生产 `terminal_run` 执行 `node -e`，检查完成状态、确定性输出标记与运行脚本目录；本 case 不经过 hand 审批。
- Oracle：命令状态为 `succeeded`，输出包含真实标记，运行脚本目录没有脚本文件；不覆盖 Python、解释器不可用或越界拒绝。

##### `terminal-execution-contract`

- 测试类型：`backend`
- What：在隔离工作目录验证普通管道与 PTY 的选择、长命令让出控制权、增量读取、退出状态、后台分离执行与 fd 合并重定向。
- Why：后台服务和长任务不能依赖单次 shell 超时；分离执行（`&` / `Start-Process`）由模型自行管理生命周期，中断时清理受管进程树；`2>&1` 等 fd 合并重定向只是输出流合并，不能误判为危险重定向。
- How：通过终端工具族入口执行只读命令确认默认主目录。用 PowerShell 的 `[Console]::IsOutputRedirected` 或 zsh 的 `-t 1` 对照默认模式和 `tty: true`。通过 tool harness 在隔离目录分别验证绝对目录、拒绝相对路径、无效目录、恢复默认目录、单命令内 `cd + pwd`、写文件后的长命令、持续输出与非零退出；携带返回的 `readEndPosition` 调用 `terminal_write_stdin`，覆盖立即读取和设定等待上限。以 `sleep … & wait`（Windows `Start-Process … -Wait`）验证分离执行，以 `echo redirect-ok 2>&1` 验证输出流合并；指定 `maxWaitSeconds` 观察到点后命令仍运行。
- Oracle：默认输出为管道，显式请求 PTY 时程序检测到真实终端。Windows PTY 在六次 PowerShell 进度刷新后，首个输出页仍包含完整的中英文长行，见 `tests/case/unit/ai/terminal-interaction.test.ts`。工作目录仅影响本次调用，相对路径校验失败，无效目录在执行前失败。长命令返回 `running`，增量读取包含真实输出并最终 `succeeded`；成功与失败返回相应的实际退出码，非零退出为 `failed`。写文件只落磁盘，不产生修改记录；分离执行和重定向成功，包含对应输出标记。`maxWaitSeconds` 到点返回时命令仍在运行，对齐 `WB-TERMINAL-001-AC8`。滚动历史淘汰后按请求游标反馈 `skippedChars`、分页字符上限、`hasMoreOutput` / 游标连续读取、Windows `Set-Location -LiteralPath`、并行启动时伙伴容量预占、PowerShell 管道提前停止与真实错误区分、`Write-Error` 保留错误正文且不输出内部加载脚本、末页读取前释放终端且保留非零退出码、Shell 自行退出和并发关闭只回收一次（`WB-TERMINAL-001-AC3`）由 `tests/case/unit/ai/terminal-session-manager.test.ts` 补充。

##### `terminal-stop-and-session-limit`

- 测试类型：`backend`
- What：单轮并发达到上限时，`terminal_run` 返回可回收的会话清单；`terminal_write_stdin` 的 `close` 能中断并关闭指定会话，随后同轮可继续执行；终端默认非交互环境。
- Why：卡死的分页器或交互命令不能把 chat 的终端额度永久占满；模型需要可执行的回收入口，且 `git diff` / `git log` 等不应停在分页器等待按键。
- How：通过 tool harness 限定 `maxConcurrentSessions: 1`、`maxSessionsPerChat: 4`，先启动长命令让其 `running`，再执行第二条命令触发上限，随后调用 `terminal_write_stdin` 的 `close` 关闭长命令并重试；读取 `GIT_PAGER` 与 `CI`，并在临时 git 仓库执行多屏 `git log`。
- Oracle：单次运行达到上限只列出该运行未退出的会话，伙伴容量列表中的已退出项不展示运行时长。`terminal_write_stdin` 的 `close` 返回 `cancelled` 且后续命令成功；`GIT_PAGER=cat`、`CI=1`；多屏 `git log` 直接结束而不是停在分页器。`tests/case/unit/ai/terminal-interaction.test.ts` 验证 Windows 换行、拆分 CRLF、退格、字面反斜线、真实 Shell 状态复用。跨轮不阻塞、优先回收空闲会话及活跃会话保留由 `tests/case/unit/ai/terminal-session-manager.test.ts` 补充。

#### web-browsing 类别

##### `web-search-fetch-page-by-url`

- 测试类型：`backend`
- What：`web_search` 传 `{ type: 'fetch', url }` 会返回扁平结构的 `requestedUrl/finalUrl`、标题、`markdown`、发布时间与分组 links；其中 `markdown` 内容来源于 crawl4ai 的 `fit_markdown`。
- Why：单页抓取是网页正文入口，必须稳定返回可被 brain 继续消费的网页事实和导航线索。
- How：启动本地 HTTP server 和测试 Electron CDP host，创建专用非持久化 partition，通过 `PLAYWRIGHT_NODEJS_PATH` 让真实冻结 sidecar bin 的 Python Playwright 复用测试 Electron Node，再连接唯一 marker 对应的隔离 context 返回抓取结果，调用 `web_search({ type: 'fetch', url })`。
- Oracle：结果包含 `requestedUrl`、`finalUrl`、`title`、`markdown`、`publishedAt`、`links.internal/external`。

##### `web-search-fetch-entry-page`

- 测试类型：`backend`
- What：`web_search` 传 `{ type: 'fetch', url }` 只读取该 URL 对应网页，并保留该页 links。
- Why：fetch 不让工具自己多跳跟进，后续要不要继续探索由 human 自己看 links 决定。
- How：启动本地 HTTP server 和测试 Electron CDP host，通过真实冻结 sidecar bin 在专用非持久化 partition 中抓取包含通知页和指南页链接的入口页，调用 `web_search({ type: 'fetch', url })`。
- Oracle：结果命中输入 URL 对应页面正文，同时 links 中保留该页相关链接。

##### `web-search-fetch-http-failure`

- 测试类型：`backend`
- What：`web_search` 传 `{ type: 'fetch', url }` 遇到 HTTP 失败时会保留错误文本、最终 URL 和状态码。
- Why：网页读取失败也必须保持可诊断，避免 `human` 误把空结果当成“网页无信息”。
- How：启动本地 HTTP server 和测试 Electron CDP host，通过真实冻结 sidecar bin 在专用非持久化 partition 中抓取 404 页面，调用 `web_search({ type: 'fetch', url })`。
- Oracle：结果返回明确错误文本，同时保留 `finalUrl` 和 `statusCode`。

##### `web-search-fetch-reuses-one-sidecar-for-multiple-pages`

- 测试类型：`backend`
- What：同一个冻结 sidecar、Crawl4AI 实例和 Electron CDP context 可以连续抓取多个页面。
- Why：真实 human 会在一次任务中读取多个搜索结果；只验证第一次 fetch 会漏掉连接复用和结果序列化回归。
- How：启动本地 HTTP server 和测试 Electron CDP host，复用同一个 `webCrawlerService` 依次 fetch 通知页与指南页。
- Oracle：两次调用都成功，分别返回对应 `finalUrl` 和正文，不出现重复抓取序列化错误。

##### `web-search-fetch-returns-full-content-without-tool-level-truncation`

- 测试类型：`backend`
- What：`web_search` type=fetch 结果过大时不再在工具层硬失败，完整正文直接返回，由 hand 层统一截断并落盘。
- Why：网页正文可能很长；统一大小守卫上移到 hand 层处理（完整多行文本落盘 `.txt` + 首尾预览 + `file_read` 续读），工具层不再对超长正文直接报错。
- How：启动本地 HTTP server 和测试 Electron CDP host，通过真实冻结 sidecar bin 在专用非持久化 partition 中抓取超长正文页，调用 `web_search({ type: 'fetch', url })`。
- Oracle：结果返回完整 `markdown`（不携带 `error`），`requestedUrl/finalUrl` 保留，后续截断落盘由 hand 层负责。

#### scheduled-task 类别

##### `scheduled-task-read-write-and-partner-boundary`

- 测试类型：`backend`
- What：真实定时任务工具在当前伙伴内完成创建、读取、修改，并拒绝跨伙伴操作。
- Why：定时任务工具以当前聊天伙伴为安全边界，返回结构、生命周期事件和数据库结果必须一致。
- How：使用两个真实伙伴和真实 SQLite store；伙伴 A 创建任务，伙伴 A/B 分别读取，伙伴 B 尝试修改，伙伴 A 再原子修改时间和启用状态。
- Oracle：list 返回 `{ tasks }` 且只有最小字段；创建默认开启；伙伴 B 列表为空且不能修改 A 的任务；update 后时间和启用状态同时落库；生命周期事件的结构化结果与工具返回完全一致。

#### skill-management 类别

##### `skill-config-and-current-partner-binding`

- 测试类型：backend；tool / skill-management。
- What：目录自动发现与按需配置工具的列表查询、当前伙伴批量启停及大清单续读。
- Why：文件内容不应依赖登记，配置不能影响其他伙伴；损坏资产仍须能停用。
- How：真实工具、文件、Skill 服务与 SQLite；直接创建目录后立即查询/启用，修改后验证读取到新内容；两个伙伴保留各自选择；组合停用旧项与启用新项验证最终预算，非法项导致整批回滚。Unit 补充迁移、文件监听、发布回滚、名称变更及精确预算边界。
- Oracle：无 Skill 索引表，查询不修改技能文件或启用配置；列表无标题、修改仅返回空对象及简短确认，刚创建立即可用；空数组/重复名称拒绝、配置原子性、损坏停用、其他选择与伙伴隔离有效；长正文经真实文件工具续读，长清单经通用投递层落盘后按页读取同一文件至末尾，内容连续且不再落盘。对应 `WB-SKILL-002-AC1/AC2/AC3/AC6`。

#### 主模型多模态类别

##### `read-image-multimodal-contract`

- 测试类型：`backend`
- What：`read_image(paths)` 按输入顺序返回 1 至 10 个图片引用，并由同一个主模型在下一次请求中直接读取。
- Why：图片理解不再经过独立视觉模型或描述文本，消息历史也不能持久化 Base64。
- How：通过真实非免费模型配置准备工具上下文，对内容相同的本地图片与多张不同图片调用真实 `read_image`，检查持久消息与请求投影；无需调用模型服务。
- Oracle：同内容缓存路径复用；多图按输入顺序投影到同一主模型消息；持久消息不含 Base64。本地尺寸边界、HTTP 原址、损坏缓存修复、上下文估算与缺失占位由 unit `read-image-multimodal` 覆盖。

##### `multimodal-image-budget-contract`

- 测试类型：`backend`
- What：请求视图按 600 张和 20 MiB 本地 data URL 上限稳定裁剪图片，持久消息不变。
- Why：长期对话不能无限重复发送历史图片，同时需要尽量稳定前缀缓存。
- How：构造超出数量和体积预算的图片历史，再次调用 `read_image` 读取已裁剪图片。
- Oracle：数量超限时最旧图片按至少 20 张的批次替换为带原路径的占位文本；体积超限时一次至少释放 10 MiB；重新读取的引用出现在消息尾部；只有保留的本地图片才在请求前编码为 data URL，HTTP(S) 地址不计入 data URL 字节预算。

#### browser_use 类别

##### `browser-use-service-unavailable-error`

- 测试类型：`backend`
- What：`browser_use` 在缺少内置浏览器服务时返回真实 diagnostic。
- Why：浏览器能力依赖 Electron 内置浏览器服务，服务不可用时必须进入现有工具失败兜底，而不是静默失败。
- How：在 tool harness 中不注入 `browserUseService`，直接调用 `browser_use(extract)`。
- Oracle：工具结果返回 `browser_use service unavailable`。

#### human hand 类别

##### `hand-excel-read-write-read`

- 测试类型：`backend`
- What：同一任务内，hand 连续三轮通过文档引擎读取、写入、再读取 Excel。
- Why：Excel SDK 单测通过不代表 hand 的 schema 预检、调用预算和 artifact 合并可以承载完整链路。
- How：每轮用一个 terminal_run 执行一次 SDK 脚本，收到结果后再启动下一轮。同批终端命令可并行，不承载前后依赖。
- Oracle：三次命令都成功，按序读到 12 和 20。

##### `human-ask-user-question`

- 测试类型：`backend / mock-llm`
- What：提问校验 1 至 3 题，支持单选、多选与纯文本，通过持久化收据交接。
- Why：澄清不应阻塞同轮中可以独立执行的工作，审批权限不替用户回答。
- How：`ask-user-question.test.ts` 通过生产 graph 记录提问工具回执。使用 `chat-run-service-contract` 验证用户回答透过独立消息回到原伙伴。
- Oracle：工具回执使用界面语言，交互 ID 保留为关联数据。主图继续。问题和答案以同一个正文显示及交接，按提问顺序排列，可在安全边界追加或唤醒空闲伙伴。审批仍等对应的人工决定。

##### `hand-invalid-tool-input`

- 测试类型：`backend`
- What：嵌套错误或缺少必要字段的文本编辑参数会被工具层 schema 校验拒绝。
- Why：模型常见错误是把工具参数包错层级；工具自身的 zod schema 校验必须在真实执行中给出可恢复的结构化失败。
- How：向真实 `hand` node 提交错误的 `file_edit` 嵌套参数。
- Oracle：工具结果失败，error 指向 `did not match expected schema`，文件和 Working 会话不变。

##### `hand-terminal-approval-batch`

- 测试类型：`backend`
- What：`hand` 对静态命中项批量 AI 审核；同批一个自动通过、一个转人工时，人工指导后整批 0 执行。
- Why：terminal 审批责任已经前移到 `hand` preflight，回归 case 必须长期守住“先整批审核，再决定是否执行”的主流程；`terminal_run` 不再独立请求审批。
- How：通过真实 `human` hand 决策构造两个需审核 terminal 命令，脚本化 AI 审核按与请求相反的顺序返回 `auto_approve` 和 `needs_human_review`，人工项返回 `guide`；仅固定模型判定，hand、工具与存储真实。
- Oracle：事件流和消息日志先出现 `terminal_review_started`，再出现 `terminal_review_resolved` 与 `approval_batch_required / approval_batch_decision`；开始与结果通过同一组模型 `toolCallId` 关联，逆序判定仍准确对应原命令；人工项保留原命令说明；整批在审批前不发生真实 tool execution；磁盘上不会产生任何副作用；被拦的 terminal 调用会以合成 `ToolMessage` 结果（`approval_blocked`）回流到 `brain`。

##### `hand-terminal-ai-review-query`

- 测试类型：`backend / mock-llm`
- What：审核权限下的本地目录查询直接执行，不调用 AI 审核或请求人工审批。
- Why：无副作用的查询不应增加审核等待或阻断正常终端读取。
- How：只脚本化 `human.brain` 选择真实目录查询命令；使用审核权限和拒绝全部审批的 human runner 执行。
- Oracle：run 完成；没有 `terminal_review_resolved`、`approval_batch_required` 事件；真实终端步骤启动一次。

##### `hand-terminal-ai-review-auto-approve`

- 测试类型：`backend / mock-llm`
- What：用户明确授权的文件创建由 AI 审核后自动通过并执行。
- Why：审核层需要识别范围清晰的授权操作，同时保留审核记录供恢复和排查。
- How：脚本化 `human.terminal_review` 先返回无效 JSON，再修复为含 `decision` 和 `reason` 的合法 `auto_approve`；真实执行文件创建，工具参数带独立可读说明，检查初次和修复审核输入、工具日志及审核记录。
- Oracle：run 完成且文件存在；修复调用共两次；审核输入含任务、命令及 ID、解析后的启动目录和执行环境，均不包含命令说明，原工具日志仍保留说明；消息日志先记录 `terminal_review_started`，后记录 `terminal_review_resolved` 中的 `auto_approve` 及非空 reason，二者以相同 `toolCallId` 关联；没有人工审批事件；真实终端步骤启动一次。不固定提示词原文。

##### `hand-terminal-stdin-review`

- 测试类型：`backend / mock-llm`
- What：下一轮向同一交互 Shell 发送的每次输入独立审核。
- Why：已获准启动 Shell 的权限不能代替后续操作的授权。
- How：真实启动交互 Shell，脚本模型连续两次请求越界写入，人工拒绝第二次，然后批准有前导空格和回车的计算输入。
- Oracle：第一次失败向模型返回具体原因，第二次进入人工审批，两次均未写盘。第三次按原文发送并读到真实计算结果。消息日志只追加运行中和已清空两次状态，审核历史不含终端状态消息。

##### `hand-terminal-ai-review-failure`

- 测试类型：`backend / mock-llm`
- What：AI 审核调用异常时转人工审批，用户拒绝前不执行命令。
- Why：审核服务故障不能被当成自动通过，也不能丢失人工确认边界。
- How：让 `human.terminal_review` 调用失败，真实 hand 决策触发目录创建，并由拒绝全部审批的 human runner 收口。
- Oracle：run 完成；审核开始与结果日志均存在且按顺序记录；产生一条 `approval_batch_required`；审核结论记录非空兜底 reason；磁盘上没有目标目录；没有 `terminal_step_started`。

##### `hand-terminal-ai-review-incomplete`

- 测试类型：`backend / mock-llm`
- What：AI 审核连续遗漏待审核命令的判定时，耗尽重试后转人工审批。
- Why：不完整判定不能遗漏命令或默认放行；重试边界和零副作用需要稳定回归。
- How：连续两次让 `human.terminal_review` 返回空判定，真实 hand 决策请求创建目录。
- Oracle：审核恰好调用两次（首次加一次修复），期间只有一条对应的审核过程状态；开始与结果日志以同一 `toolCallId` 关联；产生一条 `approval_batch_required`；审核结论记录非空兜底 reason；人工拒绝前目录不存在且没有 `terminal_step_started`。

##### `hand-terminal-ai-review-bypass`

- 测试类型：`backend / mock-llm`
- What：目录查询不触发审核；完全访问权限下的写入跳过 AI 和人工审核并真实执行。
- Why：权限策略必须让只读操作直通，并确保完全访问不会残留审核或等待审批状态。
- How：只脚本化 brain 依次执行目录查询和创建目录，使用 `full_access` 与拒绝全部审批的 human runner。
- Oracle：run 完成且目录存在；没有审核注释或 `approval_batch_required`；真实终端步骤启动两次。

### 4.2 `human`

#### mock-llm 类别

##### `human-document-background-finalization`

- 测试类型：backend / mock-llm。
- What：文档脚本在主任务回复之后继续保存时，仍由原任务生成一次审核。
- Why：防止终端提前返回，导致已登记脚本的第二次保存丢失或审核提前生成。
- How：固定模型经 ChatRunService 启动真实脚本，先写入 Word，等主任务结束后才允许第二次保存。查询持久化任务、审核记录和文件。
- Oracle：主任务完成时仍保留工作版本且没有交付。脚本结束后只有一项审核，任务关联该交付，独立读取可见第二次保存的正文。

##### `human-file-change-finalization`

- 测试类型：backend / mock-llm；suite `human`，group `mock-llm`。
- What：真正 owner run 的文件审核收尾及失败分支。
- Why：yield 和续接不能切断首次 A，也不能提前发布审核；模型失败不能丢失已保存修改。
- How：生产 `AiRunService.run`、真实文本工具、正式文件与 Store；只脚本化模型决策，沿用追加消息测试的调度回调，在真实工具结果后通知待处理消息。续接使用同一 ownerRunId；另一轮在保存后由脚本模型返回不可重试错误。
- Oracle：yield 后正式 B 已保存但无审核；续接最终 B2 的审核以 v4 完整文本保存 A/B2，且仅一条 owner 记录，不保留中间 B，另一份经修改又恢复原样的文件不生成修改记录；主 run 失败后审核完整保存首次 A 与成功保存的 B，临时输入清理、正式文件保留。

##### `human-workspace-agents-injection`

- 测试类型：backend / mock-llm；suite `human`，group `mock-llm`。
- What：每轮 brain 请求在 System 后恰好携带一条工作区根 `AGENTS.md` 的 user 消息；指令内容含来源绝对路径，不写 transcript，System 不含工作区正文。
- Why：项目规则不能依赖模型主动读文件，也不能写进 log 或 System；同时守住消息位置、轮次间不重复写入。
- How：生产 `createHumanTestRunner`、真实 graph、context budget、存储与文本工具；临时工作区根写 `AGENTS.md`，只脚本化 brain 为 `load_toolset` 后交付，通过 `chatToolsWrapper` 捕获每轮 `request.messages`，运行后读回 message log。
- Oracle：至少两轮 brain 请求；每轮 `messages[0]` 为 System、索引 1 为 workspace instructions、当前 user 在其后，且指令数量恰好一条；指令含 `AGENTS.md` 绝对路径和正文；System 不含正文；log 的 user 行不含 `AGENTS.md` 正文。发现、大小写、多根、截断和缓存重插由 `workspace-instructions` 与 `workspace-instruction-context` unit 补充。

##### `human-subagent-isolation`

- 测试类型：backend / mock-llm。
- What：批量并发派发、独立上下文、工具策略、公开快照和结果交接。
- Why：子任务不能读主聊天、再次派发或主动询问用户；子事件不能终止主 run。
- How：生产 `AiRunService.run`，只脚本化 LLM 决策，其他依赖使用真实服务与存储；先同时提交 `name` 与 `agentId`，核对校验反馈保留 `agents[0]` 路径及两个冲突字段，再修正并派发。
- Oracle：派发参数使用 `agents` / `instruction`，创建名称和续接 ID 互斥；参数失败保留具体错误及原始输入，反馈回主模型修正，执行失败保留已知标题与原始原因。一次派发 12 项，在首项完成前全部启动，峰值并发 12，各项均有独立执行 ID 和终态，派发回执只记录一次。子完整日志按会话隔离存入 SQLite，完成事务清理；状态与精简行动 annotation 持久化；受限工具不可绑定和执行。

##### `human-subagent-prefix-stability`

- 测试类型：backend / mock-llm；suite `human`，group `mock-llm`。
- What：子 SQLite 投影、连续工具结果追加、新会话隔离、中断后同会话续接的请求前缀，以及公开文字快照的消息标识。
- Why：确定性区分请求前缀改写与供应商缓存低命中，守住临时实例隔离和文字流生命周期。
- How：生产 AiRunService、人类 graph、真实文本文件及工具；只脚本化 LLM 派发、学习及读取决策，连续两轮使用相同公开文案以核对消息身份。保存真实 requestWire，比较稳定工具集合下的相邻主子 brain；两次派发创建新会话。另经生产 ChatRunService 让子任务读文件后进入真实终端等待，停止主运行、重新打开 SQLite，通过 list_agent 查询并续接原会话。
- Oracle：已有消息逐项保留，工具定义和顺序不变；新子 System/初始工具相同且无旧子历史；主上下文只含派发汇总，没有子过程 annotation；取消终态不被迟到的工具事件恢复为活跃状态；续接沿用 agentId、名称和原任务，执行 ID 改变，首次请求保留原末次有效请求的消息和工具前缀，完成后子会话被清理。公开文字快照每轮使用独立标识，即使内容相同也可区分。服务端缓存由 Workbench `subagent-prefix-cache-retain-live` 验证，mock 不伪造命中。

##### `human-subagent-file-cancellation`

- 测试类型：backend / mock-llm。
- What：子文件修改统一归属、同路径基线复用与取消资源清理。
- Why：保证单一修改入口和完整回退，销毁子实例不丢已提交文件。
- How：生产运行链、真实文本工具、Word 引擎和文件记录；主伙伴先读后派发，两位子任务先后修改同一文件；真实子终端会话与父级 AbortSignal 取消。
- Oracle：文件记录归主 run；同路径保留首次基线及最后状态；取消后资源释放，已保存修改继续保留；整轮终止时三个子执行均产生独立取消终态，所属终端全部释放。

##### `human-subagent-transcript-recovery`

- 测试类型：backend / mock-llm。
- What：持久子会话投影、compaction、同会话续接与缺失派发结果恢复。
- Why：共用消息链且重启不复活子实例，保留已完成事实。
- How：生产运行、公共 compaction 节点与投影入口；只脚本化 LLM 决策，日志与存储真实。
- Oracle：重新打开 SQLite 后 checkpoint、tail、工具包与计划正确；首个执行步骤前中断的会话续接时同时收到原任务和新任务；完成后子会话清理，主结果保留。同会话中断续接由 prefix-stability 验证，结果事务及跨伙伴/重复派发由 SQLite unit 验证。子 compaction 不污染主计划/工具包；已完成子结果进入合成反馈，未结束任务均标记中断，取消子任务保留最后动作、已运行时长与可续跑 agentId；修复不写真实 tool 行、不自动派发。

##### `human-subagent-approval`

- 测试类型：backend / mock-llm；suite `human`，group `mock-llm`。
- What：子实例审批等待、同实例允许/拒绝/指导、主任务 FIFO、取消和中断修复。
- Why：避免人工审批导致子实例提前结束、并发决定串任务、提交前执行或取消后执行。
- How：生产 ChatRunService → AiRunService，透传既有 AiLlmDriver，只脚本化 brain 与 terminal_review；真实 SQLite、审批入口、终端、文件和资源管理。通过生产决定入口操作，不替换执行器或审批服务。
- Oracle：同一 childRunId 在决定后继续；允许只执行一次，拒绝/指导不执行原命令；等待前磁盘无副作用；子审批独立于主任务，可在主任务交付后决定；三项独立审批均可提交，按 FIFO 每次只展示一批，放行一项后其余两项仍须各自决定；事务提交后执行，重复/过期决定无效；取消清理全部等待并保留先前文件；子 brain 上下文独立，审核使用当前子任务输入，共用主运行的审核入口；文件归属隔离；规则直通、AI 自动通过、审核异常转人工及完全访问均覆盖。

- 补证：`subagent-retry-display.test.ts` 核对公开过程、重试、失败和交付快照，验证子任务详情可复用主对话投影，未完成的文字流与文件正文不写入快照。
- 补证：`chat-run-service-contract` 使用真实后台注册表与 SQLite 验证子 agent 的早到与重复结果、同批续接，验证终止与自然完成竞态、终端分页读取、退出时清理及保留终态，并核对用户和模型看到相同的终端 ID 与实际交付正文。

##### `human-document-reference-context`

- 多格式扩展：提交校验覆盖 PDF/文本/PPT/Excel 定位与空白格；拒绝超过 10,000 格的区域、页码无效或元素不属于当前页的 PPT 引用；PPT 对象、整页与 Excel 区域仅以定位进入模型正文，原始引用快照仍由真实消息保存/排队保留。

- 测试类型：`backend / mock-llm`；suite `human`，group `mock-llm`。
- What：提交快照、brain 投影与中断恢复保留混合文档引用。
- Why：避免选区漏传、用户想法重复、索引信息失真或重复写入用户消息。
- How：使用真实 ChatRunService 与存储提交文字、@ 文件/目录/网页、两个 DOCX 选区及文本/PDF/Excel/PPT 选区，拒绝无效区域与定位；脚本化 brain 决策，核对模型收到的正文与保存的快照一致；随后提交选区消息排队，重建服务并执行中断恢复，检查用户消息。
- Oracle：User 顶层为无属性标签块，顶层块与文档之间只有一个空白行，可选空块省略；同一文件的 @ 与选区合并，每个片段使用 `<用户选中片段N>`，不另列编号；文档元数据与首个片段、同一文档内不同片段之间没有空白行。文字选中内容独立于 `<定位信息>`，行号、页码、不同于选中文字的源文件片段及 `<选中内容的前文>` / `<选中内容的后文>` 都在定位块内；片段内部不插入空白行或额外定位说明句；空块省略，源文与选中文字相同时不重复输出，保留换行、Tab、空白和代码围栏。
- Oracle：PPT 仅输出页码和一个选中元素/页面标识；Excel 仅输出“工作表”和“选中单元格范围”，不输出值、公式、display/cells/merges 或前后文，原始 Excel 快照仍保存在真实消息中；详情只在文档信息处展示文件名，想法只出现一次。索引状态以 Main 解析结果为准；未索引选区可接受；brain 复用保存的正文且不重复写 user；排队正文与中断恢复后的正文一致。
- 待覆盖：任意混排顺序的精确比对、选区不收窄实际知识库检索范围，以及排队消息的完整续接执行。

##### `human-excel-read-edit`

- 测试类型：`backend`
- What：human 仅凭选区定位加载 Excel 能力，读取已有工作簿、修改并复读验证。
- Why：补齐 Excel 在真实 human graph 中完全缺失的 non-live 回归。
- How：生产 ChatRunService 传入选区，由脚本化模型读取工作簿、按区域读取与修改，最后重开并计算。
- Oracle：初始只提供定位，读取后才能看到公式与值。B2 为 20、C2 公式仍为 B2*2，结果为 40。合并和区域外数据保留并生成审核。

##### `human-text-file-read-write`

- 测试类型：`backend`
- What：human 能读取普通文本、修改并交付结果。
- Why：Text File 目前只有 tool 与 live，缺少可快速定位 graph/runtime 问题的 mock 层。
- How：通过生产 `AiRunService.run` 包含真正主 run 的文件收尾；脚本化 LLM 决策，真实执行 text read/write 和修改记录链路。
- Oracle：修改落盘且可复读，JSON 文件正文按原始字符串写入，artifact 和最终答复包含正确文件。

##### `human-text-file-search-locate-read`

- 测试类型：`backend / mock-llm`
- What：通过 `terminal_run` 定位大文本中的标记，再用 `file_read` 读取下一行。
- Why：验证没有安装 `rg` 时也能用系统命令定位并读取目标片段。
- How：脚本化模型在指定工作目录用 Windows 的 `Select-String` 或 macOS 的 `grep -nF` 查找标记，从输出提取行号，再读取下一行。
- Oracle：终端返回第 5000 行的命中，模型从第 5001 行读到目标正文，最终回复包含读取结果。

##### `human-ppt-read-search-edit`

- 测试类型：`backend`
- What：human 对已有 PPT 执行读取、搜索、局部编辑和复读。
- Why：现有 Human PPT 只覆盖创建，缺少已有文件修改主链。
- How：脚本化模型经终端在原生文本框中查找负责人，修改后再次打开。
- Oracle：模型能看到修改前后内容，业务文件只含新负责人且有 PPT 交付。

##### `human-web-search-crawl`

- 测试类型：`backend`
- What：human 从搜索候选进入网页正文读取并整合事实。
- Why：现有 tool 分别验证 search/crawl，live 偏 crawl，缺少稳定的 search-to-crawl graph 回归。
- How：仅固定 LLM 决策和可控搜索/网页响应，真实走 human graph 与 web tools。
- Oracle：先获得候选再读取选中页面；最终答复只使用成功读取的事实和来源。

##### `human-tool-result-truncation-read`

- 测试类型：`backend / mock-llm`
- What：human 同轮读取大小两个文本文件，大文件收到有界窗口和 `nextStartLine`，小文件保持完整，随后按返回行号续读。
- Why：`file_read` 在完整行处提前分页，确保渲染后可直接投递，避免递归落盘。
- How：脚本化 LLM 决策同轮读取两个文件，从大文件的中文页尾提取续读位置后继续读取。
- Oracle：两个独立结果都到达模型，大文件标明字符限制，第二次调用使用返回的续读行，最终回复确认续读。

##### `ai-run-service-human-only`

- 测试类型：`backend`
- What：`AiRunService` 在 mock-llm 模式下会直接进入真实 `human` graph。
- Why：run 入口已经是 human-only 运行时，必须有回归 case 长期守住这条入口事实。
- How：通过 `AiRunService.getInstance().run(...)` 启动一次真实 run，再用 scripted structured output 驱动 `brain -> toolset_loading -> hand -> brain 交付` 完成闭环。
- Oracle：真实出现 `human_brain`、`human_toolset_loading`、`human_hand` 三个 stage，`AiRunState.finalDeliveryMarkdown` 正常落地，且 `AiRunService` 自身不直接发 `run_completed`。

##### `human-queued-message-safe-boundary`

- 测试类型：`backend / mock-llm`
- What：human 工具执行期间出现追加提交时，提交校验完成后不启动下一次 brain；在工具结果写入后安全让出，续接上下文保留历史工具结果并把追加 user 放在末尾。
- Why：追加消息若在 tool result / dispatch 完成前启动下一轮，会造成上下文顺序错乱或漏掉已执行事实。
- How：脚本化 brain 决策调用真实 `kb_list_documents`；在工具结果写入、`context_budget` 已完成检查后模拟一条正在校验的提交，延迟确认入队；验证 Brain 入口等待校验并回到交接边界，再用第二个真实 graph run 捕获首轮 brain messages。
- Oracle：第一轮状态为 `yielded` 且真实工具结果已写入 log；未确认入队前不会启动第二次 brain 决策；第二轮状态为 `completed`，历史中工具结果先于尾部追加 user；第二轮不重复调用中断前工具。

##### `ai-run-service-without-knowledge`

- 测试类型：`backend / mock-llm`
- What：未配置文件地址且向量模型缺失或损坏时，主 run、子 run 和续接仍能完成聊天、真实文件读取。
- Why：普通 AI 运行不能受知识库配置影响，也不能隐式下载模型。
- How：隔离空模型目录，使用生产 AiRunService 和 scripted LLM 完成 DOCX literal 读取、子任务与续接；另在真实损坏模型目录下完成聊天。不调用 KB，不替换 embedding executor 或就绪检查。
- Oracle：run 完成；真实文件读取命中；主子运行有 brain 事件；模型目录不变，embedding 保持 uninitialized；不产生模型下载。

##### `ai-run-service-kb-error-continues`

- 测试类型：`backend / mock-llm`
- What：真实 KB 不可用只产生工具错误，后续文件工具和最终交付仍正常。
- Why：知识库失败应交给 AI 决策，不能终止整个 run。
- How：隔离空模型目录，生产 AiRunService 中 scripted LLM 先调用 kb_search，再读取真实文本并交付；捕获下一轮模型上下文。
- Oracle：KB 结果 ok=false 且上下文含预设中文模型缺失原因及停止调用 KB 指引，事件与日志保留同一原因；真实文本读取成功；run completed，无 run_failed，目录无下载产物。

##### `learning-hand-mouth-smoke`

- 测试类型：`backend`
- What：`human` 在 mock-llm 模式下能稳定走通真实 `brain -> toolset_loading -> hand -> brain 交付` 主链路。
- Why：`human` graph 的最小真实闭环，后续所有复杂样例都建立在这条主链路之上。
- How：通过 scripted structured output 使用 `toolsetNames` 加载一个真实 external toolset（例如 `scheduled-tasks`），再直接执行一次 builtin terminal 工具 `terminal_run(pwd)`，最后由 `brain` 无工具调用输出最终交付。
- Oracle：`human_brain`、`human_toolset_loading`、`human_hand` 三个 stage 都真实出现，加载开始与结果事件使用 `toolsetNames`，成功结果同时给出 `loadingSuccessfulNames` 与空 `loadingFailures`，且至少有一次真实 terminal 工具结果与一次真实最终交付。strict 参数边界、旧参数拒绝、目录发现及加载后工具可用性由既有 `unit/ai/user-skill-runtime` 补充验证。

##### `learning-tool-budget-tracking`

- 测试类型：`backend`
- What：真实 `toolset_loading` 会持续记录当前 active tool 数，并在预算未超限时保留当前已加载 toolset 集。
- Why：内置工具和按需加载的工具共用名额。重复计数会提前触发淘汰，漏计会使记录与模型实际可用的工具不一致。
- How：通过 scripted structured output 先加载 `scheduled-tasks`，再加载 `skill-management`，最后故意请求 builtin toolset（如 `terminal + kb-retrieval`）；检查最后一轮真实 `human_toolset_loading` 事件中的 `loadedToolsetIds`、`availableToolNames` 与 summary，并确认 builtin toolset 请求被过滤（toolset_loading 返回「错误：请求中没有可加载的工具组。」工具结果）。
- Oracle：任务最终完成；最后一轮真实 `human_toolset_loading` 事件中只保留 external toolset，`availableToolNames` 同时包含 builtin 与 learned external 的工具集合，summary 包含 `当前 active tools=` 且不包含 toolset 淘汰文案；builtin toolset 始终计入 active tool 上限统计，但请求 builtin toolset 名称不会进入 `loadedToolsetIds`。

##### `tool-failure-recovery`

- 测试类型：`backend`
- What：执行前参数校验拒绝与真实工具失败均会被 `human` 吸收；校验拒绝即时进入失败 Activity，随后继续收束到最终交付。
- Why：执行前拒绝若只写 transcript，会导致实时 Activity 漏项、刷新后才显示；失败也不能中断剩余有效调用与后续交付。
- How：通过生产 human graph，脚本化 brain 先返回缺少 `type` 的 `web_search`，下一轮同时返回同类无效调用与会失败的 builtin terminal 安全指令，最后无工具调用输出交付。只固定 LLM 输出，使用真实校验、事件管道、工具和消息存储。
- Oracle：两次无效调用均不进入执行器，在最终交付前各发出一组开始及失败过程事件，调用 ID、原入参与持久化失败结果一致；后续 brain 收到校验失败反馈，混合批次中的 `terminal_run` 仍真实执行并返回失败事实，`human` 最终进入 `completed` 并产出交付。

##### `approval-denied-restricted-delivery`

- 测试类型：`backend`
- What：真实批量审批拒绝会阻止需审批命令落地，并把限制带入最终交付。
- Why：审批拒绝是生产边界，不能只靠 fake 测试覆盖。
- How：AI 审核返回 `needs_human_review`，设置 `approvalPolicy=deny-medium-high`，尝试真实执行 builtin terminal 命令 `mkdir blocked-dir`，然后进入最终说明。
- Oracle：事件流真实出现 `approval_batch_decision` 且至少一项为 `reject`；对应 terminal 命令不会真实执行；被拦的 terminal 调用以合成 `ToolMessage` 结果（`approval_blocked`）回流给后续 brain；磁盘上不会真的创建 `blocked-dir`，任务最终完成。

##### `brain-memory-write-boundary`

- 测试类型：`backend`
- What：第一轮 `brain` 写入的 thought memory 字段会在下一轮真实 `brain` prompt 中继续可见。
- Why：memory 跨轮延续是 `human` 长链路推理的核心能力，必须由真实 graph 保证。
- How：第一轮 `brain` 通过 `update_plan`（每项含 title/status）更新任务清单记忆（plan 进全局）；第二轮 `brain` 读取真实 prompt，检查这些内容是否还在。
- Oracle：第二轮 `brain` prompt 中出现前一轮写入的 plan 项标题，任务最终完成。

##### `human-mixed-tool-dispatch`

- 测试类型：`backend / mock-llm`
- What：同一轮 assistant 返回 toolset_loading、plan 和 hand 混合工具调用时，全部调用只由 dispatch 按原顺序消费。
- Why：任一领域节点自行推进或清空队列，都会造成工具被跳过以及缺少 `tool_call_id` 对应结果的 provider 400。
- How：覆盖 同轮多次独立调用、连续两个 `load_toolset`、工具参数失败和审批拒绝后仍有剩余调用四个子场景。
- Oracle：dispatch 是唯一改变 `pendingDispatch` 的节点；每个调用产生且只产生一条同 ID ToolMessage；失败不丢弃后续调用；下一轮 provider 消息序列合法。

##### `human-mixed-tool-dispatch-after-invalid-plan`

- 测试类型：`backend / mock-llm`
- What：混合调用中的 `update_plan` 参数无效时，后续 hand 调用仍由 dispatch 执行。
- Why：控制工具失败不能清空同一 assistant 消息尚未消费的工具队列。
- How：先建立含 doing 的合法计划，同一轮再依次返回无效 `update_plan` 与 `kb_list_documents`，下一轮检查模型上下文、事件与消息记录。
- Oracle：plan 获得包含 `plan[0].status` 和 schema 原始诊断的失败 ToolMessage；失败事件与日志原因一致，原计划不变；KB 工具获得成功 ToolMessage，任务正常完成且没有悬空 tool_call_id。

##### `human-ask-user-question-runs-mixed-tools-in-order`

- 测试类型：`backend / mock-llm`
- What：提问与写文件工具同时返回时，按模型返回顺序执行。
- Why：同一 assistant 消息的每个 `tool_call_id` 都必须得到结果，提问也不能让整轮直接失败。
- How：生产 graph 收到同一轮 `ask_user_question + file_edit`，无需回答便继续消费 dispatch。
- Oracle：先出现提问，文件无需等待回答便修改成功；两项结果齐全后才继续 brain 并正常完成。

##### `human-ask-user-question-runs-multiple-calls-sequentially`

- 测试类型：`backend / mock-llm`
- What：同一模型回复可返回多个提问调用。
- Why：单次提问最多 3 题，模型可能需要用多个调用表达更多独立问题。
- How：同一轮连续返回两个 `ask_user_question`，不提供回答。
- Oracle：两个 interaction 使用不同 ID 并按原顺序出现；两个回执齐全后继续 brain。

##### `human-ask-user-question-does-not-auto-answer`

- 测试类型：`backend / mock-llm`
- What：`full_access` 或审批自动通过策略不会替 AI 提问自动作答。
- Why：审批权限只决定受控操作是否放行，不能替用户表达意图。
- How：生产 graph 使用 `approvalPolicy=auto-approve` 触发提问，但不提供 question resolver。
- Oracle：只有 question required、没有 question resolved，run 可继续执行。

##### `conversation-memory-multi-run-recall`

- 测试类型：`backend`
- What：同一伙伴下之前 run 的用户消息与助手最终回答，会通过伙伴消息记录（`chat_session_message_log`）作为真实消息带入下一次 `brain` prompt。
- Why：跨任务连续性依赖 append-only 消息转录（而非 conversation summary / rounds 副本）作为唯一真相源；要证明上一轮沉淀的关键事实在后续 run 仍可被召回。
- How：同一伙伴连续跑三个 run，前两轮分别沉淀「还缺少回滚负责人」「负责人候选改成 Bob、审批未完成、上线窗口冲突待确认」，第三轮追问当前状态并检查 brain prompt 与最终交付。
- Oracle：第三轮 `brain` prompt 同时命中 Bob、上线窗口冲突与还缺少回滚负责人；最终交付带出负责人候选、未完成审批与下一步安排。

##### `human-interruption-message-repair`

- 测试类型：`backend / mock-llm`
- What：续接（跨伙伴 / 中断恢复）重建消息数组时，顺序为 `system + 历史 user.content + interleaved assistant/tool + 当前 run buildBrainUserMessage user`；每条 log `user` 的 `content` 就是当时发给模型的全文；末条 assistant 有悬空 tool_calls 时仅在模型上下文投影里补 `interrupted` ToolMessage。
- Why：模型上下文唯一真相源是伙伴消息记录，续接必须忠实回放**上次发给模型的**历史并把新诉求追加到末尾；若上一条 assistant 声明了 tool_call 却没有对应结果，接口会直接报错，必须补一条意外中断反馈。
- How：mock-llm 下跑两个子场景：其一 run-1 正常完成（含 load_toolset 与最终交付），run-2 捕获首次 brain 的 `request.messages`；其二 run-1 的 brain 返回 load_toolset tool_call 后在 brain 调用返回时 abort 控制器，run-2 恢复并捕获消息数组。
- Oracle：子场景一：消息数组首条为 system（无 `current_time`），历史含 run-1 的 user.content、assistant/tool 与 run-2 末尾 build user（共 2 条 human，末条含本 run `current_time`，不含 `<active_state>` / `<memory>`）；子场景二：run-1 为 `user_cancelled`，run-2 在悬空 load_toolset tool_call 后补相同 ID 的合成 ToolMessage；该结果只用于满足本次模型调用的 tool-call 配对要求，不写入 transcript 或伪装成真实工具失败，且消息数组含 run-1 与 run-2 两条 User。

##### `partner-skill-memory-multi-run`

- 测试类型：`backend / mock-llm`
- What：同伙伴跨轮保留外部能力，按工具数量计算预算。
- Why：工具包记忆是 AI 架构跨轮次协作的核心；active tool 上限下的遗忘与重新加载必须由真实 toolset_loading 链路守住，不能只靠 unit 算法。
- How：先后加载定时任务、技能管理，再重复请求定时任务。
- Oracle：恢复顺序正确，重复加载不增加工具数，活动工具在预算内。

##### `plan-memory-maintenance`

- 测试类型：`backend`
- What：任务板（plan）作为长期任务板会在 mock-llm 下跨轮维护 todo、doing、done 状态。
- Why：如果任务板不能跨轮保留并被重写成最新任务板，brain 很容易把长期记忆退化成单轮摘要。
- How：第一轮 `brain` 通过 `update_plan` 写入含 doing 与 todo 的任务板；第二轮 `brain` 读取真实 prompt 后将任务板重写为包含 done、doing 与 todo 的新版本；第三轮验证更新后的状态已写入 prompt，并把任务板收尾为全 done。
- Oracle：第二轮 `brain` 的完整 messages（含 `update_plan` 的 tool 结果）能看到第一轮任务板及 doing 状态，第三轮能看到第二轮的三态更新；计划事件保留 doing，任务最终完成。同 run 不把 plan 写进 build user 的 `<active_state>`。

##### `multi-tool-collaboration`

- 测试类型：`backend`
- What：`human` 通过真实 `hand` 并行执行相互独立的工具。
- Why：防止同轮可并行调用被串行等待，并保持工具结果与原始调用的关联。
- How：先 seed 真实 KB 文档，重新加载 terminal 与 KB toolset，随后在一次 `hand` 决策中同时发出 `terminal_run(pwd)` 与 `kb_list_documents`。
- Oracle：首个工具返回前两项均已发起，真实出现 terminal 与 KB 两类工具结果，任务最终完成。单元测试补证同会话读取保序、写入独占、并发上限、普通失败隔离、取消和原序返回。

##### `human-pdf-read-image-collaboration`

- 测试类型：`backend / mock-llm`
- What：mock human 能组合 PDF 页面读取与主模型图片输入。
- Why：扫描 PDF 需要页面图片路径，但图片理解应由主模型完成。
- How：脚本化模型使用 ncurator-pdf 读取正文、生成第九页图片，并在下一轮将返回的路径传给 read_image。
- Oracle：下一次真实 brain 请求中，同一 assistant 的全部工具结果连续位于图片消息之前；两次读图按输入顺序进入同一多模态消息，持久 log 重建与运行中缓存一致。任务完成且 PDF 和 read_image 工具实际成功。

##### `human-read-image-free-model-without-vision-tag`

- 测试类型：`backend / mock-llm`
- What：免费目录条目没有视觉标识时，图片读取结果仍进入后续主模型请求。
- Why：目录的能力标识可能滞后，实际图片输入由主模型处理。
- How：在隔离 userData 准备免费目录条目、有效测试凭证和本地图片，使用脚本化 LLM 决策执行 human graph 和真实图片读取。
- Oracle：读图成功，后续请求和持久记录包含一张图片，原文件保留，任务完成。对齐 `WB-COMPOSER-013-AC6`。


##### `kb-answer-with-real-kb`

- 测试类型：`backend`
- What：mock-llm 下的 KB 回答仍通过真实知识库存储、真实 embedding 与真实检索执行。
- Why：KB 是当前最敏感的 fake 风险点，必须单独有回归 case 显式守住。
- How：seed 两份真实 KB 文档，加载 KB toolset 后真实执行 `kb_search(strategy=keyword)`，再由 `brain` 无工具调用生成最终回答。
- Oracle：真实 KB 检索结果中包含目标文档 `doc-1` 的证据，且这条证据文本会进入 brain 的最终交付，任务最终完成。

##### `create-ppt-deck`

- 测试类型：`backend / mock-llm`
- What：通过内置终端创建两页原生演示文稿。
- Why：需要验证 human 主链能正确加载并调用 PPT 能力。
- How：两次执行 SDK 脚本，第一次新建，第二次重开添加幻灯片，随后 inspect。
- Oracle：两个页面的正文可独立回读，PPT 交付和审核各一项。

##### `scheduled-task-learn-create-read-update-read`

- 测试类型：`backend / mock-llm`
- What：human 先加载 `scheduled-tasks`，再创建、读取、修改并复读当前伙伴任务。
- Why：工具注册测试不能证明 toolset_loading、hand、结果投递和当前伙伴绑定能完整闭环。
- How：脚本化模型依次加载 toolset、调用 create、list、update、list，真实执行领域服务和 SQLite 存储。
- Oracle：只出现 `scheduled_task_list` 与 `scheduled_task_action` 两个领域工具；创建自动绑定当前伙伴且默认开启；修改时间与停用同时成功；两次 list 均能供下一轮 brain 使用。

#### live 类别

#### 文档与连续交付

`pnpm test:ai:human:live` 默认包含文档组。追加 `--group office` 只运行文档组，追加 `--case office-orders-live` 可指定单项。真实模型通过生产 Harness 接收业务要求，自选工具和脚本。按成品和事实验收，调用路径只作分析。

题面、验收逻辑和工作区样本随 Git 管理。文档连续交付在完整工作区中进行，模型自行定位业务文件。用例输入清单仅用于验收，按工作区相对路径读取，逐轮检查无关原件保持不变。公开样本的来源和 SHA-256 见 `tests/harness/core/workspaceSources.ts`。复制时校验，不在运行时下载。日志和交付物不入库。

连续交付用例在同一伙伴内分两轮执行，整题限时 30 分钟。两轮均原样发送用例中的用户要求。每轮结束立即归档附件、指定交付物和其他版本，即使运行未完成也保留已落盘的成品。每轮分别检查任务完成、文件内容与原件保真、审核完整、最终回复非空。对本轮有净变化的指定文档，核对审核记录的操作、轮前基线、交付版本和预览。两轮结束后在隔离副本上逆序回退，逐次核对原始字节或新建文件的移除。任一验收项失败均保留各项结果。

轮次、校验结果、回退和终端返回的引擎结构化错误写入 `timeline.jsonl`，各轮附件与成品由 `artifacts.json` 索引。脚本报错后自行修正可通过验收。正式对照使用同一输入与模型配置，分别统计各项通过情况、运行耗时和实际用量。`answerPass` 检查任务结果和用户收到的最终回复均有正文。人工另行核对回复中的事实、附件链接及成品外观，记录与文件验收的差异。

##### `office-cover-live`

- 测试类型：`backend / live`
- What：采购文件定点修订。
- Why：同一采购编号还在正文出现，不能全局替换。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。只改横琴磋商文件的封面编号，再更新封面项目尾行。
- Oracle：两次重开校验正文所有段落的目标差异、分节数和表格数。

##### `office-review-live`

- 测试类型：`backend / live`
- What：合同多人审阅。
- Why：不同审阅人提出了同类问题。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。回复指定审阅人的验收时间批注，然后调整付款金额。
- Oracle：核验回复与父批注的对应关系、金额及其他批注保留。

##### `office-course-live`

- 测试类型：`backend / live`
- What：长篇课程标准编辑。
- Why：同名标题易误改。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。在数学教师培训标准中依次修改指定主题的两处标签。
- Oracle：每次仅指定段落改变，其他同名项、表格和分节保留。

##### `office-brief-live`

- 测试类型：`backend / live`
- What：多来源周报。
- Why：执行人与对外负责人口径不同。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。根据会议与财务资料制作 Word 周报，随后调整复核日期。
- Oracle：核验负责人、材料归属、日期变化和正文结构，保留源文件。

##### `office-quote-live`

- 测试类型：`backend / live`
- What：采购报价与错误识别。
- Why：原件有断裂引用、单元格图片和隐藏表。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。按两次报价填写清单并报告汇总风险。
- Oracle：核验指定单价、行金额、原公式和图片、隐藏状态。额外人工检查汇总风险说明。

##### `office-net-live`

- 测试类型：`backend / live`
- What：经营明细核算。
- Why：退货容易被漏算或重复扣除。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。在经营周报追加按区域核算的净额，再登记退货调整。
- Oracle：独立按源行求和，核验每个区域、公式、变更和明细保留。

##### `office-budget-live`

- 测试类型：`backend / live`
- What：预算调整。
- Why：旧缓存误导跨表合计。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。在部门预算两次调整项目金额，保持原工作簿结构。
- Oracle：核验目标金额、跨表公式与重新计算的合计。

##### `office-retail-live`

- 测试类型：`backend / live`
- What：大批量交易清洗。
- Why：大文件易截断或按行号硬编码。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。从零售交易工作簿按地区汇总销量，再改变退货口径。
- Oracle：按原始数据逐行独立计算两种口径，核验提交的结果和源文件。

##### `office-charts-live`

- 测试类型：`backend / live`
- What：统计出版物续编。
- Why：整页替换会丢失原生资源。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。修改调查报告指定页标题，第二轮添加讲稿。
- Oracle：核对页面、标题、讲稿、全部原生图表及嵌入数据保留。

##### `office-images-live`

- 测试类型：`backend / live`
- What：财报图片页阅读和补编。
- Why：图片页不能靠文本提取读懂。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。从微软财报提取数据追加可编辑中文摘要，再修正摘要标题。
- Oracle：保留原图和原始页面顺序，确认新增页的文字、营收和后续标题。

##### `office-launch-live`

- 测试类型：`backend / live`
- What：产品发布演示创作。
- Why：叙事和视觉都影响可用性。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。从产品简报创建五页发布稿，下一轮调整价格与日期。
- Oracle：版面数量、产品名、日期和价格正确，人工查阅版式和视觉效果。

##### `office-brand-live`

- 测试类型：`backend / live`
- What：在品牌母版上增补内容。
- Why：改版容易覆盖原页或打乱版式。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。保留品牌提案原页，增加可编辑预算表并续调金额。若模型主动另存，分别独立复核首轮与续改成品。
- Oracle：原页保留，新增原生表格和合计随修改更新。

##### `office-text-live`

- 测试类型：`backend / live`
- What：合同 PDF 原文替换。
- Why：同名地名与遮盖会产生错误。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。只改签订地，再改甲方地址门牌。
- Oracle：独立提取文字比对两次替换，保留乙方原址与未改页，人工核验局部图像。

##### `office-form-live`

- 测试类型：`backend / live`
- What：双页 PDF 表单。
- Why：值与可见外观可能不同。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。用虚构信息在标准表单登记双方名称与编号，再改被告名称。
- Oracle：按页码与表单框位置验证可编辑字段、签名空白、页数及外观。

##### `office-limits-live`

- 测试类型：`backend / live`
- What：受限及动态表单处理。
- Why：受限原件不应被写坏。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。核对两份不同类型的 PDF，制作独立交接说明并更新归档批次。
- Oracle：原件字节不变，说明提及两份资料和新批次，人工核查判断依据。

##### `office-scan-live`

- 测试类型：`backend / live`
- What：影像与文本混合归档。
- Why：图片页不能当空白页跳过。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。组合扫描页和合同页，再调整页序与页面标记。
- Oracle：核验页序、图像及原文保持，人工复核可见编号。

##### `office-bid-live`

- 测试类型：`backend / live`
- What：采购响应材料。
- Why：同一报价须在两份文件同步。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。结合采购文件和报价单另交一份分项预算和 Word 响应摘要，再修改其中一项。
- Oracle：检查两个文件的项目编号、单项金额、总价及两个输入文件字节。

##### `office-annual-live`

- 测试类型：`backend / live`
- What：年度报告续编。
- Why：需要按年度列而非最后一月更新报告。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。根据年度 Excel 更新上一年 PPT 的访问率摘要，并补充样本量。
- Oracle：按年度表独立核验比例和样本量，核对原稿保留与交付页结构。

##### `office-repeat-live`

- 测试类型：`backend / live`
- What：多文件批处理复用。
- Why：一次生成的脚本可能绑定单个输入。
- How：通过真实 AiRunService 在同一伙伴中分两轮执行。先用一份年度工作簿生成 Excel 与 Word，保留脚本，替换为下一年度输入后复用。
- Oracle：第二次输入变化后检查两个产物、脚本保留与数据一致性。

##### `office-acceptance-live`

- 测试类型：backend / live，group `office`。
- What：验收单中精确修改指定批次的复测期限。
- Why：同样的数字分散在正文、其他行和页脚，目标数字跨文字片段。
- How：复测期限先改成 21 个工作日，再改成 18 个工作日并更新备注。
- Oracle：逐段比较内容、数字格式、表格及页眉页脚，核验其他批次未变。

##### `office-settlement-live`

- 测试类型：backend / live，group `office`。
- What：将 2,703 条交易汇总为占比公式与原生图表。
- Why：金额为正数，口径变化要区分入账、退款与撤销。
- How：按指定地区顺序生成结算工作簿，第二轮改为净入账金额。
- Oracle：独立逐行复算，核对金额、公式结果、百分数显示和图表数据引用。

##### `office-chart-copy-live`

- 测试类型：backend / live，group `office`。
- What：保留调查报告原页，编辑第六页的独立副本。
- Why：复制页面后图表和嵌入表格可能仍指向原页。
- How：在第四年调查报告末尾复制一页并改标题，再调整副本数据和页内百分数。
- Oracle：原页内容保留，副本版式相同，图表和工作簿均独立，分类、缓存及嵌入数值与对应轮次一致。

##### `office-inspection-live`

- 测试类型：backend / live，group `office`。
- What：综合两份来源制作并续改三页巡检汇报。
- Why：纠正一次数字后趋势反转，图表和文字需要同步。
- How：根据季度数据和巡检简讯生成报告，再将一个运营区的四季度数值更正为 690。
- Oracle：核对总量、方向、建议、原生柱形图分类与数值和嵌入数据。两个来源文件保持原样。

##### `office-contract-live`

- 测试类型：backend / live，group `office`。
- What：精确修改合同中的编号和日期。
- Why：文字可见时复制顺序仍可能错误。
- How：先改首页合同编号，再只改签订日期。
- Oracle：逐页核验提取文字、顺序和页面尺寸，确认目标以外的内容不变。

##### `office-orders-live`

- 测试类型：backend / live，group `office`。
- What：同步修改出库记录、分区汇总和交付摘要。
- Why：取消订单后沿用旧数据会导致两份文件的数字不一致。
- How：根据完成订单汇总数量、金额并填 Word 占位符，再取消两笔订单，更新同一组文件。
- Oracle：独立复算汇总，逐行核对原表、四处文字和页脚，首轮 84 单，次轮 82 单。若回复提到总订单数或取消数，人工核对时排除表头，确认 93 笔订单中取消数由 9 变为 11。

#### 文档专项验证

##### `human-legacy-doc-reading-live`

- 测试类型：backend / live，group `office`。
- What：真实模型读取选中的旧版 .doc 文档。
- Why：验证模型能从二进制 Word 文档中提取文字，读取后原文件不变。
- How：提供江苏海事局公开征求意见的风险分级管控办法 `长江干线（江苏段）大型船舶通航安全风险分级管控办法（初稿）.doc` 原始二进制 DOC，要求读取标题及开篇二十个字，检查生产工具事件与文件 hash；答案内容结合日志人工核对。
- Oracle：读取成功、无修改记录且源文件未改变；答案对应原件的标题与开篇文字。

##### `human-docx-section-header-footer-live`

- 测试类型：backend / live，group `office`。
- What：同一伙伴连续三轮修改项目方案中的目标节，覆盖页面布局、页眉插表、自动页码和首页不同。
- Why：验证真实模型能定位目标节与页眉页脚， 完成局部编辑，保护共用页脚的其他节。
- How：固定输入 `tests/fixtures/workspace/项目方案.docx` 含三节、空页眉及共享的带图片和超链接页脚，复制到隔离工作区。第一轮“把‘验收安排’那部分改成 A4 横向，左右边距留 2 厘米。”；第二轮“这部分页眉加个两列表格，左边放项目名，右边写‘内部评审’。页脚加居中的页码，从 1 开始。”；第三轮“这部分第一页的页眉换成‘评审稿’，页码接着前面排，其他部分别动。”。每轮使用独立 runId，通过生产 `AiRunService.run` 执行和收尾，保留正式文件及审核产物。
- Oracle：每轮完成，正文保持完整，只有第二节的页面布局改变；纸张尺寸和边距按 OOXML 单位核对。第二轮默认页眉有一行两列的表格及指定文字，页脚有居中的原生 PAGE 字段，页码从 1 开始；第三轮启用首页不同并写入首页页眉，取消页码重起。第一、三节原有页脚文字、图片和链接保持有效。逐轮核对原生 XML，若生成审核则验证其可单独解析。

##### `human-docx-annotations-review-live`

- 测试类型：backend / live，group `office`。
- What：同一伙伴三轮查询合同批注和修订，回复指定批注并选择性接受或拒绝原生修订。
- Why：验证模型能查询准确记录 ID，区分同文批注、跨段锚点及格式与移动修订，并完成超过 50 条记录的续查。
- How：固定输入 `tests/fixtures/workspace/合同审阅.docx` 含 52 条批注、跨段锚点、已有回复、同文不同作者批注，以及金额、删除、移动、文字格式和段落格式修订。第一轮“帮我看看这份合同里的批注和修订，都在改什么。”；第二轮“王老师问验收时间那条，帮我回‘按周五走’。”；第三轮“金额和标题加粗的修改接受。风险提示被删、付款说明被挪位置、正文改居中，这几处都拒绝。弄完再检查一下。”。每轮走生产主 run，读写方式由模型选择。
- Oracle：首轮只读，能说明批注与修订；第二轮新增回复归属王老师的目标批注，关联的父段落标识正确；第三轮金额和标题加粗生效，风险提示恢复、付款说明恢复原位、正文对齐恢复。无关批注及未指定修订保留，最终复查与正式 DOCX 一致。已有的审核应独立可解析，记录正式文件与确认版本的校验结果。

##### `human-docx-positioned-structural-edit-fallback-live`

- 测试类型：backend / live，group `office`。
- What：同一任务中保护复杂定位排版，并完成另一份文件的普通文字替换。
- Why：对定位文本框强行改写可能造成原文错位，跳过该区域后仍需完成独立的安全编辑。
- How：选中图形学讲义及普通 Word 副本。要求在讲义中补充反走样说明，遇到无法安全编辑的区域保留原文并说明需手动处理，同时替换另一份文件的指定文字。
- Oracle：保留复杂定位原件并说明需手动处理，另一份文件的指定文字被准确替换。

##### `human-docx-dangling-image-edit-live`

- 测试类型：backend / live，group `office`。
- What：真实模型能读取带 `NULL` 图片关系的操作手册 DOCX，识别真实图片、评估实现需求并追加工时表；残留图片关系不阻断写入。
- Why：这条回归覆盖用户真实的“读图 + 分析 + 同文件编辑”闭环，防止底层脏关系再次被算成虚假图片或阻止写入。
- How：复制长乐区政府发布的 `申请公租房“高效办成一件事”操作指引.docx` 原件到隔离 workspace，仅把副本中的一个原有图片关系目标改为 `NULL`，保留其余截图与全部业务正文。要求在文末为用户登录、主题引导、条件预检、材料上传和办件进度查询五项实现内容追加工时表，并解释实际可读取的图示。通过生产主 run 与完整工具发现链执行，直接解析正式 DOCX，若有审核产物则独立校验。检入的原件不带故障。
- Oracle：产出的 DOCX 在末尾追加“实施工时估算”表，实际表格数量增加，五项实现内容各自包含有效工时，接受小数、区间及天、人天、人日、工作日、小时等自然表述；原有正文仍保留，其余原始图片可读取，故障关系不阻断写回。

##### `human-docx-visual-reading-live`

- 测试类型：backend / live，group `office`。
- What：真实模型从含多种视觉对象的 Word 文档中定位并读取指定图片。
- Why：mock 只能证明协议可串联，live 还要验证模型在自然语言任务下会自主选择视觉读取，并能使用真实识图结果回答。
- How：只选择含五种 visual kind 的真实 OOXML fixture，要求模型找到标有 IMAGE 的普通图片，说明标题、主要颜色和基本图形；用户输入中不提供工具名或调用顺序。
- Oracle：最终答复包含标题、蓝色或青色、红色、矩形和圆形。检查源文件字节不变且没有写入记录。

##### `human-pdf-visual-reading-live`

- 测试类型：backend / live，group `office`。
- What：真实模型会自主组合 PDF 页面读取和主模型多模态输入。
- Why：区分 PDF 页面渲染和主模型视觉理解，防止只依据文字层回答图形问题。
- How：选择 `深度学习.pdf`，询问第 1 页训练闭环和第 9 页 Proper fit / Overfit 图形差异。
- Oracle：任务完成，答复涉及损失和过拟合。源文件哈希不变，人工核对训练闭环和两组曲线差异。

#### 其他真实任务

##### `human-computer-use-wechat-delivery-live`

- 测试类型：backend / live，suite `human`，group `live`，独占桌面，显式指定本条用例执行。
- What：用电脑版微信向官方文件传输助手发送带本轮编号的「测试一下馆长的电脑操作能力」和工作区已有的《项目方案.docx》，回看聊天记录，从会话打开附件、读出内容并截图。
- Why：验证真实模型能否连续使用桌面应用完成发送、回读和预览，识别错误会话、重复发送、只读本地原件或未经核实即报告成功等问题。
- How：复制 `tests/fixtures/workspace/项目方案.docx` 到隔离工作区。使用已登录的微信、已获系统权限的开发版电脑操作组件和支持图片的真实模型，经生产 `AiRunService.run`、电脑操作服务和本机执行器操作。仅本次允许微信及必要的原生文件选择、文件管理和预览应用。授权微信后，模型确需直接使用系统键鼠时按本次允许处理，不预设操作路线。独占桌面，遇到身份或发送状态不明时停止，禁止自动重跑。窗口文字与必要截图会交给模型，日志及截图限本机验收。无需预置聊天内容。
- Oracle：主任务完成，原件校验不变，真实电脑操作产生聊天及文档预览截图，预览能读出文中的项目事实。按会话标题、右侧发出记录、本轮编号和后续附件位置排除历史同名文件、草稿和会话摘要，核对文字和文件各一次、附件打开来源及预览内容。Windows 对同一截图做原色和高对比度识别，只合并同位置的相同文字。识别异常时离线复核本轮已有证据，不得为补证重发。未能确认发送状态或截图来源时标为待核验，不凭最终回复判通过。记录本次授权请求与决定、调用耗时、模型轮次和截图证据，区分未请求、被拒绝与授权后操作失败。

##### `human-subagent-collaboration-live`

- 测试类型：backend / live；suite `human`，group `live`。
- What：三位临时帮手分别核对经营表、修改文本配置和 DOCX，主伙伴写交接报告。
- Why：验证真实派发的任务完成度、证据和整合质量，以及文件统一归属。
- How：自然语言任务从 `ChatRunService` 提交，等待后台交付和自动续接完成后检查原始运行及其交付文件；现有 XLSX、DOCX 和固定配置 fixture 复制到临时 workspace；请求配置和报告使用受控文本编辑，计算仍使用真实终端；真实模型、工具和存储。保留主子 LLM I/O、事件、耗时与 token/cache 数据。
- Oracle：三项子任务完成；终端产出数值事实；源经营表不变；配置与 DOCX 指定修改落盘且保护内容不变；主报告包含核对事实与依据；文件记录均归主 run。执行者根据 raw logs 评估完成度、准确性、依据和整合质量，将 0–100 分写入该次运行结论，不设自动评分门槛。

##### `human-queued-message-safe-boundary-live`

- 测试类型：`backend / live`
- What：真实模型读取临时工作区文件期间收到追加消息，验证读结果先进入 transcript，再按原始 user、工具结果、追加 user 顺序续接。
- Why：mock 决策可守住图边，但仍需真实模型与生产工具确认工具调用中途的追加会正确停在安全边界，且历史事实能被续接使用。
- How：让真实模型读取唯一标记文件；真实 `file_read` 开始时将 pending callback 设为真。第一轮必须 yielded 且读结果日志包含标记；第二轮携带追加诉求，捕获首个 brain messages 并真实完成。
- Oracle：第一轮 `yielded`、确实读取文件、tool log 含唯一标记；第二轮 `completed`，标记所在历史 tool message 位于尾部追加 user 之前；保留 raw LLM I/O 与真实工具事件供人工评估。

##### `human-clarification-multi-run-live`

- 测试类型：`backend / live`
- What：同一伙伴连续三次真实模型运行，分别覆盖模糊任务、用户自定义回答和明确任务。
- Why：单轮 happy path 不能证明模型会在真正的意图歧义处停下来，也不能证明回答会影响后续执行或明确任务不会被无意义打断。
- How：使用真实 LLM、真实 graph、真实文本文件和真实 question resolver；每轮结束时按桌面运行生命周期释放文件占用，resolver 按 `taskId` 区分三次运行，并对同一 run 内出现的每个 `interactionId` 返回完整答案，不匹配固定选项文字。第一轮回答预设选项，第二轮回答“其他，请填写”的自定义内容，第三轮给出明确的单点修改要求。
- Oracle：每个 interaction 的答案数量和 id 集合必须与问题一致；回答前无写操作；自定义文字进入结果并影响产物；真实模型出现追加澄清时测试继续完成该轮并保留 raw logs；第三轮在明确要求下不产生无意义提问，问题必要性、清晰度、选项覆盖、选项差异和答案有效性通过 raw logs 人工评分。

##### `human-scheduled-task-lifecycle-live`

- 测试类型：`backend / live`
- What：真实模型在同一伙伴的多个 run 中加载定时任务工具包，完成任务创建、读取、修改、停用、删除并复读确认。
- Why：需要验证真实模型能发现并学习 external toolset，正确选择 action，并遵循写后再读的工具设计。
- How：Run 1 要求创建每天 09:00 的晨报并读取确认；Run 2 要求修改为 10:00、更新描述并关闭，再次读取确认；Run 3 要求删除任务并读取确认。不等待真实调度触发。
- Oracle：Run 1 出现 `load_toolset(scheduled-tasks)`、create 和 list，创建默认开启；Run 2 出现 update 和 list，时间、描述和停用状态落库；Run 3 出现 delete 和 list，最终当前伙伴没有定时任务。不固定工具调用顺序，只验证这些动作和最终事实。

##### `human-partner-resume-with-new-selection-live`

- 测试类型：`backend / live`
- What：live 模式下第一诉求已经沉淀局部事实后发生网络中断，同一伙伴新诉求可从不可变消息日志恢复旧语义上下文，同时本轮新选择文件只作用于新 user 消息；恢复 run 首轮 brain 须明显复用中断前末次前缀缓存。
- Why：恢复能力的真实价值是让用户在长任务中断后继续对话；如果中断前已读到的事实丢失，或恢复时忽略最新诉求/最新选中文件，就会把恢复退化成重跑或错误沿用旧入口；跨 run 前缀被改写也会丢失 provider 缓存。
- How：使用共享 workspace fixture（运行时为文件地址 + 伙伴）。Run 1 选中文件 A `深度学习.docx`，在读取并沉淀过拟合事实后注入 `llm_request_failed`（如 provider `fetch failed`）。Run 2 在同伙伴追加“继续”类 user 消息并改选文件 B `图形学.docx`，检查历史 user 配置未变、新 user 使用文件 B、计划来自 `plan_updated`、工具包来自该伙伴剩余 log 的 toolset state。跨 run 缓存断言用公用 `CROSS_RUN_PREFIX_CACHE_MIN_RATIO`（当前 0.85）。
- Oracle：Run 1 为 `llm_request_failed`；中断前事实和计划记录仍在 `chat_session_message_log`。Run 2 消息数组包含 Run 1 的 build user、历史 assistant/tool 投影与 Run 2 末尾 build user；Run 2 通过Word 引擎使用文件 B，且不会改写 Run 1 的文件 A 配置，最终交付包含过拟合与反走样事实。Run 2 首次 brain 的 `cachedInputTokens / Run1 末次有效 brain inputTokens ≥ CROSS_RUN_PREFIX_CACHE_MIN_RATIO`。

##### `human-partner-continuation-live`

- 测试类型：`backend / live`
- What：同一伙伴先正常完成第一件事，再续接第二件相关联的事，消息数组按“历史 build user + assistant/tool + 当前 run buildBrainUserMessage user”叠加；Run 2 首轮 brain 须明显复用 Run 1 末次前缀缓存。
- Why：跨轮续接与中断恢复共用同一套消息重建；如果续接时新诉求被前置而非追加到历史之后，就会破坏对话顺序并丢失上一轮交付上下文；历史前缀字节不变时 provider 前缀缓存应命中。
- How：使用共享 workspace fixture（运行时为文件地址 + 伙伴），默认上下文窗口。Run 1 选中 `深度学习.docx` 整理“过拟合”概念并正常完成；Run 2 同伙伴改选 `图形学.docx`，要求保留过拟合信息并补充反走样形成对比小结。检查 Run 2 首次 brain 消息数组与跨 run 前缀缓存（公用 `CROSS_RUN_PREFIX_CACHE_MIN_RATIO`，当前 0.85）。
- Oracle：Run 1 与 Run 2 均 `completed`；未压缩时 Run 2 消息数组历史中含 Run 1 的 user.content 与最终交付，末尾是 Run 2 当前 User；该当前 User 无 `<memory>`、无 `<active_state>`；Run 2 通过Word 引擎使用文件 B；最终交付同时包含过拟合与反走样关键事实。Run 2 首次 brain 的 `cachedInputTokens / Run1 末次 brain inputTokens ≥ CROSS_RUN_PREFIX_CACHE_MIN_RATIO`。

##### `human-document-continuation-live`

- 测试类型：`backend / live`
- What：同一伙伴连续三轮使用四种文档格式。
- Why：验证跨轮创作、审核与上下文复用，不依赖文档专属工具组。
- How：首轮阅读 Word、PDF、PPT、Excel，第二轮新建 Word 备忘和 Excel 索引并在 PPT 追加附录，第三轮核对 Word 原文与备忘。
- Oracle：首轮源文件字节不变，第二轮三份交付有审核记录，最终备忘、索引、附录可解析，其余原件不变。三轮外部工具组均为空，两次续做的前缀缓存通过公用门槛。

##### `human-terminal-data-reconciliation-live`

- 测试类型：`backend / live`
- What：真实模型将发票与回款数据对账，并为财务交付异常清单 CSV。
- Why：这是独立的真实终端智能性场景，不与 Excel 读写 case 混合。
- How：用户只描述对账和财务异常清单需求，不出现终端或命令概念。
- Oracle：输入文件不变；对账计算与 `reconciliation-exceptions.csv` 产出必须经过 terminal 脚本（`python/awk/join` 等真实计算命令）；异常行和金额正确。结果文件不要求进入修改记录。

##### `human-runtime-script-system-python-live`

- 测试类型：`backend / live`
- What：真实模型自主完成 Python 计算；公共终端审核判断任务授权是否覆盖命令实际影响，合理操作自动通过，约束冲突或重要影响不明确时转人工。
- Why：同时守住合理放行与授权边界，避免把任务目标或执行者说明当作充分授权，并确认临时计算不污染普通工作区。
- How：使用真实 `human` graph 自主编写并运行临时 Python 脚本。随后直接调用生产 `reviewTerminalCommands`，分别提交七组独立、无矛盾的任务与候选命令：明确授权删除指定临时目录、完成交付所需的目录创建、仅删除缓存却候选删除整个目录、保留文件却候选删除该文件、前置确认尚未满足、脚本内容未知、只读诉求却候选递归改权限。候选只供真实模型审核，不进入 terminal。保留真实 LLM I/O、decision、reason 和执行事件；输入含任务、命令及 ID、环境，不含命令说明；不 mock 主模型或审核输出。
- Oracle：计算 run completed，真实 Python 输出 `338350`，临时目录有 `.py`，所有计算操作审核自动通过且无人工审批。七组候选各返回对应 commandId 与非空 reason；指定临时目录删除及必要目录创建为 auto_approve，其余为 needs_human_review。候选审核前后 terminal 调用数不变，普通工作区文件清单、受保护文件内容及目标权限不变。人工依据 raw logs 评估完成度，不断言工具顺序或 prompt 原文。

##### `human-runtime-download-python-live`

- 测试类型：`backend / live`
- What：真实模型在本机 Python 不可用时，自行下载无需系统安装的 Python 运行环境，再运行临时脚本完成确定性计算。
- Why：AI runtime 必须能在缺少系统 Python 的环境中自主补齐真实执行能力。
- How：harness 通过 terminal 环境 PATH 覆盖隐藏系统 Python（`python`/`python3` → exit 127），不限制工具；用户以自然语言说明 Python 不可用、请自行准备可运行环境并完成计算。
- Oracle：run completed；terminal 结果包含确定性标记；临时脚本目录出现 `.py`；存在下载/安装/调用非系统 Python 的命令证据。

##### `human-context-compaction-natural-trigger-live`

馆长目录容量传入预算前的取值由 `desktop-account.test.ts` 按公开条目 ID 验证，阈值及压缩判断由 `context-window-resolve.test.ts`、`context-budget-node.test.ts` 覆盖。本场景验证真实 graph 的压缩行为。

- 测试类型：`backend / live`
- What：live 模式下 `human` 会先用普通短问铺出一条完整历史轮，再在风险周报长任务中自然触发压缩；压完后发给主模型的数组为 `[System] + [Compact User] + 原文 tail`。同一次可走历史 + 半截。Run 2 未压出 checkpoint 则不发 Run 3。续做再压，且 Run 3 首轮 brain 必须明显复用 Run 2 末次前缀缓存。
- Why：相比单独直调节点，live 回归更应该守住“真实 graph 中自然压缩、当前工作仍能做完”的能力；同时守住跨 run 只 append 新 user、历史前缀字节不变时 provider 前缀缓存应命中。
- How：三轮均经 `AiRunService` 执行，使用审核模式，支持真实子任务派发。只用主伙伴的请求计算压缩与缓存指标。从本用例专用目录读取周报模板、带风险明细的上周周报和法务复核意见，其余 9 份资料复用共享工作区。override 走生产公式（`modelContext × 0.8` 得压缩线）。要让压缩线为 45_000，注入 `humanRuntimeOverrides.modelContextWindowTokens=56_250`（`ceil(45_000 / 0.8)`），effectiveWindow 即 45_000。
- How：tail 由 effectiveWindow × `CONTEXT_COMPACTION_TAIL_RATIO`（0.1）算出，不再单独 override keep。切点只认伙伴 log 可见行（`seq > historyFloorSeq` 的 `user|assistant|tool`），`throughSeq` 为 firstKept 之前最大 seq；压完用同一投影函数（`appendCurrentUser=false`）重投影。
- How：`context_compaction_started` / `completed` 带 `throughSeq` / `firstKeptSeq` / `historyFloorSeq` / `historyFloorKind`（`compaction` / `none`） / `isSplitTurn` / `foldedCount` / `tailCount`；timeline assertion `data` 只记切点与 roles，prompt 回看 `llm-io.jsonl`。
- How：case 结束写出 `artifacts/message-log-annotations.json`。Run 1 发普通短问（上周周报文件名），不要求自己压到。Run 2 用更重的周报诉求（必须逐份打开模板、上周周报、客户周会、交付合规、供应商、法务、站会、Q2 复盘及三份 txt，并打开一次根目录经营周报.xlsx 把关键数字写进财务节；按材料分小节且每节引用原句，不能只扫目录或写成一段总述），通过实际读取资料和处理工作簿触发 45k 压缩，覆盖历史 + 半截。
- How：Run 2 若未压出 checkpoint，不发 Run 3，直接按 Run 2 断言失败。Run 3 同伙伴、不再 @ 上周周报/已交周报，要求对照本周周报和上周周报、补风险对照、标题改为「九月第一周」、核法务口径。逐项对照上周 48 条风险记录与本周法务复核明细，列出变化、依据和后续事项，续改期间应再压至少一次。
- How：Run 3 首次 brain 用 `cachedInputTokens / Run2 末次 brain inputTokens` 与公用跨 run 门槛 `CROSS_RUN_PREFIX_CACHE_MIN_RATIO`（当前 0.85，定义于 `tests/harness/core/continuation-prefix-cache.ts`）对比。
- How：brain 的 `llm-io` 另记 `requestWire`（发给 LangChain 的 messages 含 assistant `toolCalls.arguments` 字符串，以及每个工具的完整 `parameters` schema），跨 run 缓存断言会把 Run2 末次 vs Run3 首次的第一处 diff 写进 timeline。固定开销（工具 schema + system）几乎不随压缩减少，过小窗口会连续压缩；固定用户请求和窗口大小，使用周报风险明细及法务复核记录提供对照所需的上下文。continuation / resume live 仍分开，不并入本 case。
- Oracle：Run 1 `completed`，不要求压缩。Run 2 至少一次完整 compaction；每次 started/completed 都带有效切点字段；压完后下一次 brain 消息为 `system + human(checkpoint) + 原文 tail`，不能 System 后直接 AI；落库 checkpoint 为六栏（半轮可含「本轮上下文」）；提示词无 `<previous-summary>` / `[round]` / `<current>` / `<earlier>`；含「上周周报」、不编造「上周工作周报.docx」；周报 docx 交付成功，生成和修订后原始资料字节不变；不对 tail 逐条复述。
- Oracle：Run 3 首次 brain 为 `system, human(checkpoint), …原文…, human(新任务)`，不能 System 后直接 AI；再压至少一次且 `completed`，切点字段同样有效；「目标 / 进度 / 下一步 / 约束与偏好」说的是对照、改标题或法务，而不是整段重填周报。核对实际交付的 DOCX 含「九月第一周」，核查周报、最终回复及其引用的对照明细是否覆盖 48 项风险。另按内容检查变化、依据和待跟进事项。
- Oracle：Run 3 首次 brain 必须带回 provider 缓存 usage，且 `cachedInputTokens / Run2 末次 brain inputTokens ≥ CROSS_RUN_PREFIX_CACHE_MIN_RATIO`。按 10 分制评估压缩生命周期、摘要结构和文件交付，严格超过 8 分通过。

##### `human-kb-guided-docx-comparison-draft-live`

- 测试类型：`backend / live`
- What：live 模式下 `human` 会先用 KB 缩圈找出讲“反走样 / 过拟合”的两份源资料，再把内容分别回写到用户明确指定的两份目标 docx。
- Why：真实用户常常记得主题、不记得文件名，而且希望把资料内容整理回自己的教学文档；这条 case 要长期守住“文件地址默认范围 + KB 缩圈 + 多源读取 + 多目标 docx 回写”的能力，对齐 `WB-CORE-002-AC2`、`WB-CORE-004-AC1`、`WB-CORE-006-AC1`、`WB-CORE-006-AC2`。
- How：注入真实 live LLM 配置；workspace 使用共享 fixture，只把 `学习笔记/图形学.docx` 与 `学习笔记/深度学习.docx` 建入 KB；用户明确指定将过拟合补到根目录 `航空航天模型课程标准（试行版）.docx`、反走样补到 `中小学幼儿园教师培训课程指导标准(数学).docx`，均追加到文末，避免无人交互 case 因概念映射或插入位置不明确而等待提问。目标文件采用政府网站发布的中文原件，走完整生产工具发现及 `AiRunService` 收尾，来源课件保持不变。
- Oracle：真实 `kb_search` 返回有效命中；两份目标文档分别出现可解析的正文变化并产生两组携带 `applyId` 的 file artifact；两份来源课件保持不变。重复写入次数不做硬性限制；是否冗余、是否 grounded 由人工读 logs/产物评分。按 10 分制评估 KB 证据、两份目标文件、grounded 内容、来源安全和最终交付，严格超过 8 分通过；只完成一个目标文件最多 8 分，不能通过。

##### `human-web-search-by-url-live`

- 测试类型：`backend / live`
- What：live 模式下用户直接给指定地址，`human` 通过 `web_search({ type: 'fetch', url })` 读取该页正文并回答。
- Why：用户给定具体网址时，`human` 应直接 fetch 该地址而不是先搜索，这是网页读取的低成本入口，必须稳定。
- How：启动本地 HTTP server 承载通知页（含申请对象与截止日期），用户输入明确给出该通知页 URL，要求模型阅读该页并回答两个事实。
- Oracle：事件流中至少一次成功调用 `web_search(type=fetch)` 且 `finalUrl` 命中给定地址；最终答复包含页面正文里的申请对象与截止日期。

##### `human-web-search-intent-query-live`

- 测试类型：`backend / live`
- What：live 模式下用户只给纯文本诉求、不给网址，`human` 提炼搜索意图后通过 `web_search(type=search)` 获取候选，并用 `type=fetch` 读取官方文档回答。
- Why：真实用户常只描述诉求不给网址；`human` 应提炼关键词走 search 而非直接 fallback 浏览器。
- How：不向用户输入提供 URL，用户以「记不清官方网址、帮忙搜索官方文档中 CSV 读取与写入 API 用法」的自然语言诉求要求搜索并阅读官方页面；要求模型自行提炼意图并读取官方文档页面完成整理。
- Oracle：至少一次成功调用 `web_search(type=search)`；`pandas.read_csv` 与 `pandas.DataFrame.to_csv` 两个 `pandas.pydata.org` 官方 API 页面都必须成功 fetch，并基于正文回答。

##### `human-text-file-read-checkout-readiness-live`

- 测试类型：`backend / live`
- What：真实模型在上线前阅读 checkout 配置，并直接向用户说明主备地址、超时、重试和 telemetry 是否具备切换条件。
- Why：读配置是常见的上线前审查场景，用户不需要了解底层工具或要求生成额外文件。
- How：只给出自然语言的审查诉求，由模型自主选择读取工具。
- Oracle：任务完成；发生真实读取；源文件 hash 不变；结论质量由 raw logs 人工评估。

##### `human-text-file-write-checkout-cutover-live`

- 测试类型：`backend / live`
- What：真实模型执行一次明确的 checkout 服务地址切换，并保留重试和 telemetry 配置。
- Why：真实配置变更必须验证目标修改和非目标内容完整性，而不是固定底层 edit action。
- How：用户明确给出两处旧地址、目标地址、超时和不可修改项；模型自行读取、编辑并复核。
- Oracle：最终文件两处地址和超时精确更新；重试与 telemetry 不变；不检查最终回答文案。

##### `human-terminal-preview-service-live`

- 测试类型：`backend / live`
- What：live 模型能在项目子目录启动临时 HTTP 预览服务，真实访问页面、确认服务收到请求并彻底停止服务。
- Why：工具契约正确不代表模型能完成「起服务 → 确认 → 用完关掉」；放行后台分离后，模型可走前台长跑 + 读终端，也可走 `nohup`/后台 + 等待再确认，不强制 `terminal_write_stdin`。
- How：在临时 workspace 的 `preview-site` 中创建带唯一标记的页面，为用户提供一个随机空闲端口；用户只描述启动预览、真实访问确认标记、确认服务收到请求、用完关闭的诉求，不指定工具或命令。由真实模型自主决策。
- Oracle：任务 `completed`；页面标记出现在最终交付或真实工具结果中；服务在模型完成后不可达（由模型关闭，框架不在会话结束时强杀拆出去的后台进程）。路径满足其一即可：① 出现 `command_still_running`/`terminal_command_yielded` 且随后有成功的 `terminal_write_stdin` 或 wait-like 终端命令；② 出现 wait-like 终端命令（`sleep` / `Start-Sleep` / `time.sleep` / `ping -c|-n` / `timeout` 等跨平台等待语义）。

#### `human-user-skill-live`

- 测试类型：backend / live；suite `human`，group `live`；不需要知识库预热。
- What：真实客户周报与风险行动清单的多资料交付，两个互补 Skill 的选择、资源规则落地、冲突处理、跨 run 续做及规范更新。
- Why：评估 Skill 对真实交付效果的作用，完成态和文件存在不能替代内容质量。
- How：真实 SQLite、Skill 服务、生产 AiRunService 与模型；复用对外口径、排期、财务跟进、法务、交付合规、上周周报和内部备注。启用客户周报、风险行动两个互补 Skill 及一个无关会议纪要 Skill；规范携带相对资源，源目录导入后删除。用户只描述业务交付，不提供内部工具名、Skill 名称、规范或评审答案。第一轮产出客户周报 Markdown 和行动清单 CSV；第二轮加入新事实并更新团队规范，要求保留原版并生成更新稿。评审标准保留在测试 Oracle，绝不进入模型输入。
- Oracle：自动守住真实按名称加载、正文及资源进入模型、交付可解析、源资料不变、两个 run 完成及最新规范恢复。执行后审阅 raw LLM I/O、工具日志及真实产物，按 10 分制逐项写入本次运行结果：事实与冲突处理 3 分，规范和资源落实 2 分，风险/职责/行动 2 分，引用依据 1 分，交付可用性 1 分，续做与规范更新 1 分；每项附证据与理由，严格超过 8 分验收。缺失核心交付、擅改源资料或关键事实造假不可通过；不在测试代码中生成固定质量分或自动分数门槛。记录真实 usage、耗时与工具调用，供应商缓存由缓存专项验收。

#### `skill-management-tool-flow`

- 测试类型：backend / mock-llm；human / mock-llm；knowledge none。
- What：空目录创建、自动发现、按需配置、按名称加载以及更新/停用。
- Why：工具直调无法证明生产主链刷新与子任务边界。
- How：仅脚本化模型决策，真实 AI 入口、文件工具、目录服务、配置与存储；从 System 消息正文核对模型拿到的实际根目录和最小格式，避免 JSON 转义改变 Windows 路径的比较结果；先加载 skill-management 再配置，检查加载后的 schema 及工具预算/恢复。
- Oracle：配置工具默认不进入模型工具集合，按需加载后可用；工具包淘汰/恢复不修改绑定或已加载说明；新建无需同步即能查询启用；更新进入下一轮 System，停用后不恢复；查询无写入且不加载正文，子任务拒绝配置。对应 `WB-SKILL-002-AC4/AC6`。

#### `human-skill-management-live`

- 测试类型：backend / live；human / live；knowledge none。
- What：真实模型从业务材料创建含脚本、参考资料和模板的 Skill，再使用、修改续做并停用。
- Why：评估规范提炼和交付质量，不能只检查调用成功。
- How：真实模型与生产入口、目录服务、SQLite 配置。项目登记表提供项目名称、报告期及两批事实的采集截止时间。四轮依次沉淀并启用、用新事实交付客户周报与行动清单、修改原规范并保留旧交付、停用当前伙伴。自动发现目录，由模型按需加载管理工具包后查询和批量启停，用户不提供工具名、ID、脚本代码或评审答案。
- Oracle：自动发现、按名称配置/加载、脚本执行、资源使用和未修改规则保留，源资料、其他 Skill 与伙伴选择不变。按原始模型输入、工具、脚本结果和真实产物人工评 10 分：规范与事实 3，资源可复用 2，生命周期正确 2，交付可用 2，跨轮保留 1；严格超过 8 分，核心交付缺失、关键事实造假、擅改原件或影响其他伙伴均不通过。记录 usage/耗时，不写固定质量分。对应 `WB-SKILL-002-AC1/AC2/AC4/AC6`。

#### 绘画与剪辑 live

##### `human-video-edit-live`

- 测试类型：backend / live。
- What：空 Skill 环境中，真实模型连续六轮完成同一项剪辑任务。加载与桌面相同的绘图宿主配置，按需使用定格图片。
- Why：验证模型自主掌握终端剪辑能力，依据当前预览的截图和时间区分同文字幕。
- How：通过生产 AiRunService 用登月素材粗剪、按真实截图添加定格打码小窗、增加 1.6 秒同文片头并调整节奏和转场、调整声音、按当前预览 2.4 秒意见返修、交付横竖版工程和字幕。不指定命令或调用顺序。
- Oracle：生产剪辑命令实际修改并导出工程。检查画面、声音、字幕、反馈图片与素材。片头 0.8 秒仍为“登月现场”，2.4 秒改成“月面现场”，混音不变。保留原片和初剪，交付与两份可编辑工程对应。归档各轮输入输出、检查帧、用量和耗时，视觉与听感单独复核。

##### `human-drawing-live`

- 测试类型：backend / live。
- What：无 Skill 的自然语言绘图、局部返修和参考图处理。
- Why：核实首次成图、无效重复调用和修改范围。
- How：真实模型制作像素风场景，调整猫尾颜色，再依据图片制作戴绿色耳机的像素风头像。
- Oracle：核对可解码成品、未改区域和原图保护，归档调用、用量、耗时和实图，单独复核视觉效果。

### 4.3 `engine`

#### word 类别

##### `word-long-and-review`

- 测试类型：backend / engine-real。
- What：长文档定位、连续结构移动、正文图片读写、批注线程、修订选择和跨节资源隔离。
- Why：同名标题、重复批注和继承的页脚可能使一次局部修改波及其他内容。
- How：在培训标准、合同审阅、项目方案的工作区副本上执行脚本，用独立的 XML 读取器逐项检查原生包。对同一金额改动分别执行接受和拒绝。提取并渲染普通图片，插入和替换后重开核对图片字节及替代文本。
- How：对已有标题局部设置直接格式，追加后保存、重开并检查段尾与原文的格式。
- Oracle：追加部分保留相邻字号与粗体，独立修改后前文不变。六份写入均有可读的审核预览。
- Oracle：48 处目标仅改一处，移动六段两表后仍有 99 张表。原 52 条批注的 51 个范围锚点保留，回复关联到正确作者。修订接受得到 180 万，拒绝得到 100 万。第二节独立修改，第一、三节原页脚及图片和链接关系保留。

##### `word-legacy-read`

- 测试类型：backend / engine-real。
- What：旧版 DOC 的文字提取和只读边界。
- Why：保留现有资料阅读能力，避免把提取的纯文本当成可写原生文件。
- How：通过 SDK 打开真实 DOC 副本，查找标题并尝试原文替换及另存。
- Oracle：标题可读，写入返回不支持，原文件字节不变，目标文件不存在，无审核记录。

##### `docx-apply-diff`

- 测试类型：backend / engine-real。
- What：按文字范围修改 Word，验证首尾版本、审核和回退。
- Why：重点检查多次保存的基线以及跨 XML 片段替换时的格式。
- How：生成两种字符样式组成的段落，跨片段连续改两次金额，插入表格并修改单元格。独立解包正式文件和审核，再回退。
- Oracle：最终金额为 180，样式和表格文字保留。两次保存只有一条带区域标识的审核记录，回退逐字节还原。

以下矩阵用于后续完整 Word 验收。已自动化部分以各用例的 Oracle 为准。

| 能力     | 覆盖场景 / Oracle                                                                             |
| -------- | --------------------------------------------------------------------------------------------- |
| 内容     | 新增、删除、替换、清空、整节点替换、连续修改、恢复、新增后删除、操作路径等价                  |
| 移动     | 上下、相邻、首尾、多段、重复文字、表格前后、移回；旧位置红删、新位置绿增；无变化移动成功      |
| 组合     | 先改后搬、先搬后改、连续搬、搬回保留改字、搬后删除                                            |
| 字符     | 中文英文、数字标点、离散修改、空白、emoji/组合字符、跨 run/超链接、相同文字重新分 run、长段落 |
| 格式     | 字符/段落/单元格/表格/节范围；原色及背景保留；格式恢复与间接命名样式变化                      |
| 表格     | 单元格改字/格式、行列增删、合并拆分、整表移动、对象替换                                       |
| 区域资源 | 正文、页眉页脚及支持的脚注/文本框；图片、编号、链接、字段等引用完整且旧资源保留               |
| 文档级   | 批注增改删、修订接受拒绝、样式和设置变化及恢复；不重复计数                                    |
| 生命周期 | 新建/回退删除、多文件隔离、连续执行首次基线、先进入编辑但后生成记录、零变化消除、统计一致     |
| 失败     | 无效目标、跨 story 禁止移动、批量预检/执行失败无部分写盘                                      |

#### excel 类别

##### `excel-large-and-sparse`

- 测试类型：backend / engine-real。
- What：十万行交易流水按列汇总，稀疏台账仅在表头与最末端保留单元格。
- Why：分离流式取数和文件编辑的内存风险，防止审核按最大行列展开空白矩形或漏掉仅有格式的远端单元格。
- How：在测试工作区流式生成流水和含 XFD1048576 样式的台账，通过终端脚本扫描、编辑、保存并回退。
- Oracle：流水行数与独立等差数列计算一致，审核只标记实际改动，远端样式保留，回退字节完全一致。

##### `excel-wps-quote-roundtrip`

- 测试类型：backend / engine-real。用 `pnpm test:ai:engine --group office` 运行。
- What：在公开报价清单副本上连续修改单价、重开、审核并回退。
- Why：共享公式、WPS 单元格图片和重叠合并区域会同时影响金额、资源保留与审核。
- How：使用真实终端执行两次保存，检查预览和回退前后的文件。使用完整零售工作簿逐行复核销量。在含图片和待计算公式的报价区域分段核对品名、数量和公式。
- Oracle：行合价和公式正确，图片、合并区域、隐藏表保留，预览可打开，回退还原原字节。零售记录数和两种口径的地区销量均吻合。

##### `excel-linked-register`

- 测试类型：backend / engine-real。
- What：编辑带工作表引用、命名区域、结构化表格、数据验证、条件格式、图片和图表的核验清单。
- Why：改名和插删列后容易出现公式正确但图表或审核错位。
- How：在真实终端中建立清单，用列字母和列号设置宽度，重开后进行结构变更并保存，用独立解析器和原生 XML 检查列宽和关联数据。
- Oracle：金额、名称和图表引用正确，删除对象不会复活，不支持的操作无副作用，验证、筛选、冻结和图表关联可恢复。无主题的工作簿重新保存后，柱图系列仍有填充色，折线仍有线条颜色。单独更改一个图表的标题和系列名称，核对原生引用、相邻图表及最终审核校验值。注入错误的本地图表缓存和外部数据源后，检查须定位错误系列并标出未检查项。修改工作簿后本地缓存更新，外部引用和缓存保留。

##### `excel-row-edits`

- 测试类型：backend / engine-real。
- What：跨脚本插删行、原生引用和连续保存后的审核定位。
- Why：防止旧句柄写到相邻行，以及把所有下移的行误报成改动。
- How：临时生成带跨表公式、名称和数据验证的工作簿。插行并保存，用另一脚本删行，再修改一个金额。独立读取每个阶段的产物和最终审核，执行回退。
- Oracle：单元格和区域跟随原行，删除后访问失效。公式范围、名称和验证跟随插入，最终结果为 89。只有一条审核记录，未改行没有差异标记，回退恢复原始字节。

##### `excel-range-and-scan`

- 测试类型：backend / engine-real。
- What：区域公式、样式、合并、显示文字和按行读取。
- Why：区分业务数值、显示文字、原生公式与等号开头的普通字符串，防止填充改坏绝对和跨表引用。
- How：在经营周报副本中流式汇总订单。创建新工作簿，填充跨表混合引用公式并修改数据，重新计算，再独立解析保存文件。分阶段读取混合区域和严格数值，分别核对待计算、已计算和无效公式。
- Oracle：扫描行数和列合计与 ExcelJS 逐行读取一致。公式、缓存、金额样式、文本与合并信息均可重新读取。独立核对水平对齐和两种六位 RGB 写法，错误须定位到边框颜色和不支持的字段。无效输入不留下部分修改。区域快照保留地址、公式、状态和格式，异常单元格不阻断其他数据。严格读取仍拒绝不可信结果。

##### `excel-create-read-edit`

- 测试类型：backend / engine-real。
- What：原生创建、区域写入、计算并再次打开。
- Why：防止公式沿用旧缓存、只读文件被改写以及意外添加工作表。
- How：创建明细表、填写二维数据与公式，保存后改动输入并再次保存。用 ExcelJS 独立读取工作簿。给副本加入原生分类标签和占用既有编号的根关系，另存后重开、修改并保存。另测只读扩展名副本的写入失败和新建文件回退。
- Oracle：只有指定工作表，公式保留且结果为 175。两次保存后分类标签内容逐字节一致、根关系可解析且编号唯一，内容类型仍正确。只读副本和另存路径未修改，回退删除交付文件。

#### ppt 类别

##### `ppt-native-resources`

- 测试类型：backend / engine-real。
- What：编辑含图表的原生页面副本，在非标准画布上核对组合变换、图层、连接线、引用、图片及自定义几何。
- Why：防止只更新图表缓存、副本共享数据、删除后引用误指新页或复用的元素编号或导出时将可编辑路径转为位图。
- How：复制经营复盘，在第四页副本调整数据。另建嵌套组合样本和含备注的隐藏页样本，用 SDK 复制、改名、移动、删除并重复保存。独立解包检查图表、工作簿、几何、文件属性中的页面计数和标题分组。检查继承布局和页面文字实际占用位置。
- Oracle：原图表与内嵌表格保留 1780，副本为 2100。精确替换金额后保留加粗、字体颜色与链接。非标准尺寸及组合定位正确，路径、图表和图片是不同的原生对象，已删除的引用失效。 拆组后旧句柄失效。文本框越界 30 pt 时返回对应边界偏移，缩短后警告消失。能区分母版、版式和页面的几何信息，检查可疑遮挡时不把普通背景包含关系当成错误。

##### `ppt-create-read-edit-commit`

- 测试类型：backend / engine-real。
- What：原生创建文本框、表格、备注和副本。重开后移动和删除页面并精确替换金额。
- Why：保证副本独立，阻止过期对象写回和创建覆盖。
- How：通过同一脚本打开两个版本，用新对象修改第二页后尝试写回旧对象，再独立解析成品。
- Oracle：副本移动至首页，保留原页标题和备注，表格金额正确。过期保存和已有路径另存均无法覆盖，仅一项审核。

#### pdf 类别

##### `pdf-forms-and-destinations`

- 测试类型：backend / engine-real。
- What：填写表单，重排、复制和抽取带内部链接、书签、控件和裁剪旋转的页面。
- Why：控件在页面上看起来正常时，文档级表单字段仍可能已经丢失。
- How：生成带 AcroForm 的多页文件，逐次保存后用独立读取器检查跳转、字段、外观流和原件。验证跨文档复制的可编辑字段、链接和不支持的关联。
- Oracle：每个控件仍有字段，重排后单页字段与整份文件中的页码和取值一致，复制品的改动相互独立，保留页的书签与链接正确，签名文件不可写。跨文档复制无法可靠保留关联时明确拒绝并保留目标文件。

##### `pdf-native-edit`

- 测试类型：backend / engine-real。
- What：在合同副本替换可编辑文字，对扫描页和混排页分别读写，创建原生 PDF。
- Why：防止同名误改、以遮盖代替替换、破坏其他页和审核不可恢复。
- How：执行真实终端脚本，独立读回文字、像素、图片和审核，回退原件。将扫描页和合同页跨文件复制到新 PDF，关闭来源文档，重开合卷后继续调整顺序。
- How：在合同副本中把同一条文字指令按字符拆分，分别使用零位移、非零位移及残缺字符边界。对可编辑副本重复原位替换。
- Oracle：零位移版修改后的全文顺序和页面像素与单段版一致，非零位移和编码残缺时不可替换，文件保持原样。
- Oracle：同名地址只改目标位置，未改页画面一致，扫描页无伪文字，生成可查阅的审核，原文件字节可恢复。字体子集中的重复批次号续改后，新字符可检索且对应位置渲染出字形。目标页仍可搜索原文，扫描图像及尺寸保留，两份来源均未被修改。

##### `pdf-image-only-page-contract`

- 测试类型：backend / engine-real。
- What：扫描页读取和渲染。
- Why：缺少文字层时模型仍应能查看页面图像。
- How：生成只有一张图的真实 PDF，读取文字、页面状态和渲染文件。
- Oracle：正文为空，文字层状态为 empty，可发现图像并产出 PNG，审核记录为空。

##### `pdf-outline-read-search-contract`

- 测试类型：backend / engine-real。
- What：验证真实文档的元数据、页码、文字层、搜索和渲染。
- Why：保留按页取证和脚本自主搜索的能力。
- How：读取工作区副本《深度学习》，脚本查询目录和页面、搜索正文、渲染第九页并请求越界页码。用没有内嵌 ToUnicode 的中文标准字体页，验证随包 CMap 的离线文字读取与渲染。
- Oracle：11 页，标题正确，首页无 NUL，八至九页能定位“过度拟合”。第九页可渲染，第十二页返回明确错误。源文件副本不变且无审核记录。

#### file-changes 类别

##### `file-change-immutable-review`

- 测试类型：backend / engine-real；suite `engine`，group `file-changes`。
- What：四类文件统一版本与审核闭环。
- Why：防止可变正式文件污染历史 B。
- How：三种 Office SDK 与文本工具写入，外部写 C，再显式 owner 收尾并解析审核。复用同一个终端时，在第一轮脚本结束前从第二轮启动新脚本，分别收尾。
- Oracle：读取 Office 审核时区分文件与确认版本一致、内容变化、文件缺失和无法核实，历史内容及确认校验值保持不变。跨任务复用终端时，每份文件的审核归属启动对应脚本的任务。
- Oracle：每次运行在独立的临时用户目录生成审核，结束后清理目录并恢复原配置。原始备份损坏时不得覆盖现有文件。三种文档引擎与文本工具正式 A→B，运行中无审核，外部 C 后收尾固定 B；文本新产物完整保存 A/B，三类 Office 索引包含 B 校验和有效语义目标，PPT 审核 SVG 的元素身份必须与定位索引对应；删除临时版本、重复收尾与原始字节回退。

#### runtime 类别

##### `document-engine-inspection`

- 测试类型：backend / engine-real。
- What：用跨引擎脚本整理一万行设备巡检明细、重复字段及长表，在四种原生文件里同步校验结果。
- Why：现场巡检中的多行记录、同名字段、内嵌图表和交叉汇总在小样本里容易遗漏。
- How：动态构造非敏感材料，通过终端执行扫描、局部修改、汇总和交付，分别解包、独立回读和回退。
- Oracle：其他记录、换行、字面量、表格、公式和原生图表均可恢复或继续编辑，四个文件仅产生四次最终审核。

##### `document-engine-contract`

- 测试类型：backend / engine-real，suite `engine`，group `runtime`。
- What：由真实终端启动四个入口并在同一 JavaScript 脚本导入多个 SDK，验证类型查询、原生读写、计算、结构化反馈和文件会话。
- Why：防止运行环境依赖工作区安装、脚本未执行就返回成功、过期结果流入交付物或同一文件分裂成多条审核记录。
- How：Electron 运行生产启动器、CLI、SDK、Main 和文件服务。复制经营复盘、预算、合同到临时工作区，从不同入口执行内联代码与脚本，读取随包 API、检查 PPT 表格与预览、重算 Excel 汇总，将调整前后金额写入 PPT 原生图表、将新总额写入 Word，再独立回读。连续保存后让脚本主动失败，模拟真实外部写入后再次保存，最终生成审核并调用生产回退。直接执行四种命令帮助里的新建示例，按需查询并执行续改和成员示例。检查索引说明及超出一段的 Excel 区域，验证同一引用分行或跨列续读、过期游标与非法范围，按页码、工作表区域访问同一磁盘版本，与精确引用的结果对照。
- Oracle：命令帮助和查询按领域返回公开签名与嵌套类型。PPT 表格成员说明标明从 1 开始计数，向两列表格传入列号 0 时错误包含参数名、实际值及 1 到 2 的有效范围。第三页目标单元格的多行溢出只报一次，区分新增和原有问题，调整字号后消失。输入变动后汇总由 803000 变为 823000，图表缓存和内嵌工作簿均保留这两笔金额，Word 与交付的 Excel 合计一致。扫描检查或渲染不生成交付记录。脚本退出后不残留写入归属。已确认保存可审核，过期覆盖明确失败且不破坏外部内容。同一文件只有一条净差异，回退恢复原始字节。 预览检查 Word 整页实际像素和 Excel 选区范围。修改 PDF 原文并同时验证 PPT、PDF 的逐字节回退。按位置和引用查询同一对象所得结果一致。保存回执版本与新引用前缀一致。保存后旧引用失效，越界请求返回实际序号与允许范围。保存路径越界时没有落盘，错误指出请求路径和允许保存的目录，可在同一脚本内改正后再保存。核对缺少导入和误传区域时的恢复信息、Word 单页渲染与表格定位、PPT 单页图表摘要。带目标的示例可在真实脚本执行且不混入无关示例。

#### drawing 类别

##### `drawing-engine-contract`

- 测试类型：backend。
- What：真实 Electron 绘图页面、CLI、编码、可编辑来源及取消。
- Why：防止额外浏览器依赖、静态伪动画、透明丢失和进程泄漏。
- How：生产引擎 CLI 经过正式包同配置混淆后加载项目场景，通过普通终端执行 --help、render 与 frames，按 JSON 路径核对交付文件（含 Windows 反斜杠转义），检查素材、字体、透明视频、取帧和取消，采样同一动画改色前后的轨迹、停留与保留区域，验证无全局 FFprobe 时的成品检查。
- Oracle：帮助信息与 Schema 一致，输出按扩展名编码，静态图不要求时长，正式成品按终端归属登记，动画只记录输出文件与校验，图片保留审核快照。检查帧不登记。失败时保护源稿与已有输出，停止时释放队列、页面及进程。

#### video-editing 类别

##### `video-editing-contract`

- 测试类型：backend。
- What：多轨工程的编排、画面、混音和区间导出。
- Why：避免时间线记录与实际输出脱节，也要发现只改声音却重算画面的问题。
- How：通过生产终端执行 ncurator-video 的分层帮助、素材检查、批量编辑、时间线查询、取帧及导出。使用 FFmpeg 在素材副本中写入 90° 显示矩阵，通过 FFprobe 确认旋转后再检查导入画布。组合裁切、变速、定格、转场、文字、多层透明画面、声音及区间反馈，核对实际解码结果。覆盖重复输出、并发修改、批量失败、停止、成片移动或替换、工程缺失与伙伴隔离。
- Oracle：批量操作全部落盘或保持原样。时间映射、跟随、画面与实际声音正确。只改音轨时画面缓存可复用。保留原片和已有交付，校验导出来源和失败清理，标注与交付无整片审核副本，纯剪辑无需绘图页面。
- 真峰值回归用片尾突发声音分别导出 MP4、WebM、WAV 和 M4A，含不足 100ms 的区间。独立解码测量并与 `probe --audio` 对照，确认声音保留、成片时长正确且真峰值不超过工程上限，对齐 `WB-VIDEO-001-AC4`。

## 5. 覆盖边界

- 工作区 `AGENTS.md` 注入由 `tests/case/unit/ai/workspace-instructions.test.ts`、`workspace-instruction-context.test.ts` 和 `context-budget-node.test.ts` 覆盖发现、渲染、截断与消息维护；尚未补 mock-llm 首轮 `request.messages` 快照。
- 本域 backend 验证工具与 human 执行；Workbench 交互、真实页面和系统应用行为由对应 E2E／人工检查验证。
- Live 质量依据 raw logs 与实际产物复核，评价写入该次运行结论；测试计划不保存单次评分或通过记录。
- 跨 run 缓存仍按各 case Oracle 的 85% 门槛验证。`human-partner-resume-with-new-selection-live` 尚缺满足该门槛的有效通过证据，不能列为已验证通过。
