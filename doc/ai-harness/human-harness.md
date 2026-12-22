# Human Harness

Human Harness 通过 human graph、持久化消息和上下文投影推进任务。

应用自写的模型提示、工具说明、回执、校验和操作指引统一使用简体中文，与界面语言无关。协议标识、用户输入、技能和资料正文、工具原始输出、校验器及底层异常保留原文。

## 1. Graph 流转

human graph 是单次 AI run 的 LangGraph 编排；**每轮调主模型前必过 `context_budget`**。节点只通过 `AiRunContext.appendMessageLog` 写 transcript，通过 `HumanRuntimeCache.messages` 维护 brain 侧运行时消息序。

单次 graph 调用默认最多推进 2000 个节点步骤，主会话与子会话共用此上限；步骤包含预算检查、推理、派发与工具执行等节点，不等于模型请求次数。达到上限时以 `runtime_limit` 结束，允许通过后续消息继续。

主模型在信息足够时推进任务，按目标完成必要验证后交付。独立操作可同轮发出，存在依赖或资源冲突时需等待前一步完成。dispatch 按调用顺序分组，hand 在整批审核通过后按[工具并行规则](#76-审批与并行调度)执行。运行性能诊断见[存储设计](../storage/design.md)，诊断数据不进入消息日志或模型上下文。

### 1.1 流转图

```mermaid
flowchart TD
  START([START]) --> CB[context_budget]
  CB -->|超预算且可压缩| CC[context_compaction]
  CB -->|继续| BR[brain]
  CB -->|已有运行中追加消息；确认当前 user 已保存后安全让出| END
  CC --> CB
  BR -->|无 tool_calls| FD[finalizeDelivery → END]
  BR -->|有 tool_calls| DP[dispatch]
  DP -->|load_toolset| LN[toolset_loading]
  DP -->|load_skill| SL[skill_loading]
  SL --> DP
  DP -->|update_plan| PN[plan]
  DP -->|ask_user_question| HI[human_interaction]
  DP -->|其余工具| HN[hand]
  LN --> DP
  PN --> DP
  HI --> DP
  HN --> DP
  DP -->|队列空| CB
```

graph 从 `context_budget` 进入；当前 `user` 的写入分工见第 2.2 节。

**循环主干**：`context_budget → brain → dispatch → (human_interaction | toolset_loading | skill_loading | plan | hand) → dispatch →（队列空）context_budget`。

### 1.2 节点职责

| 节点                        | 调模型   | 职责                                        |
| --------------------------- | -------- | ------------------------------------------- |
| `context_budget`            | 否       | 判断预算、压缩与追加消息交接                |
| `context_compaction`        | 压缩模型 | 写 checkpoint，整段重建 runtime messages    |
| `brain`                     | 主模型   | 产生过程决策或交付，不刷新已发送 build user |
| `dispatch`                  | 否       | 按顺序消费 tool_calls 并路由                |
| `toolset_loading`           | 否       | 加载工具包并更新可绑定集合                  |
| `skill_loading`             | 否       | 校验伙伴启用的说明文件，记录已加载的技能名称     |
| `plan`                      | 否       | 更新计划状态                                |
| `hand`／`human_interaction` | 否       | 执行工具或用户交互，追加结果及多模态投影    |

消息写入分工见第 2.2 节。正常交付由 brain 内的 finalizeDelivery 保存，它不是独立图节点；回答完成与主运行收尾是不同阶段，见第 8.2 节。

### 1.3 dispatch 路由

`dispatch` 是 **`tool_calls` 队列的唯一消费者**，严格按模型返回顺序处理：

| `toolName`          | 目标节点            | 批处理                                 |
| ------------------- | ------------------- | -------------------------------------- |
| `load_toolset`      | `toolset_loading`   | 单次仅处理队首一条                     |
| `load_skill`        | `skill_loading`     | 单次仅处理队首一条                     |
| `ask_user_question` | `human_interaction` | 单次仅处理队首一条，回答后继续消费队列 |
| `update_plan`       | `plan`              | 连续同类 call 合并一批                 |
| 其余                | `hand`              | 连续同类 call 合并一批                 |

`toolset_loading` / `skill_loading` / `human_interaction` / `plan` / `hand` 执行完后先回 `dispatch` 继续消费队列；**队列空**才 `stage → context_budget`（不是直接回 brain）。同一 assistant 消息可包含多个提问或混合其他工具，dispatch 不合并提问、不重排调用；每个 `tool_call_id` 都获得结果后才进入下一轮 brain。
`brain` 先按 schema 校验原始参数，保留文件正文中的 JSON 文本。`load_toolset` 和 `load_skill` 分别严格校验，`update_plan` 由计划节点校验。原始校验失败或节点自行校验时，`normalizeToolCallArgs` 最多展开三层字符串化的对象和数组，保留标量、路径与不完整片段。若校验器明确要求布尔值，只尝试一次将忽略首尾空格和大小写的 true 或 false 字符串转成布尔值并复验。失败时保留字段路径和诊断，见[工具错误反馈原则](#工具错误反馈原则)。

### 1.4 启动与 cache 初始化

新 run 启动时：

1. 读 `chat_session_message_log` → `projectMessageLogRecords` 得 tail + plan + `compaction_checkpoint` / `historyFloorSeq`。
2. 拼 runtime messages：`[System] + projectBrainMessagesFromLog(...)`。
3. `graph.invoke` 从 `context_budget` 进入循环；首次进循环时把本轮 `user` 写入。

### 1.5 runtime cache 要点

| 字段                      | 用途                                                           |
| ------------------------- | -------------------------------------------------------------- |
| `messages`                | brain 请求的 LangChain 消息序                                  |
| `currentUserMessageIndex` | 当前 run 的 build user 下标（同 run refresh；resume 时为末尾） |
| `currentUserLogAppended`  | 本 run 是否已写 log `user`                                     |
| `lastBrainInputTokens`    | 预算估算；compaction 后需 fresh usage                          |

Conversation 行（`user` / `assistant` / `tool`）进 `cache.messages` 只经 `messagesFromLogEntries`，与新 run 投影同一入口。System、Compact User、当前 build User 除外。禁止 push 流式 AIMessage；`context_budget` 已写入的 log `user` 不得再投影一遍。

### 伙伴长期记忆注入

- 每次预算检查和 brain 推理前重建唯一 System。新 run、resume 和 compaction 后续请求复用同一入口；内容不变时保持前缀稳定，不追加重复 System 块。
- 启用时，`<关于用户>` 注入用户维护的全局正文，`<长期记忆>` 注入当前伙伴已确认的正文。两段均不涉及其他伙伴或预设内容分类。冲突时依次遵循用户本次明确要求、用户提供的全局明确要求、伙伴记忆。关闭时省略两段。
- System 引导主模型为后续合作主动维护长期有价值的记忆。`memory` 仅支持对当前伙伴追加和精确替换，不接受分类、范围或目标伙伴参数。关闭时工具仍可见，调用只提示未开启，不产生修改。子任务无权调用。
- 运行中确认后，下次推理读取新正文，已发请求不改写。工具历史仍按 transcript 管道保存。持久化与冲突处理见[伙伴长期记忆](../storage/design.md#伙伴长期记忆)。

### 1.6 运行中追加消息的安全交接

- 普通 `running` run 可在 `ai_run.pending_messages_json` 保存多条待处理消息。[运行中追加](../prd/workbench.md#wb-composer-017-运行中追加消息)允许单独发送引用或附件，附件消息的 `input` 可以为空，投影须保留原附件快照。异步提问和子任务审批允许普通消息追加。主任务等待审批时由操作确认卡接管。
- Main 在追加消息校验开始前同步登记一次待处理提交。`context_budget` 和 Brain 入口都等待这些提交结束，再检查 `pending_messages_json`；若校验成功且消息已入队，graph 以 `yielded` 结束当前调用。Brain 入口复查用于覆盖 `context_budget` 已通过、Brain 尚未开始的调度间隙；校验失败则原 run 继续。
- 提问先落工具回执，再发布可独立回答的问题卡。回答和后台结果先在 `ai_background_input` 登记，按唯一 ID 进入相同的安全交接。来源与执行 ID 作为关联元数据。Main 将任务回传的中文正文通过 user 角色交给模型，展示正文按生成时的界面语言保存。用户回答逐题拼接问题和答案；后台交付包含伙伴名称、状态、结果与产物。单独终止终端时在正文中保留可定位的 terminalId。回传与补发在同一执行中记录发送时对应的过程位置，用于历史恢复。实时和历史投影均使用 user，依据来源区分用户输入与任务回传。任务回传按来源投影为可随整轮收起的过程行，展示任务快照摘要，保留完整正文供模型使用。只有用户补发与问答回复参与折叠时的相邻文案保留。空闲时回答与子任务终态可唤醒续做；终端自然退出只更新记录，单独终止只在已有主执行时交接。
- 交接只会在前序工具结果已写入 transcript 且 dispatch 队列清空后发生，因此下一次 brain 不会越过尚未记录的工具结果。Brain 已开始后才到达的追加请求由下一处 `context_budget` 边界处理。
- 若最终回答已经开始，human graph 正常完成原交付；Main 先登记续接 run，再通过 `run_completed.continuationRunId` 通知交接。各执行段的终态事件携带同一 `conversationRunId`，只有无后续交接的终态结束前台计时。批次内的 user 按 FIFO 进入 transcript，各自保留正文、引用和附件快照；最后一条真实用户追加消息决定续接模型、偏好与执行权限；自动回传沿用当前授权。
- 安全交接时较早的追加消息以 `context_only` run 和 user log 落库，最后一条由续接 run 写入。运行正常结束时自动启动续接；停止、失败和应用重启恢复时只把待处理消息转成普通 user log，不自动调用模型。
- 桌面会话结束或应用重启恢复时，尚未执行的馆长追加消息只保留在本地时间轴，不进入模型上下文。会话绑定只存在于 Main 内存。
- 停止若发生在工具调用中途，已落库结果保持原样。`repairInterruptedToolCalls` 只在模型上下文投影中为没有结果的悬空调用补充合成 ToolMessage，说明运行已中断、调用尚未执行；不会写成真实工具失败记录。

### 1.7 子会话与派发

- 主子共用 `AiRunService.run`、human graph、审批、工具、预算、消息投影与 compaction。子任务不可查询或派发子 agent、主动提问、修改长期记忆、管理定时任务或管理 Skill。不同子会话在派发回执写入后独立启动，不设置子任务并发配额。
- `ai_subagent` 只存身份、原任务和生命周期；完整 user/assistant/tool、计划、技能及压缩 checkpoint 使用同一 `chat_session_message_log`。SQLite transcript 在入口绑定 `{partnerId, subagentId?}`，graph 不区分读写实现。每个会话独立 seq，续接跨执行读取历史，复用 checkpoint 与原文 tail 后追加新 user。
- agentId 为稳定会话 ID，childRunId 为本次执行 ID，ownerRunId 为本次父任务文件归属。派发支持创建与续接；续接校验伙伴归属并原子占用会话，活跃会话不能重复执行。具体参数由工具 schema 维护。
- 右侧子任务详情从后台任务快照读取公开说明、工具展示事件、审核状态和交付，沿用主对话的过程分组与摘要。未完成的文字流仅推送界面，模型上下文不读取详情快照。
- 子过程、结果及审批 annotation 保存到主日志用于 UI，执行前失败保留原始错误与输入。模型请求重试期间把 `attempt/maxAttempts` 与可选的连接问题标识作为子会话临时状态写入 annotation，重试结束即清空；该状态只用于 UI，不进入主上下文。子完整日志不进入主上下文。派发工具立即回执，子任务在工具回执写入后启动，终态与可见摘要通过追加通道交回。每轮公开文本快照使用独立标识，工具动作沿用所附公开消息标识。右侧详情通过后台任务通道接收实时文字，左侧过程行只读取状态。不转发内部推理；诊断关联 agentId 与父子执行。
- 审批共用父任务 FIFO 队列及生产提交入口；等待时只挂起需要决定的实例。决定落盘后恢复原 hand，拒绝/指导跳过原操作。旧审批不跨执行复用。
- 创建和续接继承当前父配置。不同运行独占已取得的文件，直到移交或释放。子任务遇到文件占用时交回主伙伴，主伙伴遇到占用时只记录当次工具调用失败，允许继续处理其他资料或在文件释放后重试。文件修改从产生时归本次 ownerRunId；历史修改不搬运，终端/浏览器控制及文档工作态不恢复。缺失工具结果由公共投影修复，不重放操作、不伪造真实结果。
- 完成时同事务保存父结果 annotation 并删除子身份及完整日志；失败、取消、交回父任务保留会话，释放运行资源。取消终态保留最后动作与已运行时长，供下一轮投影说明进度；启动将未结束的子会话标记中断，不自动调用模型。清空消息/删除伙伴清理子会话，保留文件按既有规则处理。

名称、执行 ID 和时间不进入固定 System，历史只追加、工具排序稳定；缓存按真实请求和供应商 usage 验证。

---

## 2. 数据源

### 2.1 总览

[架构数据流](../architecture.md#ai-数据源与消费方)区分任务历史、编排状态和文件修改。只有 `chat_session_message_log` 提供对话历史。UI 轮次结合日志与 `ai_run` 投影；工具包和说明技能分别读取 `toolset_state_updated` 与 `skill_state_updated`。

### 2.2 Transcript：`chat_session_message_log`

append-only 伙伴消息转录；模型上下文、UI、resume 均由此投影。Compaction 与 resume **只读、不改**已有行。

日志由 partner_id／subagent_id 确定会话范围，由 run_id 关联执行；会话内 seq 单调递增，是压缩书签与投影的顺序依据。行内容使用 ChatMessageLogEntry，完整字段见 [表目录](../storage/tables.md#chat_session_message_log)。

**写入入口**：`ChatRunService` 直接调用 `ChatMessageLogStore.appendBatch`；graph 节点通过 `AiRunContext.appendMessageLog` 调用该入口。同 batch 内 `seq` 连续分配。

#### 消息种类

| `kind`       | 存什么                                        | 谁写                                                                                                              |
| ------------ | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `user`       | 发给模型的 build 全文 + `context`             | **`ChatRunService`**（主运行启动前）或 **`context_budget`**（尚无当前 user 的内部运行）                           |
| `assistant`  | 文本 + `toolCalls[]`（交付另含 `linkAccess`） | **brain**（过程决策 / 截断 / 内容安全 fallback）或 **`finalizeDelivery`**（正常交付）；**同一轮交付正文不叠写**   |
| `tool`       | 工具反馈正文 + 可选 `images[]`                | **`brain`**（执行前拒绝）或 **`hand` / `plan` / `toolset_loading` / `skill_loading`**（执行结果；不写 assistant） |
| `terminal_sessions` | 运行中和未读完的已退出终端 ID，或清空标记 | `context_budget` 在调用主模型前按需追加 |
| `annotation` | 过程与状态事件                                | 见下表                                                                                                            |

当前用户消息、同批工具结果和图片引用全部到齐后，按会话状态分组，每组按启动时间排列终端 ID，和保留窗口中最近的 `terminal_sessions` 比较。状态变化时按 `seq` 先写消息日志，再向当前缓存追加相同的 HumanMessage 并计入预算。没有会话时只在需要清除既有状态时追加一次 `none`。运行时和历史回放均保留原位置，不修改旧前缀。重启后按真实进程核对，压缩后按保留窗口重新判断。状态不携带命令、输出、目录或时间，不作为用户授权、聊天气泡、记忆或压缩轮次边界。

#### `annotation` 事件

| `eventType` | `payload` | 投影用途 |
| --- | --- | --- |
| `thinking_started` / `thinking_completed` | `{}` | UI 过程层 |
| `toolset_loading_started` / `toolset_loading_completed` | `{ toolsetId }` | UI 过程层 |
| `skill_loading_started` / `skill_loading_completed` | `{ skillName }` | 说明技能加载过程状态，不授予工具权限 |
| `toolset_state_updated` | `{ loadedToolsetIds: string[] }` | 同 run 只驱动 bindTools；新 run 从图启动扫描该伙伴剩余 log 最新一条 |
| `skill_state_updated` | `{ loadedSkillNames: string[] }` | 恢复用户说明名称；每次推理前仍校验当前伙伴绑定和文件，不保存正文 |
| `plan_updated` | `{ plan: [{ title, status }] }` | UI 计划条；新 run 从图启动扫描该伙伴剩余 log 最新一条 |
| `compaction_checkpoint` | `{ compactBlockId, throughSeq, sourceMessageCount, summary }` | 压缩书签 + 摘要正文；`seq <= historyFloorSeq` 的原文不再进 brain；发给主模型时再合成 Compact User |
| `finalizing_started` | `{}` | 投影时**清空** plan |
| `human_interaction_resolved` | `{ interactionId, kind, result }` | UI Activity：在对应工具行下按顺序展示问题与答案 |
| `approval_requested` | `{ batchId, taskId, source?, items }` | 主日志内审批来源和原操作；不参与主模型上下文，不生成主工具项 |
| `approval_decided` | `{ batchId, taskId, source?, decisions }` | 用户决定与下一批快照同事务提交；按批次关联原请求 |
| `approval_cancelled` | `{ batchId, taskId, source?, reason }` | 停止或执行者取消记录，不伪造拒绝决定 |
| `approval_batch_resolved` | `{ batchId, notExecutedToolCallIds?, items: [{ toolCallId, toolName, command, workdir, description?, action, message? }] }` | 人工审批的同意、拒绝或指导结果按 `toolCallId` 投影到原工具项下的内嵌审核结果区域 |
| `terminal_review_started` | `{ reviewId, commandIds }` | 持久化 AI 终端审核开始；用 assistant toolCalls 中的同一 `toolCallId` 在 Activity 显示审核中 |
| `terminal_review_resolved` | `{ reviewId, decisions: [{ commandId, decision, reason }] }` | 启动命令与后续输入的 AI 审核结论；按 `commandId` 投影到同一工具项下的内嵌审核结果区域；reason 记录逐项判断依据但不投影到 UI，命令编号对应 hand 批次中的 toolCallId |

#### `entry_json` 示例

**`user`** — `content` 是发给模型的 build 全文；`input` 是用户正文的可读文本。

`context` 保存当次引用、附件与结构化正文，供 Workbench 还原用户消息；模型投影直接使用保存的 `content`。

```json
{
  "kind": "user",
  "content": "<用户诉求>\n按模板写本周周报，不要封面页。\n</用户诉求>",
  "input": "按模板写本周周报，不要封面页。",
  "context": {
    "selectedReferences": [
      {
        "kind": "file",
        "name": "周报模板.docx",
        "absolutePath": "/Users/me/workspace/周报模板.docx",
        "kbAvailability": "indexed",
        "kbDocumentIds": ["doc-abc"]
      }
    ],
    "attachments": [],
    "contentNodes": [
      { "kind": "text", "text": "按模板写本周周报，不要封面页。" },
      {
        "kind": "reference",
        "reference": {
          "kind": "file",
          "name": "周报模板.docx",
          "absolutePath": "/Users/me/workspace/周报模板.docx",
          "kbAvailability": "indexed",
          "kbDocumentIds": ["doc-abc"]
        }
      }
    ]
  }
}
```

**`assistant`（过程）** — brain 在有 `toolCalls` 时写入；`toolCalls` 非空。按模型顺序写原始 `args`（schema 失败也不得写成 `{}`）。

```json
{
  "kind": "assistant",
  "content": "我先读取模板结构，再写入本周内容。",
  "toolCalls": [
    {
      "id": "call_01",
      "name": "terminal_run",
      "args": { "command": "ncurator-word inspect 周报模板.docx", "workdir": "/Users/me/workspace" }
    }
  ]
}
```

**`assistant`（交付）** — 仅 `finalizeDelivery`（或内容安全 fallback）写入；`toolCalls` 为空数组；正常交付含 `linkAccess` sidecar（不改写 `content`）。

```json
{
  "kind": "assistant",
  "content": "结论见 [周报模板](/Users/me/workspace/周报模板.docx)。",
  "toolCalls": [],
  "linkAccess": [
    {
      "href": "/Users/me/workspace/周报模板.docx",
      "resourceType": "file",
      "accessStatus": "accessible"
    }
  ]
}
```

**`tool`** — 模型可见的工具结果文本；失败正文与可选 `error` 保留同一具体原因，正文可补充工具名和上下文；图片只存 ref，不存 Base64。可选 `displayInput` 保存解析后的展示名称、加载成功项和逐项失败原因，供实时事件与历史 UI 使用；不进入模型消息，不复制说明正文或完整领域结果。

```json
{
  "kind": "tool",
  "toolCallId": "call_02",
  "toolName": "read_image",
  "ok": true,
  "content": "<file path=\"/Users/me/workspace/周报.png\">…</file>",
  "images": [
    {
      "path": "userData/partners/{id}/runtime/assets/read_image-cache/abc…-v1.webp",
      "mimeType": "image/webp",
      "sizeBytes": 81920,
      "width": 800,
      "height": 600
    }
  ]
}
```

**`annotation` 示例**

```json
{
  "kind": "annotation",
  "eventType": "toolset_state_updated",
  "payload": { "loadedToolsetIds": ["scheduled-tasks", "skill-management"] }
}
```

```json
{
  "kind": "annotation",
  "eventType": "plan_updated",
  "payload": {
    "plan": [
      { "title": "读取模板与上周周报", "status": "done" },
      { "title": "写入本周周报并落盘", "status": "todo" }
    ]
  }
}
```

```json
{
  "kind": "annotation",
  "eventType": "compaction_checkpoint",
  "payload": {
    "compactBlockId": "550e8400-e29b-41d4-a716-446655440000",
    "throughSeq": 42,
    "sourceMessageCount": 18,
    "summary": "## 目标\n…"
  }
}
```

#### 写入分工与闭环

按「谁产出事实，谁写」落库；**禁止**为对称在多个节点重复写同一语义正文（尤其正常交付不得 brain + `finalizeDelivery` 各写一条空 `toolCalls` 的 `assistant`，否则续跑会出现连续重复 AI）。

| 节点 / 步骤 | 写入 `kind` / `eventType` | 说明 |
| --- | --- | --- |
| `ChatRunService` | `user` | 主运行启动前保存 build 全文、可读正文与 context；普通提交在返回接受成功前保存 |
| `context_budget` | `user` | 当前 user 尚未保存时补写；已保存则复用，不重复写入 |
| `brain`（有 tool_calls） | `thinking_started` → `assistant`（含 `toolCalls`）→ `thinking_completed` | 固化主模型过程决策；须在 hand/plan/toolset_loading/skill_loading **之前**落库 |
| `brain`（正常交付） | `thinking_started` → `thinking_completed` | **不**写 log `assistant`；Answer 草稿仅事件 / `partial_answer` |
| `brain`（截断） | 半截 `assistant` | `finish_reason=length`：先写再失败，可 resume |
| `brain`（内容安全） | `assistant`（`toolCalls: []`） | fallback 交付；走 `completeDelivery`，**不**再经 `finalizeDelivery` 叠写 |
| `dispatch` → `toolset_loading` | `toolset_loading_started` → `tool`（`load_toolset`）→ `toolset_loading_completed` → **`toolset_state_updated`** | 成功写完整 `loadedToolsetIds`；重复加载 / 失败只写 `tool` |
| `dispatch` → `skill_loading` | `skill_loading_started` → `tool`（`load_skill`）→ `skill_loading_completed` → `skill_state_updated` | 仅新加载项写开始和完成事件。名称列表变化时保存完整 `loadedSkillNames`，正文只进当前 System |
| `dispatch` → `plan` | `tool`（`update_plan`）+ `plan_updated` | 参数合法时同批写；**不**写 assistant |
| `dispatch` → `hand` | `tool`（+ 可选 `images[]`） | 每个 call 一条；审批拒绝写失败 `tool`；**不**写 assistant |
| `context_compaction` | `compaction_checkpoint` | 书签 + 摘要正文；发给主模型时再合成 User |
| `finalizeDelivery` | `finalizing_started` → `assistant`（`toolCalls: []` + `linkAccess`） | 正常交付正文的**唯一** writer（文件记录汇总与链接访问检查之后）；清空 plan 投影 |

```text
用户发送
  → ChatRunService ──→ user（发送快照）
  → context_budget（内部运行尚无 user 时补写）
  → brain
       ├─ 有 tool_calls ──→ thinking_* + assistant(toolCalls)
       │     → dispatch → toolset_loading / skill_loading / plan / hand ──→ tool + annotation
       │     → dispatch（队列清空）→ context_budget → brain（循环）
       └─ 无 tool_calls ──→ thinking_*（不写 assistant）
             → finalizeDelivery ──→ finalizing_started + assistant（交付）
  → context_compaction ──→ compaction_checkpoint
```

同一次 `appendMessageLog([…])` 可 batch 多条（如 `plan` 的 `tool` + `plan_updated`），共享连续 `seq`。

### 2.3 Run 编排：`ai_run`

保存单次运行生命周期、用户输入、流式草稿、等待交互、交付、错误和创建时的 Composer 快照。ChatRunService 负责写入，Renderer 消费运行状态；full_access 只自动通过审批，不自动回答问题。

它不是 transcript，不参与 brain 上下文投影；partial_answer 不参与恢复。resume 新建 run，历史仍从绑定会话的日志投影。完整字段见 [表目录](../storage/tables.md#ai_run)。

### 2.4 文件域：`ai_file_change`

工作台从这里读取受控写入的修改与审核记录，供预览和回退。模型读取消息日志中的工具结果。普通终端直接写盘不会自动生成记录。运行失败时保留已生效的修改，详见[文档的保存与回退](engines.md#文档的保存与回退)。

目录、版本和保留清理见 [存储设计](../storage/design.md#5-生命周期与一致性)，完整字段见 [表目录](../storage/tables.md#ai_file_change)。

---

## 3. 投影设计

只投影 **`chat_session_message_log`**。已经压进摘要的旧对话，主模型不再看到原文；还没处理掉的 `user.content` 原样发给模型。本轮 User 的组装规则见第 3.3 节。

投影分两路：`projectMessageLogRecords` 产出 plan / toolset / checkpoint / 过程 tail（**过滤掉 user**）；`projectBrainMessagesFromLog` 再拼 Compact User、历史 build user 与本轮 build user。

`historyFloorSeq = compaction_checkpoint.throughSeq ?? -1`，只投影 `seq > historyFloorSeq`。graph 再拼 System。前缀缓存 / Compaction / Resume 见第 4–6 节。

**组装路径**：

| 时机                     | 谁拼 messages                                                               | 形态                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **新 run / resume 启动** | `projectBrainMessagesFromLog` + graph 包 System                             | `[System] + [Compact User]? + [seq > historyFloorSeq 原文] + [Current User]`                                                    |
| **同 run 刚压完**        | `projectBrainMessagesFromLog`（`appendCurrentUser=false`）+ graph 包 System | `[System] + [Compact User]? + [seq > historyFloorSeq 原文]`；本轮 user 若 `seq > throughSeq` 出现在原文里，不再末尾 append 一条 |

```mermaid
flowchart TD
  Log[(chat_session_message_log)]

  Log --> PM[projectMessageLogRecords]
  Log --> BM[projectBrainMessagesFromLog]

  PM --> Meta[plan / toolset / checkpoint / 过程 tail]
  BM --> BrainMsg[Brain messages]
  Sys[System prompt] --> BrainMsg
  Meta --> Bind[bindTools / 计划条]

  Log --> ByRun[按 run_id 聚合]
  ByRun --> Bubbles[用户气泡 + 交付 assistant]

  Log --> ProcessScan[单 run 扫描]
  ProcessScan --> Process[过程层: Thought / tool / compaction]

  Run[(ai_run)] -.不进 brain.-> Status[status / error / partial_answer]
  FC[(ai_file_change)] -.不进 brain.-> Diff[文件 diff UI]
```

### 3.1 投影产物

| 产物           | 消费方    | 规则                                                |
| -------------- | --------- | --------------------------------------------------- |
| Brain messages | 主模型    | 第 3.2–3.3 节；第 4 节缓存；第 5–6 节边界事件       |
| UI 对话轮次    | Renderer  | 按 `run_id` 聚合 log 中的 `user` + 交付 `assistant` |
| UI 过程层      | Renderer  | 单 run 的 log → `projectProcessGroups`（第 3.4 节） |
| 历史 user 审计 | UI / 测试 | log 中 `user` 条目（含 `context` 快照）             |

### 3.2 Brain messages 标准形态

发给模型的消息由 **System + 可选 Workspace Instructions + 若干 User（log `content`）+ 过程（assistant/tool）** 组成。log 里每条 `user.content` 就是当时发给模型的全文；Workspace Instructions 是 runtime 合成的 User，不写 log。

**同 run 内（稳态）**——System 后先接可选的 Workspace Instructions，再接单条 User，过程在其后：

```text
[System]
[Workspace Instructions]?  ← 可选；工作区 AGENTS.md 渲染，runtime 合成，不写 log
[User]                     ← 本 run 的 build 全文；同 run 内不改
[Assistant / Tool …]       只许末尾 append
```

**跨 run resume**——在已有历史末尾再 append 一条新 User；不替换、不改写前面的 User 与过程（第 6 节）。

```text
[System]
[Workspace Instructions]? ← 新 run 重新读取并插回 System 后
[User]                ← run-1 的 build 全文（log content，保持不变）
[Assistant / Tool …]  run-1 过程
[User]                ← run-2 续发，append 在末尾
```

| 段                             | 含义                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------- |
| System                         | 系统提示                                                                          |
| User（Workspace Instructions） | 工作区根 `AGENTS.md` 的 runtime 投影；不写 log、不进 UI；压缩后重插               |
| User（人说的）                 | log `user.content`；当时的 build 全文。图里叫 `[History User]` / `[Current User]` |
| User（Compact User）           | 投影时由 `compaction_checkpoint.summary` 套 `<summary>` 外壳合成；不是 log user   |
| 过程                           | assistant / tool / 多模态合成 HumanMessage                                        |
| User（续发）                   | 新 run 末尾 append 的 build 全文                                                  |

**build user 块**

```text
<用户诉求>
…
</用户诉求>

<偏好>
…          ← 仅非 default
</偏好>

<默认用户工作区>
…          ← 仅有工作地址时
</默认用户工作区>

<用户引用的文档>
…          ← 仅有 @ 或文档选区时
</用户引用的文档>

<用户添加的附件>
…          ← 仅有附件时
</用户添加的附件>

<当前时间>
…
</当前时间>

<视频修改意见>
…          ← 每个视频文件一组，每处意见后紧跟该处截图
</视频修改意见>
```

视频意见独立于用户诉求和文档引用。仅发送视频意见时省略空的用户诉求块。日志保留文件路径、时间或区间、文字与截图引用。来源明确时附剪辑工程路径和必要的导出起点。当前轮和历史轮按相同顺序将截图引用投影成同一条 User 中的图片块，标注坐标仅用于编辑未发送的草稿。

### 3.3 日志投影与输入快照

新 run／resume 从日志构建消息；同 run 压缩后复用该投影，但不追加已保存的当前输入（第 5 节）。

1. 取出绑定会话的消息 log，按 `seq` 排序。
2. `historyFloorSeq = compaction_checkpoint.throughSeq ?? -1`。
3. 只保留 `seq > historyFloorSeq`。有 checkpoint 则先合成 Compact User。
4. 其余 conversation 行走 `messagesFromLogEntries`（第 1.5 节；图片见第 3.5 节）。
5. 当前消息已保存时从历史投影中取出，并以发送时冻结的 build user content 放到末尾；尚未保存的内部运行用 `buildBrainUserMessage` 构建。
6. `repairInterruptedToolCalls`：每个 AIMessage 的 `tool_call_id` 若无对应 ToolMessage，插入
   `错误：本次运行已中断，该工具调用尚未执行。`

**build 各块**

| 块               | 来源                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------- |
| `用户诉求`       | 当次用户正文的可读文本                                                                  |
| `偏好`           | 当时 Composer；`default` 时整块省略                                                     |
| `默认工作区`     | 当时设置页工作地址现表（发送时快照；不进 System，以保护 System 缓存）；空列表时整块省略 |
| `用户引用的文档` | 当次消息中的 `@` 引用与文档选区；空时整块省略                                           |
| `用户添加的附件` | 当次消息中的附件；空时整块省略                                                          |
| `当前时间`       | 当时 run 的 `runStartedAt`（历史行不再改）                                              |

**运行态维护**

- 同 run 首次 brain 为 System + Workspace Instructions? + User，后续只在末尾追加过程，不改当前 User；currentUserMessageIndex 仅作 runtime 已初始化标记，不参与定位。
- Workspace Instructions 只进 runtime；compaction 重建消息数组后由 `context_budget` 重插 System 之后，新 run 重新读取。
- 新 run 在历史末尾追加新 User；历史输入按当时快照保留，新 User 不复制 Compact User。
- 压缩后整段替换 runtime，恢复标准投影；不能在 System 后直接接 AI／tool。
- 清空消息后从 System + Current User 开始。
- ai_run.partial_answer 和 ai_file_change 不进 brain；seq 不超过 historyFloorSeq 的原文不重复发送。摘要可与切点后保留的原文 User 相邻。

### 3.4 UI 投影

UI **不读** `ai_run.partial_answer` 作历史；对话与过程均从 log 投影。AI 伙伴气泡由 `projectAiConversationMessages` 生成。

#### 对话轮次（按 run 切分）

| UI 元素       | log 来源                                           | 规则                                                                     |
| ------------- | -------------------------------------------------- | ------------------------------------------------------------------------ |
| 用户气泡      | log `user.input` 与 `context`                      | 还原可读正文与引用；不展示 `user.content`；Compact User 不当气泡         |
| 助手气泡      | 该 run 最后一条交付 `assistant`（`toolCalls: []`） | 经 `finalizeDelivery` 写入；展示 Markdown 正文                           |
| 运行态 / 错误 | `ai_run`                                           | `status`、`error`、`failure_code`、`failure_raw_message`、审批、流式草稿 |
| 文件改动      | `ai_file_change`                                   | Workbench diff / 回退；不进对话正文                                      |

同一伙伴按消息顺序展示。运行中接续记录保存原对话 run 归属，过程及用时统一折叠，用户气泡保留在工具段之间；缺少归属的历史按原记录边界显示。空闲唤醒另起一轮并记录来源。

#### 过程层（单 run）

`projectProcessGroups({ runId, records })` 扫描**该 run** 的 log 记录（使用 `seq` / `createdAt` 保证顺序与时间基）：

| log 信号 | UI 过程组 |
| --- | --- |
| `thinking_started` … `thinking_completed` 之间的 `assistant` | Thought 文本流（`processThoughts`） |
| `compaction_checkpoint` | compaction 组（单独成行） |
| `terminal_review_started` / `terminal_review_resolved` | 在审核结果出现前建立或更新同一 `terminal_run` 或 `terminal_write_stdin` Activity 项；以 `toolCallId` 与 assistant toolCalls、后续工具结果关联。AI 审核结果显示在该项下的内嵌区域；未结束的审核状态和结论刷新后仍可投影；reason 不投影到 UI |
| `approval_batch_resolved` | 按 `toolCallId` 将人工同意、拒绝或指导结果投影到同一工具项下的内嵌审核结果区域；不新增过程项 |
| `tool`（含 `update_plan` / `load_toolset` / `load_skill`） | tool 组；展示 toolName + 入参 snapshot；两次 Thought 之间在 UI 合并为 Activity 面板 |
| `plan_updated` | 计划条（非过程组；run snapshot 扫描 annotation） |
| `finalizing_started` | 清空计划条（不渲染过程层） |
| `toolset_loading_started/completed` / `skill_loading_started/completed` | 仅 harness / 状态注解；**不**投影为独立加载过程组 |

计划更新工具与其他调用一样进入 Activity，计划条由独立的计划事件驱动。自动任务回传按到达位置参与分组，用户补发和问答回复保留用户消息边界。

#### 流式与终态

- brain 流式：`assistant_brain_stream_*` 事件；收到 tool 分片后归类为 Thought。
- 无 tool_calls 且流正常关闭 → Answer，触发 `finalizeDelivery`。
- 网络中断等：草稿仅 `ai_run.partial_answer`；**不进 log、不参与 resume**（第 6.5 节）。

### 3.5 多模态投影

图片**不进 ToolMessage**；log 的 `tool.images[]` 只存路径引用，brain 请求前再投影。

#### 写入（hand / read_image / cua_run_code）

1. 工具执行成功 → `buildModelToolResultDelivery` 得文本 → 写 log `tool`（`content` + 可选 `images[]`）。
2. runtime cache：log `tool` 可跨 hand、toolset_loading、skill_loading、plan 等节点分段 append；按同一 assistant 的全部 tool call ID 等待结果齐全，再按读图顺序追加一条多模态 HumanMessage。运行中、历史重建与压缩尾部共用投影。中断重建保留已返回图片，并先补齐缺失的工具结果。
3. read_image 缓存本地源图。cua_run_code 保留原始截图尺寸和坐标，两者的 log 都只存图片引用。

#### 读路径（发给主模型）

`projectMessagesForMainModel(messages)` 在每次 brain 请求前执行：

1. 扫描含 `ncurator-image-ref:` 的多模态 HumanMessage。
2. 本地路径 → 临时读盘转 `data:` URL；`http(s)` 保留原 URL。
3. **配额裁剪**（减少前缀抖动）：
   - 最多保留 **600** 张 inline 图；
   - 本地 data URL 估算体积最多 **20 MiB**；
   - 数量超限：从最旧起按 ≥20 张批次 evict；
   - 体积超限：一次至少释放 10 MiB。
4. 被 evict 的位置保留文本占位，提示可再调 `read_image`。

log 投影 tail 时：`tool.images[]` 在对应 ToolMessage **之后** flush 为多模态 HumanMessage（与 runtime 一致）。

输入数量、源图及编码上限由 read_image 契约维护；本章维护模型消息投影与上下文配额。

### 3.6 工作区指令注入

每个工作地址的根目录可放一份 `AGENTS.md`（文件名大小写不敏感）。`context_budget` 在每次进 brain 前维护一条 runtime 合成的 User 消息，位置固定在 System 之后：

```text
[System]
[Workspace Instructions]  ← 可选；runtime 合成，不写 log
[User]                    ← 本 run 的 build 全文
[Assistant / Tool …]
```

- **发现**：只读每个工作地址根目录的 `AGENTS.md`，不向上找 `.git`、不向下递归，不读 `CLAUDE.md` 或 `.local.md`。没有文件的工作区跳过；多个工作区按工作地址顺序各渲染一段，段头写来源绝对路径。
- **单次加载**：每个 run 第一次 `context_budget` 扫描一次并缓存渲染好的消息对象；后续 `context_budget` 只检查消息数组里是否已有该消息，有就直接返回，不 stat、不比较、不替换。数组因 compaction 重建后，用缓存对象重新插回 System 之后，不再读盘；新 run 使用新 cache 重新扫描。
- **内容**：`<system-reminder>` 包裹，声明工作区级规则、不得覆盖系统/开发者/用户当前指令；规则要求先读文档时，执行相关修改前必须读取。文件内容里的 `</system-reminder>` 会转义。
- **预算**：单文件 16 KiB；超过时保留前 10 KiB + 后 6 KiB，中间插入省略标记和完整路径；超过 1 MiB 或非 UTF-8/二进制的源文件跳过。总量不设上限。
- **边界**：消息只进 runtime cache，不写 `chat_session_message_log`，不投影到 UI；不进 System，避免工作区文件获得系统权限并保护 System 前缀缓存。符号链接 `realpath` 后必须仍在该工作区内。
- **不更新**：同一 run 内文件变化不刷新，模型本轮修改 `AGENTS.md` 时以自身修改为准；下一 run 重新读取。

实现：`workspaceInstructions.ts`（发现、渲染、截断）与 `workspaceInstructionContext.ts`（缓存与消息插入）。

---

## 4. 前缀缓存

主模型 provider 的前缀缓存要求：**多次请求中，已发送的前缀字节序一致**。
human harness 通过 **过程只 append、resume 只 append 新 User（历史 User 取 log `content`）、System 不含易变时间** 满足这一点。

### 4.1 什么算「前缀」

一次 brain 请求里，**本轮新内容之前**的全部消息，例如：

```text
[System] + [Workspace Instructions]? + [User built₁] + … + tail 已发送段（止于 resume 新增的 User built₂ 之前）
```

- System 在本机信息与文件约定 / 工具包目录、当前伙伴 Skill 绑定及已加载文件内容不变时保持稳定；**不含**时区与本地时间。Skill 内容刷新规则见第 7.2 节。
- Workspace Instructions 在 System 之后；同一 run 内不变，compaction 重建后由 `context_budget` 从缓存重插；文件变化只在新 run 生效。
- tail 只许 **末尾 append** assistant/tool（过程 `toolCalls.args` 见第 2.2 节）。
- 同 run 内：**不改** 当前 build user；「当前时间」取本 run `runStartedAt`。
- resume：**append** 新 User 在整段末尾；历史 User / 过程 **一字不改**（来自 log `content`）。

### 4.2 稳态下如何保持命中

| 操作                           | 对前缀的影响                                                       |
| ------------------------------ | ------------------------------------------------------------------ |
| brain → hand → 再 brain        | 已发送段不变；tail 末尾 append；当前 build user 不变               |
| `update_plan` / `load_toolset` | 只改 state + tool 结果 + bindTools；**不改** build user            |
| `load_skill`                   | 不改 build user，但会更新首条 System 中的当前说明正文              |
| **resume**                     | 历史段 **不变**（log content）；末尾 **append** 新 User（第 6 节） |

### 4.3 打破前缀缓存的操作

Compaction 会重建消息前缀；Skill 首次加载、绑定或正文变化会改写 System；工具包装载或淘汰会改变 bindTools schema。它们都可能使对应变化点之后的缓存无法复用，具体分块和命中取决于供应商。消息形态遵循第 3.3 节。

**resume / update_plan 不改写既有 User 段**：resume 只在末尾追加；计划更新不改写 user。load_toolset 不改写 user，但可能改变工具定义；load_skill 则会更新当前 System 说明区。
设计约束：除 compaction 外，不得 rewrite 已发送的 User 与过程。Workspace Instructions 是 runtime 合成消息，不属于已发送历史 User，新 run 可按当前文件重建。

---

## 5. Compaction

进入 brain 前，因上下文预算触发。执行后 **整段替换** runtime messages 为 `[System, Compact User, …tail]`，并 **打破第 4 节前缀缓存**。

`historyFloorSeq = compaction_checkpoint.throughSeq ?? -1`。

三个判定分开：

- **渲染进 `<conversation>`：要。** Compact User 从 floor checkpoint 读出，按 conversation 里的一条 `[user]` 渲染。
- **切点：不算。** Compact User 不是 log 行；真 User 只认 `kind === 'user'`。避免残留 AI/tool 被当成「这一轮」而把整份文本送进半截压缩。
- **`hasCompressibleCompactionHistory`（防空转）：不算 synthetic。** 可见 log 行里去掉 tail 之后若没有 `user|assistant|tool`，不调压缩模型。

压缩后按第 3.3 节保留摘要与切点后的原文：整轮 tail 可从 User 开始，半轮 tail 可从过程开始；新 run 的新输入只在末尾追加。

### 5.1 触发

`context_budget` 节点判定。有效窗口：

```text
modelContext = 馆长/免费/推荐目录 contextWindowTokens | 缺失/自定义 → 256_000
effectiveWindow = min(256_000, floor(modelContext × 0.8))
```

- 预算 > **effectiveWindow** 才压。没到线不压。历史消息估算同时计入正文、结构化工具调用（含参数）和图片。有真实 brain usage 时用 `usage + delta`；compaction 后需等下一轮真实 usage（`post_compaction`）。
- 去掉从末尾留下的 tail 之后，还剩更早的原文可折。folded 里若只有 Compact User、没有别的原文，视为不可折，避免空转。
- 仅当前 build user 自身超 **effectiveWindow** → `input_too_long`，不 compaction、不调 brain；日志边界见第 6.5 节。
- 无 LLM usage 时 brain 发 `run_warning`（`code: llm_usage_unavailable`），预算改用消息 token estimate；estimate 超 effectiveWindow 且有可折历史时仍可 compaction。
- 去掉 tail 后没有可折内容，或单组已大于 keep 且前面没有可折跨度 → 不压。

### 5.2 Tail 切点

只认伙伴 log。可见行：`seq > historyFloorSeq` 且 `kind` 为 `user | assistant | tool`。已压进 checkpoint 的原文不再进压缩模型。按 **组**（一条 `user` 一组，或一条 `assistant` 带上紧随的 `tool`，含挂在 tool 上的图）从末尾往回累加 token；一条 `tool` 若带 `images[]`，按「ToolMessage + 图片 Human」估，与 `messagesFromLogEntries` 一致。

- 额度：`floor(effectiveWindow × 10%)`（`CONTEXT_COMPACTION_TAIL_RATIO`）。`modelContext` 缺失/自定义时 effectiveWindow 204_800、tail 20_480；目录窗口 ≥ 320_000 时封顶到 effectiveWindow 256_000、tail 25_600；更小的窗口只按 80% 缩放。测试 / live 只 override `modelContextWindowTokens`（真实窗），effective 与 tail 由同一公式算出。历史压缩无上限。
- 真 User = `kind === 'user'`。图片不是 log 行，Compact User 不是 log 行，都不能当切点。碰到 User **不停**（整组可留在 tail）。
- 切断必须落在完整组上，禁止拆开一对 tool_call / result。单轮自己大于 keep 时允许切在轮中间（split）。
- 刀落在 `user`：只做历史压缩（该 user 起为 tail）。刀落在 `assistant|tool`：往前最近 `user` 到刀 = 当前轮压缩；再往前 = 历史压缩。
- 压缩对象是切点之前的那一段。按消息顺序拼成纯文本：一轮内部不要空行；只在下一轮 `[user]` 前空一行。User 原文整段进去。这里的 tool 正文 **从头 2000 字符**；主模型 tail 里的 tool **不截**。已有 Compact User 从 floor checkpoint 读出，作为历史压缩 `<conversation>` 里的一条 `[user]`，没有单独标签。
- 切点落在一轮中间时：**两次**压缩。第一次压该轮 User **之前**的历史；第二次压该轮被切掉的前半（含 User）。无更早历史则第一次省略。已有 Compact User 时，旧摘要作为 conversation 里的一条 `[user]` 送进历史那次，不再使用 `<previous-summary>`。

### 5.3 执行

1. `context_budget` **先** append 本轮 `user`（若尚未写入），再 load 伙伴 log 判断有无可折、是否 compact。当前 User 必须已经在 log 里再切。
2. 压缩模型：system 只锁角色（不要继续对话，只出摘要）。格式指令在 user 侧。切点前的原文进 `<conversation>`。历史压缩只用六栏提示词；半截压缩用三栏提示词。不要 `<previous-summary>`。各栏保持简短，保留精确路径、函数名和报错原文。
3. **先**算 `throughSeq`（全量 log 里 `< firstKept.seq` 的最大 seq，可以是 annotation；tail 为空时取全量最大 seq）。对不上则 **硬停** `compaction_bookmark_unresolved`：不调压缩模型、不发 started、不写 checkpoint。
4. 再调压缩模型；只 append **一条** `compaction_checkpoint`（`throughSeq`、`summary` 等）。`summary` 是压缩模型原文，不含注入时的说明和标签。`context_compaction_started` / `completed` 带切点：`throughSeq`、`firstKeptSeq`、`historyFloorSeq`、`historyFloorKind`（`compaction` / `none`）、`isSplitTurn`、`foldedCount`、`tailCount`。`targetMessageCount` / `sourceMessageCount` 仍等于 `foldedCount`。
5. 写完 checkpoint 后整段重投影：`projectBrainMessagesFromLog({ appendCurrentUser: false })`，再 `[System, …projection]`。同 run 压完时本轮 user 已在 log：若它 `seq > throughSeq` 会出现在 tail；若半截把它折进摘要，则不会再投影出来，也不得再 append 一条当前 User。投影后 `context_budget` 会把本次 run 缓存的 Workspace Instructions 重插到 System 之后。
6. `stage → context_budget`（与图边 `context_compaction → context_budget` 一致），再由 budget 进 brain。同 run 过程继续 `appendLogEntriesToCache`，不每次全量重投影。

压缩 system：

```text
你是上下文摘要助手。阅读用户与 AI 助手之间的对话，按指定格式输出结构化摘要。

不要继续对话。不要回答对话里的任何问题。只输出结构化摘要。
```

历史栏目（示意；实现侧每栏有更细填充说明。旧 checkpoint 作为 conversation 里的 `[user]` 一起压）：

```text
## 目标
## 约束与偏好
## 进度
### 已完成
### 进行中
### 阻塞
## 关键决策
## 下一步
## 关键上下文
```

半轮前缀栏目：

```text
## 原始请求
## 前期进展
## 后缀所需上下文
```

空栏目写「无」（部分栏提示词写明「若没有则写无」）。各栏简短；保留精确路径、函数名和报错原文。

半轮落库的 `summary`：

```text
（历史摘要或「无更早历史」）

---

**本轮上下文（本轮已拆分）**

（前半轮摘要）
```

Compact User 外壳（发给主模型时套上，不入库）：

```text
此前的对话历史已压缩为以下摘要：

<summary>
…
</summary>
```

### 5.4 示例

**整轮保留在 tail**（常见；允许并排）：

```text
压缩前：
[System]
[User1][AI][Tool]
[User2][AI][Tool]…   从末尾按组累加到 keep

压缩后：
[System]
[Compact User]   外壳 + 摘要
[User2][AI][Tool]…  tail（可含边界 User）
```

**半轮切点**（该轮 User 进摘要；checkpoint 后直接过程）：

```text
压缩后：
[System]
[Compact User]   含历史六栏 + 本轮上下文
[AI][Tool]…         该轮后缀（无该轮原始 User）
```

log 行 append-only 保留；`seq <= compaction_checkpoint.throughSeq` 的行不再进入下次 brain 投影。新 run 再发时走第 3 节「新 run」路径：Compact User + retained 原文 + 末尾新 User。

---

## 6. Resume 机制

上一 run 未正常完成；用户在同伙伴 **继续发送消息**。不自动重试 failed run，**新建 run**，在**已有历史末尾 append 新 User**。

### 6.1 触发

用户停止、网络错误、超时、`process_interrupted`（重启/系统休眠）、`output_truncated`、`runtime_limit`、其他失败。
重启：`failInterruptedRuns` 标记活动 run，不自动调模型。系统休眠/唤醒同样只中断当前调用，不自动重试或继续。

### 6.2 核心规则

- 按第 2.2 节保存新输入，使用第 3.3 节的标准投影与中断工具修复；历史 User、配置和过程不改写。
- 新诉求只出现在末尾的新 User 中。连续恢复不递归包装原始任务。
- 按会话剩余日志最新 loadedToolsetIds 重新 bindTools，不恢复进程内旧工具对象；前缀稳定性见第 4 节。

### 6.3 示例

```text
[System]                 与历史请求一致
[History User]           原发送快照
[Assistant / Tool …]     保留已返回结果，补齐悬空调用
[Current User]           新诉求及本次发送快照，追加一次
```

已有 checkpoint 时，用第 3 节的 Compact User + retained tail 代替历史段；本次输入仍在末尾。

### 6.4 构建步骤

1. 读取绑定会话日志，按第 3.3 节恢复消息；重渲染内容稳定的 System。
2. 恢复最新 plan／toolset／skill annotation，构建可用工具。
3. 进入 context_budget，补写尚未保存的内部运行输入，再判断 brain 或 compaction。

### 6.5 边界

| 情况                                 | 行为                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| 多次 resume                          | 每次 append 新 build user 在末尾；首条 `User built₁` 保留原始用户诉求               |
| `output_truncated` / `runtime_limit` | 可继续；半截 assistant 已在 log/tail                                                |
| `input_too_long`                     | 不调 brain；已接受的主运行 user 保留，尚未写入的内部运行不补写                      |
| 编辑重发                             | 删除该 `runId` 的 `ai_run` 与全部 message log。已写入文件与 `ai_file_change` 不回滚 |
| 伙伴隔离                             | 只读本伙伴 log                                                                      |
| `partial_answer`                     | 仅 UI 草稿，不参与 resume                                                           |
| 已落盘文件                           | `ai_file_change` 不因 run 失败丢失                                                  |

---

## 7. Toolset、Skill 与 Plan

### 7.1 概念

| 概念              | 含义                                                                           |
| ----------------- | ------------------------------------------------------------------------------ |
| **Toolset**       | 能力包；`builtin` 默认可 bind；`external` 需 `load_toolset` 后才进入 bindTools |
| **Skill**         | 用户说明文件资产；按伙伴启用并经 `load_skill` 加载，不注册工具                 |
| **Tool**          | 具体执行入口；归属一个或多个 toolset                                           |
| **agent-control** | 内置 toolset，承载 `load_toolset`、`load_skill`、`update_plan`、`read_image`   |

`skill-management` 是按需加载的外部工具包，仅提供主伙伴的 `skill_config` 列表查询及批量启停；工具包加载/淘汰与 Skill 绑定、正文加载状态独立。

工具与工具包的说明遵循[命名与描述规范](tool-design.md#2-命名与描述)。

### 7.2 load_toolset 流程

```text
brain 返回 load_toolset
  → dispatch → toolset_loading
  → toolset_loading_started（annotation）
  → 加载 toolset 工具定义到 cache
  → tool 反馈（loaded / duplicate / unknown / 超限）
  → toolset_loading_completed（annotation）
  → toolset_state_updated（annotation，完整 loadedToolsetIds 快照）
  → dispatch（继续队列）→ context_budget → brain
                              （bindTools 用最新 loadedToolsetIds；不改 build user）
```

主伙伴和子任务各自最多同时使用 30 个工具（`HUMAN_MAX_ACTIVE_TOOLS`）。内置工具和按需加载的工具按当前角色可调用的名称去重计数。用户 Skill 说明不占名额。加载、恢复和步骤记录遵守同一权限规则，整个工具包都不可用时跳过该包。超限时按 FIFO 淘汰最早加载的外部工具包，保留本次请求的工具包。恢复时仅在过滤或淘汰改变了工具包列表时写入新快照。

| 结果                  | log                              | brain                                        |
| --------------------- | -------------------------------- | -------------------------------------------- |
| 新 toolset 加载成功   | `tool` + `toolset_state_updated` | 下轮 bindTools 含新工具；**不改** build user |
| 重复 / unknown / 超限 | 仅 `tool`                        | 工具包集合不变                               |
| 审批 / 取消           | 按 hand 规则                     | —                                            |

#### 用户共享说明技能

`load_toolset({ toolsetNames: string[] })` 只加载预注册工具包；`load_skill({ skillNames: string[] })` 只加载当前伙伴启用的用户说明。用户 Skill 不进入 `RuntimeToolsetId`、tool registry 或工具预算，两类加载请求不能互换参数。模型按名称选择用户说明，目录是唯一内容来源，配置、加载及恢复均按名称。技能目录只列当前伙伴启用项，按名称排序，仅含名称与适用场景。

- `load_skill` 经 `skill_loading` 节点调用 `UserSkillService.loadEnabled`，校验当前伙伴绑定与文件安全，读取正文及 `resourceBase`；运行态单独保存 `skills.loadedSkillNames`。正文 UTF-8 合计上限为 64 KiB，在伙伴配置和共享资产修改时预检；运行时超限明确报错，不进行遗忘或静默舍弃。
- `load_skill` 的持久化 tool 反馈只保存技能名称、加载结果及失败原因，不保存正文或内部 ID。正文和资源基址由下一次 budget / brain 前重建的唯一当前 System 说明区提供；这不是历史 ToolMessage 正文返回。内容仅是用户任务指导，不改变系统规则、审批或资源权限，不自动执行脚本、安装依赖或注册工具。
- `toolset_state_updated.payload.loadedToolsetIds` 与 `skill_state_updated.payload.loadedSkillNames` 分别保存工具包 ID 与 Skill 名称的完整快照；恢复时各自投影；不支持的旧格式或 malformed 快照跳过，不清空后续有效快照，也不妨碍读取会话历史；旧工具包选择需要按需重新加载。每次 budget / brain 前重新读取当前启用绑定和文件，覆盖而非追加说明区；编辑即时更新；停用或删除时从运行态剔除，并写入新的 Skill 名称快照；文件丢失、不安全或正文超限时明确报错。
- 正文不进入 transcript，因此 compaction 不会复制旧说明。显式开启的 `NCURATOR_E2E_OBSERVER` / 测试 `recordLlmIo` 仍可捕获实际模型请求（包括当前说明正文）；该调试记录不是会话恢复数据源。重复加载、compaction 和 resume 都只重建一份当前有效正文；被剔除的名称即使随后重新启用，也要再次加载。当前启用关系才是授权依据，历史反馈不能恢复已失效权限。
- 取舍：首次加载新正文、启用目录变化或已加载文件变化会修改第一条 SystemMessage；变化点之后的会话前缀不能保证复用，不等同于在消息数组尾部追加。绑定、文件和加载顺序不变时投影保持稳定。确定性测试不证明真实供应商缓存命中率。下游文件与终端操作仍执行原有权限检查，资源基址不扩展工作区。

主伙伴通过 `skill_config` 管理本伙伴的启用状态。清单包含已配置但文件缺失的名称。批量修改按最终选择校验并在同一事务提交，启用时校验目录与正文总量，只停用时允许释放失效配置。查询配置或读取文件不会激活说明。见[技能文件与伙伴配置](../storage/design.md#用户-skill-文件与伙伴配置)。

### 7.3 update_plan 流程

```text
brain 返回 update_plan
  → dispatch → plan
  → 校验 UPDATE_PLAN_SCHEMA
  → tool 反馈 + plan_updated（同 batch）
  → state.memory.plan 更新
  → dispatch（继续队列）→ context_budget → brain
                              （不改 build user；计划在 tool 结果中可见）
```

计划项：`{ title, status }`，`status ∈ todo | doing | done`；允许多个 `doing`。进度只统计 `done`，`doing` 表示执行中的事项。
扫描该伙伴剩余 log：**最后**一条 `plan_updated` 生效；`finalizing_started` 后投影清空 plan。

参数非法：写失败 `tool`，plan 不变，回 dispatch 继续队列。

### 7.4 bindTools 集合

每轮 brain 前，`buildAvailableTools` 合并已注册的内置工具包与本轮已加载的外部工具包，按当前角色过滤并去重，受[工具预算](#72-load_toolset-流程)约束。用户 Skill 说明不参与 bindTools。

### 7.5 工具结果投递

`hand` 把结构化结果交给工具的成功或错误渲染器。失败文本直接投递。成功文本的预算按渲染后的 Unicode 字符数计算，包含标记和换行。

- 最多 32,000 个字符直接返回。超出时完整文本写入伙伴的 `runtime/toolresult/<runId>/`，返回路径、规模、开头 6,000 和末尾 2,000 个字符。行数和 UTF-8 字节数仅描述规模。保存失败时明确报告写入错误。
- `file_read` 每页最多 2,000 行。单行只保留前 2,000 个字符并标注裁剪。按渲染预算在完整行处提前分页，提供下一行位置，避免读取长结果时再次落盘。
- 工具组、技能与计划节点直接写入各自的工具消息。图片引用随日志保存，按[多模态投影](#35-多模态投影)追加。提问与子任务的后续结果按[追加消息交接](#16-运行中追加消息的安全交接)投递。

### 7.6 审批与并行调度

`hand` 先筛查命令及非空终端输入，按审批决定执行。子任务沿用同一机制，执行前复核角色权限，人工决定返回原执行位置。审批等待期间不执行待审操作。

- 在 hand 内仅 `terminal_run`、不同会话的 `terminal_write_stdin`、`file_read`、`kb_list_documents`、`kb_search`、`read_image` 声明并行能力。每批最多 5 项。同一终端的重复操作另起一批。会话内读取与输入从预检到发送按顺序执行，中断与关闭可以打断等待。未声明的工具独占执行，前后两批不能跨越它。
- 命令审核与调度分开，终端不按命令是否只读区分并行能力。每条命令使用独立 Shell，工作目录与磁盘资源可能共享。模型应将有依赖或冲突的操作分开，后台命令让出控制权不代表执行结束。先预占容量再并发创建终端，输出取完即可返回，资源异步回收，退出应用时等待回收完成。
- 普通工具失败保留同批其他结果。取消或执行器异常时，等待已发起的同批操作结束，不启动后续批次。过程事件按实际发生时间发送，工具结果、附件和后续模型上下文按调用顺序组装。

#### 终端审批

审核模式使用本轮主模型。根据消息日志的有效窗口优先保留用户输入、问题回复与实际人工决定，另取可见助手回复和近期工具调用与结果，再按原顺序排列。消息和工具预算分别约 6,000 和 4,000 token，单条上限约 3,000 和 500，非授权记录合计最多 40 条。缺失和截断显式标记。压缩摘要只作背景，排除思考、系统提示、后台回执、终端状态和图片。当前任务与待审动作单独提供。命令说明只供展示。审核输出不合法时修复一次。单次调用超时 30 秒或发生网络异常时直接转人工。AI 明确拒绝时将原因作为失败的工具结果交给主模型。

启动审核包含平台、工作区列表、启动目录、模式、风险原因和原命令。输入审核另含启动命令、启动目录、近期输入输出和本次原文的 JSON 表示，当前目录视为未知。发送前复核会话归属、权限、工作区、调用 ID、输入内容和会话版本，审批期间发生变化即放弃发送。完全访问免 AI 与人工审核，仍校验参数、归属和权限变化。

#### 电脑操作

内置 `computer-use` 暴露只读的 `cua_get_api_reference` 和串行执行的 `cua_run_code`。说明按需查询，没有初始化或加载前置条件。关闭时两个工具保留注册，只投递 `用户已在设置中关闭了「允许 AI 操作电脑」。`。应用与直接键鼠许可由本地服务发起，复用运行审批队列，完全访问不能代答。授权完成后同一次工具调用继续。程序输出走统一文本与图片投递，不把成功回执作为业务完成的依据。

系统权限、应用访问和直接键鼠申请均支持 `guide`。发送指导时结束当前待授权的操作，保留任务与连接，不向执行器写入许可或拒绝。原 `cua_run_code` 只投递一次正常文本结果，首行说明本次未确认的权限，下一行起保留用户指导原文。无需另发用户消息或发起提问。已执行的操作不会回滚。

### 7.7 终端会话与执行资源

普通管道收集标准输出与错误输出，两者读完才结束。交互式 PTY 可跨轮保留 Shell、目录和前台程序，失败不会切换模式自动重试。直接启动的交互式 Windows PowerShell 关闭历史建议，避免回显旧输入。审批和执行共用启动目录。等待与中断行为见 [WB-TERMINAL-001](../prd/workbench.md#wb-terminal-001-终端执行)。

仅 PTY 接受非空输入，不裁剪或追加回车。macOS 原样发送，Windows 在审批前将换行规范化为 CR、退格转为 DEL。跨两次输入的 CRLF 只发送一次回车。仅成功写入更新末尾 CR 状态，中断重置，轮询和拒绝不影响状态。

进程退出与输出读完彼此独立。每次最多读取 16,000 个 UTF-16 游标单位，历史保留 100 万个单位。起点早于可读范围时报告缺失量。退出且读完末页后释放会话，未读结果最多保留 10 分钟。容量紧张时优先回收最久未用的已退出会话。主子共享容量，按身份隔离读写，达到上限时只展示该范围内可见的会话。

- 浏览器标签发现与操作限定当前执行范围，以真实 Target ID 定位；控制释放后标签归主伙伴。导航、检查响应取消，恢复与清理有时限，避免后续调用无限排队。
- sidecar 搜索与抓取共用 FIFO 串行队列；排队可取消且不计入执行超时。已提交请求取消后仍占位到完成或超时，不关闭共享进程。
- 终端并行不授予同一文件的并发写权限。文档宿主按脚本和实际路径检查占用，文件修改归属主运行。见[保存与回退](engines.md#文档的保存与回退)及[存储生命周期](../storage/design.md#5-生命周期与一致性)。

## 8. 交付与失败

### 8.1 Thought 与 Answer

| 阶段                          | UI 角色                     | log                                                                            |
| ----------------------------- | --------------------------- | ------------------------------------------------------------------------------ |
| brain 流式中、尚无 tool_calls | Answer 草稿（可转 Thought） | **尚未**写 `assistant`                                                         |
| 收到 tool_calls 分片          | Thought                     | 本轮结束由 **brain** 写 `assistant` + `toolCalls`                              |
| 无 tool_calls、流正常关闭     | Answer → 交付               | **仅** `finalizeDelivery` 写交付 `assistant`（brain 本轮不写 log `assistant`） |

**判定顺序**：Provider 无 `finish_reason` 时，仍等流关闭后再按完整响应判定。
Main **不**强制计划全部 `done` 才允许交付。

与第 2.2 节一致：过程 `assistant` 与交付 `assistant` 语义不同、writer 不同，**同一轮交付不得双写**。

### 8.2 finalizeDelivery

无 tool_calls 时 brain 调用（交付正文的**唯一**正常 log writer）：

```text
applyDeliverySideEffects
  → 汇总已写盘的 ai_file_change（不提交正式文件、不生成审核）
  → finalizing_started（annotation，清空 plan 投影）
  → 扫描交付 markdown 链接、去重检查访问，写入 `linkAccess` sidecar（不改写正文）
  → append 交付 assistant（toolCalls: []，含 linkAccess）
  → answer_completed（交付正文完成，run 尚未结束）
```

交付正文进 log **与** `ai_run.final_answer`。图返回后，`AiRunService` 在主运行真正结束时生成文件审核并发出文件产物事件，`ChatRunService` 再保存终态并发送 `run_completed`；Workbench 在 run 终态展示修改入口。文件版本与恢复清理见 [存储设计](../storage/design.md#5-生命周期与一致性)。
brain 在进入本路径前**不得**再 `appendMessageLog(assistant)`，否则续跑 `projectBrainMessagesFromLog` 会出现连续重复 AI。

### 8.3 内容安全

`content_filter` / 内容安全错误：

- 写 fallback 交付 `assistant`（说明限制 + 已保存文件列表 + 重试提示）；
- run 仍尽量 `completed`，已 `applied` 的文件变更保留。

### 8.4 失败、告警与重试

运行级失败的统一出口：`throw` → `createAiRunFailure` / `classifyThrownErrorToAiRunFailure` → **唯一** `run_failed`（`AiRunService`；`ChatRunService` 外层 catch 仅兜底未进入图的异常）。用户停止走 `cancelled`，不并入 `failed`。

#### 工具错误反馈原则

1. **校验器错误**：保留 schema／参数校验器提供的字段路径和诊断，只做排版；不人工枚举错误或重复实现校验规则。
2. **预设工具错误**：知识库未就绪、文件过大等已知条件，在产生处编写中文诊断。
3. **执行异常**：保留工具、依赖及系统已有的原始诊断，不按语言过滤、翻译或替换原因；有效错误码和上下文继续保留。
4. **最终兜底**：仅在没有有效诊断时返回 `工具 <toolName> 调用失败。`，工具名未知时使用 `工具调用失败。`。

事件、日志和模型反馈保留一致的失败原因；通用投递层直接保留原始诊断，不按报错文案分类、增删前缀或改写内容。用户取消仍按取消处理。

#### 失败码（互斥）

| `failure_code`        | 短标题（气泡 / toast）                       | `rawMessage`                               | 说明                                                  |
| --------------------- | -------------------------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| `user_cancelled`      | 已取消                                       | 可空                                       | 用户停止；事件为 `run_cancelled`                      |
| `process_interrupted` | 任务已中断，可继续对话推进                   | 可空；系统休眠时带休眠时长                 | 进程/重启/系统休眠打断                                |
| `llm_request_failed`  | 模型请求失败（已知 providerCode 时具体化）   | 稳定 code 用统一文案；原始上游详情只进日志 | 超时/断网/余额/鉴权/5xx 等，重试耗尽或不可重试后定案  |
| `output_truncated`    | 模型输出达到长度限制，可发送「继续」接着完成 | 可选                                       | `finish_reason=length`                                |
| `input_too_long`      | 当前输入超过模型上下文限制，请缩短后重试     | 可空                                       | 当前 user alone 超窗；不调 brain，日志边界见第 6.5 节 |
| `runtime_limit`       | 已达到运行上限，可继续对话推进               | 可空                                       | 图递归上限                                            |
| `internal_error`      | 运行遇到内部错误                             | **必留 detail**                            | 主动断言（如 compaction bookmark `undefined`）        |
| `unexpected_error`    | 运行失败，请重试                             | **必留**异常原文                           | 未知兜底                                              |

系统休眠/唤醒会暂停主进程，不能按模型超时处理：`powerMonitor` 记录 suspend/resume 间隔，活跃 LLM 调用跨越休眠时中断为 `SystemSuspendInterruption`，按 `process_interrupted` 落失败，`rawMessage` 写明休眠时长，不重试、不进入重试行、不自动调模型。休眠时间不计入模型调用的 5 分钟等待；只有应用持续运行时模型 5 分钟无响应，才使用 `llm_request_failed` 的 `timeout` 文案。计时器按活跃时间预算，并保留“定时器晚到”后备判断。

落库：真正失败时 `ai_run.error` = 短标题，`ai_run.failure_raw_message` = 原文；UI：气泡「失败：{title}」+「查看详情」展开 `rawMessage`（及 HTTP / providerCode）。`user_cancelled` 只保留 `cancelled` 状态和 `failure_code`，不写 `error`、不合成 `final_answer`，UI 不生成失败气泡或「已取消」正文；已有 answer 片段与 `ai_file_change` 保留。

`run_failed` 后：**run 层零自动重试**；LLM 调用层的 5 次自动重试是唯一例外，耗尽后才落 `run_failed`。Resume（第 6 节）：新建 run；log append `user`；不自动重试 failed run。

馆长模型的上游失败由服务端终止事件提供 `error` 与 `retryable`，桌面端转换成统一的 `LlmProviderError.providerCode`。`llm_request_failed` 的短标题按 providerCode 具体化，例如「上游模型超时」「上游连接中断」「上游模型服务出错」「上游模型额度不足」「上游模型鉴权失败」「上游模型限流」「模型返回内容不完整」「内容安全拦截」；`rawMessage` 使用统一文案并带上本次计费状态（已免收／已计费／待确认）及紧凑的机制事实（结束原因、是否有正文、工具调用数量），不展示上游原始金额、请求文本或 requestId。

服务端只做中转并按 `finish_reason` 结算；**客户端判断这次响应是否可用，并决定是否重试**。`billing` 只用于展示和成本提示，不作为重试门禁。

`classifyManagedLlmRetry` 驱动馆长模型的自动重试，沿用 `AI_LLM_CALL_MAX_RETRY_ATTEMPTS=5`：

- 与自定义 API 共用客户端的同一套重试决策、上限、固定等待和重试行 UI；分类器只判定是否可重试，不决定等待时间。分类信号按服务商事实输入，计费不参与判定；
- 只对 `upstream_timeout`、`upstream_interrupted`、`upstream_error`、`upstream_rate_limited`、`incomplete`、`invalid_output`、`failed`、`unavailable` 且 `retryable=true` 的失败重试；瞬时传输失败（连接中断、后端短时不可用、恢复查询不可用）用**同一 requestId** 重试并采用固定 5 秒等待，仍为 5 次（约 25 秒），服务端按 requestId 去重，不会重复执行；已 settled 的失败才用新 requestId 作为新调用重试；已计费同样可重试，可能再次计费；
- 准入前明确未受理的 429 `model_concurrency_limited` 与 409 `settlement_in_progress` 不调用上游、不冻结或消费，按统一重试等待保留原 requestId 重试；
- 已受理后返回的 `settlement_pending`、`settlement_in_progress`、`client_disconnected` 不重放；202/已受理且未结束时按原 requestId 查回或重试，不重新生成；已 settled 才用新 requestId；
- 流正常结束且存在正文或 tool-call 分片时，客户端不判失败：tool call 交给 brain 的既有修复/回错逻辑；只有「没有任何可用内容」「传输在完成前中断」才进入统一重试；
- 纯文本请求出现 tool call 属于协议违规，不重试；`content_filter` 在 tool-enabled 请求中交给 brain 生成内容安全兜底，在纯文本请求中以 `content_filter` 终止且不重试；
- `finish_reason` 缺失按 `upstream_interrupted` 处理，不当作正常完成；
- 5 次耗尽后按 `llm_request_failed` 落失败气泡，显示统一短标题和计费状态，由用户重新发送或 resume。

模型失败和重试界面不展示单次调用是否计费或是否待确认；结算状态仍在内部结果与恢复逻辑中保留。重试界面只对连接故障使用连接不稳定文案，仍展示重试次数；余额或账户门禁保留真实原因和充值指引。

#### LLM 调用层重试

工具调用模式下，正常结束后既没有非空白正文，也没有可执行或待修复的工具调用时，按 `invalid_output` 重试本次模型请求。重试耗尽后报告失败，不生成空白交付，也不重放已执行的工具。内容过滤和输出截断保留各自的结束语义。

`classifyLlmRetry`（自定义 API）与 `classifyManagedLlmRetry`（馆长）由同一重试循环驱动，沿用 `AI_LLM_CALL_MAX_RETRY_ATTEMPTS=5` 和固定 5 秒的 `AI_LLM_CALL_RETRY_INTERVAL_MS`，退避时间不再由分类器决定。前者按 HTTP/provider code/异常类型分类，后者信任服务端稳定 `retryable` 作为准入/终态信号，并额外把已受理后的 `settlement_pending`、`settlement_in_progress`、`client_disconnected` 视为不可重放；明确未受理的馆长准入拒绝为可重试。`billing` 不参与重试判定。

浏览器 Stagehand 的馆长调用（browser_use）不经 `runLlmCallWithActivity`，由 `StagehandLangChainClient` 为每次逻辑调用创建独立 invocation，并复用 `runLlmAttempts` 的同一固定等待、5 次上限和取消语义；已结算失败的后续尝试使用新 requestId，未受理的准入拒绝保留原 requestId。

| 优先级 | 信号 | 判定 |
| --- | --- | --- |
| 1 | HTTP status | 401/402/403 → 不重试；408/429/500/502/503/504 → 可重试（有上限），每次重试固定等待 5 秒 |
| 2 | providerCode / type | `insufficient_balance`、`quota_exceeded`、`invalid_api_key`、`authentication_error` 等不重试。`rate_limit_exceeded`、`timeout`、`request_timeout`、`server_error`、`service_unavailable`、`invalid_output`、`resource_exhausted` 等可重试，沿用同一固定 5 秒等待 |
| 3 | 类型信号 | `constructor.name` 为 `APIConnectionError` / `APIConnectionTimeoutError`，或 `error.name === 'TimeoutError'`（含一层 `cause`）→ 可重试，沿用同一固定 5 秒等待；馆长瞬时传输失败用同一 requestId 去重 |
| 4 | unknown | **不重试**；不匹配文案 |

馆长未受理拒绝（429 `model_concurrency_limited`、409 `settlement_in_progress`）在准入阶段由 `ManagedAdmissionRejection` 标记为可重试，使用同一固定 5 秒等待和原 requestId；其它 409 及未知 429 不纳入该入口。

#### 告警（不停跑）

| 场景                       | 行为                                                |
| -------------------------- | --------------------------------------------------- |
| brain 无 usage、资料校验等 | `run_warning`；**不改** `ai_run.status`，不结束 run |
| 审批拒绝                   | hand 写失败 `tool`；继续 dispatch / brain           |

#### 场景对照

| 场景                     | `failure_code` / 行为          | log / brain                          |
| ------------------------ | ------------------------------ | ------------------------------------ |
| 用户停止                 | `user_cancelled` / `cancelled` | 已写段保留；repair 悬空 tool_calls   |
| 应用重启                 | `process_interrupted`          | 活动 run 标记 failed；不自动调模型   |
| 系统休眠/唤醒            | `process_interrupted`          | 中断活跃调用；不重试；文案带休眠时长 |
| 输出截断                 | `output_truncated`             | 写半截 `assistant` 后失败；可 resume |
| 图递归上限               | `runtime_limit`                | 可 resume                            |
| 当前 user 超窗           | `input_too_long`               | 不调 brain；日志边界见第 6.5 节      |
| 模型请求失败             | `llm_request_failed`           | 可 resume；详情保留原文              |
| compaction bookmark 丢失 | `internal_error`               | **硬停**，禁止回 budget 空转         |
| 审批拒绝                 | hand 写失败 `tool`             | 继续 dispatch / brain                |

### 8.5 与存储的关系

| 数据                          | run 失败后                                               |
| ----------------------------- | -------------------------------------------------------- |
| `chat_session_message_log`    | append-only，已写行保留                                  |
| `ai_file_change`（`applied`） | 保留，Workbench 可预览/回退                              |
| `ai_run.partial_answer`       | 仅 UI 草稿，丢弃不参与恢复                               |
| 文件会话与审核                | 失败或取消仍触发主运行收尾；版本保留与恢复约束见[存储设计](../storage/design.md#文件确认收尾与恢复) |

---

## 附录：关键代码索引

| Concern        | 路径                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| Graph          | `src/main/services/ai/human/graph/humanGraph.ts`                                         |
| Log 投影       | `src/main/services/ai/human/memory/brainMessageProjection.ts`                            |
| Log → 消息     | `src/main/services/ai/human/memory/conversationLogMessages.ts`                           |
| 过程 tail 投影 | `src/main/services/ai/human/memory/transcript.ts`                                        |
| 多模态         | `src/main/services/ai/human/memory/multimodal.ts`                                        |
| Build user     | `src/main/services/ai/human/prompts/brain.ts`                                            |
| 工作区指令     | `src/main/services/ai/human/workspaceInstructions.ts` + `workspaceInstructionContext.ts` |
| Compaction     | `src/main/services/ai/human/node/contextCompactionNode/`                                 |
| Log 存储       | `src/main/services/storage/domains/ChatMessageLogStore.ts`                               |
| Resume         | `src/main/services/ai/ChatRunService.ts`                                                 |
| 交付           | `src/main/services/ai/human/node/brainNode/finalizeDelivery.ts`                          |
| UI 过程投影    | `src/renderer/src/components/workbench/messageLogProjection.ts`                          |
| 工具 registry  | `src/main/services/ai/human/tools/registry.ts`                                           |
