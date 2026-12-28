# NCurator-Desktop 架构

NCurator-Desktop 是支持 macOS 和 Windows 的本地优先 Electron 应用。文档解析、索引、检索、AI 编排与持久化优先在本地完成。模型请求按所选服务发送，向量模型支持本地与远程两种方式。

## 技术栈

- Runtime：Electron v39；Language：TypeScript v5；Build：Electron-Vite v5；Package Manager：pnpm。
- Renderer：React v19、React Router DOM v7、Ant Design v5、Tailwind CSS v4、Less。
- Main：LangChain JS、LangGraph JS、@huggingface/transformers v3、better-sqlite3、LanceDB；资料解析使用 pdf-parse、mammoth，模型通过终端按需调用[绘画、剪辑与文档引擎](ai-harness/engines.md)。

## 系统分层

| 层       | 职责与边界                                                                       |
| -------- | -------------------------------------------------------------------------------- |
| Renderer | UI、用户交互与展示态；未发送的文档选区、关联想法和定位状态保留在伙伴级内存       |
| Preload  | Renderer 与 Main 之间的安全桥接                                                  |
| Main     | AI 编排、数据库、文档处理、资料索引、文件写回与系统通知                          |
| Shared   | IPC、运行事件及跨进程共享类型                                                    |
| SQLite   | 业务与元数据真相，包含伙伴、消息、运行、文件修改、资料、定时任务、界面状态与配置 |
| LanceDB  | 可重建的向量与全文索引，不承担业务状态                                           |

伙伴界面和浏览器标签的可持久化状态由 Main 写入 SQLite。数据库 schema 向前演进，索引按文档版本更新；布局与生命周期见 [存储设计](storage/design.md)。

## 核心模块

| 模块                | 职责                                                          |
| ------------------- | ------------------------------------------------------------- |
| Application Shell   | 进程协作、窗口与页面、伙伴界面和资源面板                      |
| AI Runtime          | 请求的运行生命周期、human graph、事件、审批、子会话与最终交付 |
| Storage             | SQLite、LanceDB 及领域 Store                                  |
| Retrieval           | 文档索引、混合召回与结果融合                                  |
| Tool Runtime        | 文件、终端、网页和浏览器等能力的执行、权限与资源范围          |
| File Change Records | 受控文件写回、历史审核与回退；终端只执行，不扫描文件变化记账  |

### 电脑操作

主进程的 `ComputerUseService` 在首次工具调用时启动内置服务。以主任务为单位复用连接，子任务沿用该连接并独立路由授权。桌面操作串行，任务结束后释放连接。应用与键鼠授权通过现有工作台交互区返回给执行器。设置和用户体验见 [Settings](prd/settings.md) 与 [Workbench](prd/workbench.md)，工具边界见 [Tool Design](ai-harness/tool-design.md)。

## 主要数据流

### 请求与执行

```mermaid
flowchart TB
  subgraph renderer [Renderer]
    WB[Workbench UI]
    Composer[Composer]
  end
  subgraph bridge [Preload]
    IPC[IPC 契约]
  end
  subgraph main [Main]
    Run[ChatRunService]
    Graph[human graph]
    Retrieval[Retrieval]
    Tools[Tool Runtime]
  end
  subgraph storage [存储层]
    SQLite[(SQLite 业务真相)]
    Lance[(LanceDB 可重建索引)]
  end
  Composer --> WB
  WB --> IPC --> Run --> Graph
  Run --> SQLite
  Graph --> Retrieval
  Retrieval --> SQLite
  Retrieval --> Lance
  Graph --> Tools
  Tools --> SQLite
  Graph --> IPC --> WB
```

Main 创建运行并读取伙伴上下文。human graph 决定检索、工具执行、用户交互和交付；结果通过事件及 IPC 回到 Renderer。运行完成后由 Main 收尾文件修改记录、保存终态并触发通知。

### AI 数据源与消费方

```mermaid
flowchart LR
  User[Composer 用户发送] --> Submit[ChatRunService]
  Submit --> Log[(chat_session_message_log)]
  Submit --> Graph[human graph]
  Graph --> Log
  Tools[Tool Runtime 写文件] --> FC[(ai_file_change)]
  Graph --> Run[(ai_run)]
  Log --> Brain[brain 上下文]
  Log --> Conv[UI 对话轮次]
  Log --> Proc[UI 过程层]
  Run --> RunUI[运行态 / 审批 / 流式草稿]
  FC --> WB[Workbench 改动 / 回退]
```

消息记录承担任务历史；运行记录承担编排状态；文件修改记录承担审核与回退。三个数据源各有消费方，流式草稿不替代持久化任务历史。

## 关键架构设计

### 工具包与 Skill

- **工具包**提供网络搜索、知识库检索和文本编辑等通用能力。预注册工具提供稳定接口，减少重复指令和 token 开销。
- **Skill**：以目录作为规范、脚本、参考资料和模板的唯一来源，自动发现变化；数据库仅保存内部身份、官方安装回执与伙伴选择，模型仍按名称发现，按需加载说明。官方目录经接口下载更新，第三方支持本地导入、界面编辑和通过对话管理，让用户将经验与交付要求沉淀为可复用规范。

主伙伴和通用子任务可从终端调用 ncurator-drawing，按需读取随包协议和申请渲染资源；隐藏的 Electron 绘图页面经限定 CDP 桥接收内置 Node CLI 的逐帧渲染请求，编码复用随包 FFmpeg。终端的 ncurator-video 接收 JSON 操作数组，主进程按工程校验和提交。取帧与导出共用工程时间映射。剪辑用 FFmpeg 和原生 Canvas 处理媒体，音画分开缓存，不依赖绘图页面。两者共享单任务渲染队列，视频交付记录指向实际文件，意见以截图和时间保留，详见[存储设计](storage/design.md#媒体来源与视频意见)。

模型生图使用后台当前启用的托管图像模型。主进程通过馆长接口提交文字和参考图，按请求号恢复结算状态，校验下载的图片后走现有文件交付管道。

### 多语言与国内／国际发行

Main 解析安装包内只读发行标识，固定官方业务入口，并管理持久化语言。Renderer 启动前获取有效语言，以 i18next 与 react-i18next 读取内置类型化字典；Main 使用独立翻译实例处理系统通知。组件语言资源按同一语言初始化，提示词与模型内容不进入界面翻译。

发行标识决定官网、帮助、模型目录、免费服务、埋点和更新渠道。语言和旧线路偏好不影响归属。发行标识无效时停止官方请求，失败不跨系统重试。国内包使用 `api.guanzhangai.cn` 和国内官网，国际包使用独立入口。COS / R2 的渠道与发布限制见[部署设计](deploy/design.md#3-自动更新通道)。

### 免费模型与自定义连接

免费调用通过所属发行包的官方 API 转发。Main 负责应用签名和凭证续期，Renderer 只接收公开元数据。图像、工具消息和流式响应共用模型调用链路。

- 国内基础目录免登录。免费型号以当前目录数字条目 ID 贯穿选择和执行。缓存协议不匹配时重建；旧别名、已移除或不匹配的选择失效，须由用户重选，不隐式映射。海外采用自己的目录协议。
- 自定义连接可选内置服务商模板。目录编号与实际调用型号分离，保留用户连接和精确型号选择。

### 官网账号与馆长模型

国内账号通过系统浏览器登录和授权。网页登录使用独立的 JWT 会话。每次桌面授权建立一个桌面会话，Main 管理其访问 JWT 和轮换的刷新 JWT，Renderer 接收账号展示状态。登录与退出不改变本地聊天、资料和个人模型连接。产品流程见 [Account PRD](prd/account.md)，凭证与缓存见[账号凭证](storage/design.md#账号凭证)。

馆长目录与调用要求业务登录。Main 连接模型长流入口，官网接口提供价格、余额及逐次结算结果；桌面按确认结果更新状态。选模与运行行为见 [Workbench PRD](prd/workbench.md)。

### 手机远程控制

国内版由 Main 在已登录且启用远控时建立 WebSocket 连接。设置页通过本地 IPC 读取连接状态和处理配对，关闭设置页不影响连接。Main 按当前会话和浏览器授权检查操作，获准的请求复用工作台与文件服务。切换账号时终止旧连接，清空待处理请求并使临时文件引用失效。交互规则见[远程控制](prd/settings.md#47-远程控制)。

### AI 上下文与协作

主任务与子会话共用 human graph、消息投影和压缩机制，但历史按会话隔离。子任务的交付进入父任务，文件修改归本次主运行；未完成子会话可续接，完成后清理。

运行中追加消息由 Main 接收，在当前执行的安全边界交接；中断恢复重建上下文，不自动重放操作。具体流转与不变量见 [Human Harness](ai-harness/human-harness.md)。Toolset 管理预注册工具的装载与预算；用户 Skill 是共享文件资产，按伙伴绑定并加载说明，不注册工具。Tool 提供共用契约与执行管道，见 [Tool Design](ai-harness/tool-design.md)。

SQLite 分别保存用户维护的全局记忆、各伙伴的专属记忆及其待确认稿。主模型通过内置工具包 `agent-control` 中的 `memory` 工具仅对当前伙伴提出增量修改，用户在 Renderer 气泡内编辑和审核。启用记忆的伙伴每次推理前读取两份正式正文。定义与验收见 [Workbench PRD](prd/workbench.md#614-长期记忆)，持久化见 [存储设计](storage/design.md#伙伴长期记忆)。

### 资料索引与检索

- SQLite 管理文档来源和有效版本。文件地址与全局网页共用 LanceDB 可重建索引，混合检索在同表用原生 RRF 融合向量与全文结果，再从 SQLite 补齐来源。
- Main 选择本地 Jina 或远程 OpenAI 兼容服务。远程服务接收查询和正文块，已存密钥只由 Main 使用。切换立即影响后续请求，失败不更换服务。
- 搜索和资料列表共用可用性检查。模型身份不匹配时全部阻断，启动和切换不自动重建。表与版本见[索引存储](storage/design.md#3-索引存储)，手动重建及切回条件见[向量模型管理](prd/settings.md#46-向量模型管理)。

### 文档处理

文档引擎由终端启动随包运行时，脚本可以组合各格式 SDK。Main 在宿主侧校验真实路径、权限、占用与磁盘版本。终端可以启动其他程序，直接写盘可能绕过文件会话。各格式通过适配器接入资料引用，提交时由 Main 校验。人工编辑和 AI 写入共用保存协调，在替换正式文件前检查磁盘版本。

| 格式 | 读取、编辑与审核边界 |
| --- | --- |
| DOCX | Main 按节与内容区域索引 OOXML。读写使用节点 ID，批注和修订使用原生记录 ID |
| PDF | 资料解析由 Worker 隔离。PDF 引擎负责新建和编辑，工作台按固定页面快照对比差异，核对版本后可定位到当前文件 |
| PPT | 按页和元素编辑。预览与历史审核使用 SVG，历史资源独立保存 |
| Excel | Renderer 用 Univer 编辑普通 XLSX，变更映射回原工作簿。预览与审核共用转换和公式引擎，历史审核只读。宏、模板和不能安全保留的高级对象工作簿只读 |
| 文本 | 普通编辑使用现有编辑器，审核按需加载 Monaco 双栏，左侧为运行基线，右侧编辑实际文件 |
| 图片 | 绘画引擎交付的图片接入预览和修改记录，保留历史快照 |

DOCX 分页编辑按需加载 SuperDoc。宿主管理加载提示、分组工具栏、颜色面板和查找条，通过公开 UI controller 执行命令并观察状态。关闭 SDK 搜索界面但复用搜索引擎，关闭原生批注交互并保留审阅数据。

审核按固定净差异建立全文目录，不能依赖当前已绘制页面。正文概览用完整页面度量定位，滚动不改变标记，精确跳转使用公开定位 API。交互与验收见[内容面板](prd/workbench.md#66-右侧内容面板)，文档抽象见[引擎设计](ai-harness/engines.md)。

### 文件写盘与审核

文本编辑工具和文档引擎通过[受控写入](storage/design.md#文件确认收尾与恢复)更新正式文件，确认后即可读取。Main 管理文件会话、记录归属及收尾，Renderer 读取审核产物进行展示，不负责生成历史比较。

- **版本**。A 是本次基线，B 是最终确认版本，C 是当前文件。原始记录和计数固定为 A 到 B。Word、Excel、PPT 和 PDF 展示该历史，文本审核将 A 与可编辑的 C 比较。中断后可从持久化输入补生成审核，无需重跑 AI 或改写正式文件。见[版本与清理](storage/design.md#5-生命周期与一致性)。
- **定位**。DOCX、Excel 默认通过语义索引在内置视图定位到 C，也可按全局偏好走 WPS。审核和预览独立保存原文锚点、视口偏移与缩放，重载按内容锚点恢复。
- **外部应用**。Main 按扩展名解析默认应用。WPS 导航按当前内存内容、原文、对象身份或表格上下文确认位置，使用独立命令和结果回报，不能触发写回刷新。导航、外部打开和刷新共享按组件区分的加载项状态，连接失败不能推断为未授权。

绘画和剪辑交付保留可编辑场景、工程与素材。续改输出新版本，渲染失败或取消时不能将检查帧和部分文件当作成品。绘画失败保留已写场景，剪辑批量编辑失败保留提交前工程。图片审核依赖快照，视频定位交付文件与来源。

### 浏览器与媒体预览

浏览器网页运行态由 Main 管理，Renderer 负责面板呈现。网页运行与面板显隐分开，用户及 AI 操作同一应用内标签；工具资源范围由 Tool Runtime 控制。

HTML 与视频预览通过 Main 的可撤销资源授权提供按需读取。HTML 在跨源沙箱 iframe 中运行脚本，允许页内表单提交、下载、弹窗、模态对话框、剪贴板写入、自动播放以及页面自有源的本地存储，同时保持与桌面 API 和父页面的跨源隔离，目录边界由 Main 校验。视频由 Video.js 展示，无法直接播放时由 Main 调用随包 FFmpeg/FFprobe 生成原子发布的预览缓存，Renderer 读取转换状态；关闭与退出释放授权及子进程。视频编辑模式提供可调整画面标注与缩略图定位，反馈节点经现有 Composer、消息日志和多模态投影送入主会话，不增加独立制作流程状态机。



### 定时任务

Storage 保存任务配置及伙伴绑定。调度服务到点向绑定伙伴提交任务描述，读取伙伴当前 Composer 配置，复用同一 AI 执行链路。占用、取消和立即执行见[定时任务需求](prd/workbench.md#612-定时任务)。
