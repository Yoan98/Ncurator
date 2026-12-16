# Tool Design

## 1. 设计原则

AI 通过工具操作本地环境。工具应像「手」：模型指定**位置（锚点）**和**意图（动作）**，工具执行并返回**下一步决策所需的最小可靠反馈**。工具契约（schema + 结果形态）是模型唯一能依赖的语义来源。

1. **锚点，非重建** — 读写通过稳定引用（nodeId、路径、行号等）定位；不要求模型一次生成深层结构树。
2. **读写分离、职责单一** — 发现用 read，变更用 write；同一领域少量工具 + `operation` 区分，不为小能力膨胀工具数。
3. **Schema 即契约** — 参数扁平、语义必填、字段带 describe；校验失败返回可修复错误，不做语义猜测。模型偶发把嵌套 object/array 再编码成 JSON 字符串时，brain 在原始参数校验失败后经统一的 `normalizeToolCallArgs` 展开，不改变业务校验语义。
4. **结果双通道** — 结构化结果是真相；面向模型的文本是投影，不承担 ID / 锚点解析职责。工具级成败只放在 `ToolCallResult.ok`（由返回 payload 是否含 `error` 推导）；工具 `return` 的领域 payload **不得**再带 `ok` / `success`。
5. **原子与可预期** — 一次调用一个 operation；成功或整次失败；同类输入语义稳定。
6. **描述声明边界，不教流程** — toolset / tool 描述只说明能做什么、不能做什么；组合策略由模型自主决定。
7. **工具简单可理解** — 作者语言贴近模型对领域的心智模型，所用即所想。
8. **写回只给新锚点，验证靠再读** — 写工具只返回继续写所需的 id；对错由后续 read 确认，不返回变更清单或整页 readback。
9. **非必要字段不要设计** — 结构化 output 不回显入参已有字段（如 `sourcePath`）；只保留模型继续决策所需的最小字段。

---

## 2. 描述分层

| 层                                            | 写什么                               | 不写什么                                   |
| --------------------------------------------- | ------------------------------------ | ------------------------------------------ |
| `toolset.description`                         | 该工具包覆盖的能力域                 | 工具调用顺序、跨工具编排                   |
| Skill 的 `name` / `description`               | 用户说明适用场景，供按需发现         | 不自动注册工具或扩大权限                   |
| `tool promptSpec.description`                 | 单工具能力边界与限制                 | 字段表、JSON 结构、跨工具下一步、先 A 后 B |
| `inputSchema` 字段 `.describe()`              | 参数语义、单位、缺省、格式、数量上限 | —                                          |
| `toolSchemas` / `outputTypes.ts` 输出 TS 类型 | 结构化结果字段语义（内部真相）       | 不在 `promptSpec` 重复；不暴露给模型       |

模型可见契约 = `promptSpec` + `inputSchema`（经 LangChain bindTools 暴露）。内部 TS 输出类型供执行层与契约测试，不经 prompt 暴露。

用户共享 Skill 是说明文件资产，不是 `HumanToolSpec` 或注册工具包。`load_toolset({ toolsetNames: string[] })` 按稳定名称启用预注册工具包，`load_skill({ skillNames: string[] })` 按唯一名称加载当前有效绑定的说明。两个入口均使用各自 System 目录提供的名称；工具包名称沿用 `docx-read` 等注册键，与内部工具包 ID 同值，不另建映射，也不使用 UI 显示名。Skill 的伙伴配置按内部身份关联，模型发现、调用和加载状态仍按名称保存；身份不进入正文和提示词；工具包内部 ID 用于状态和恢复，工具预算和 FIFO 淘汰仅针对工具包。用户说明不能新增工具、自动执行脚本、加载依赖或扩大权限。技能目录仅展示名称与简介，已加载正文使用带 name / resourceBase 元数据的独立 skill 块，统一排在 System 末尾的工具组之后。加载反馈持久化名称 / 状态；正文和资源基址仅投递到每轮重建的当前说明区，不重复写入历史 tool 消息，避免压缩或恢复复活失效指令。当前绑定重校验、64 KiB 正文总预算、恢复和缓存取舍见 [Human Harness](human-harness.md#72-load_toolset-流程)。

---

### Skill 配置

按需工具包 `skill-management`（显示名「skill 管理」）只包含 `skill_config`，仅主伙伴可调用，计入工具预算。输入按 action 区分：`{ action: "list" }` 只读查询全部；`{ action: "update", skills: [{ name, enabled }] }` 批量修改当前伙伴指定名称，保留其他选择及其他伙伴配置。不提供单项查询或旧参数入口；空数组、重复名称及非法组合拒绝。

查询返回名称与 enabled，包含目录发现项及已配置但缺失的名称；状态表示配置，不保证文件有效。模型反馈逐行 `- weekly-report：已启用`，不加标题；超长清单复用结果文件机制。修改按最终完整选择校验并在同一事务提交；启用须读取有效目录且合计正文不超过 64 KiB，批次中先释放再新增不会因中间状态超限。只停用时允许释放损坏或缺失的配置。任一项失败则整批不变。成功结果为 `{}`，沿用普通确认反馈「修改成功。」；失败保留具体原因与受影响伙伴名称。

模型用现有文件和终端工具创建、读取、修改 Skill；应用自动发现，不需要登记或同步调用。`load_skill` 按名称加载正文，读文件和查配置不激活说明。System 的「本机信息与文件约定」提供实际 Skill 根目录及最小结构/格式，时间标签为「时区」「本地时间」。文件与配置一致性见存储设计。

## 3. HumanToolSpec 结构

每个工具族在 `toolSchemas.ts` 定义入参 schema 和输入类型，在 `toolSpecs.ts` 引用 schema、声明工具说明与结果渲染器，并导出该族的规格列表供 registry 注册。结构化输出类型放在 `toolSchemas.ts` 或同目录的 `outputTypes.ts`。

```text
Toolset（builtin / external）
  └─ Tool（HumanToolSpec）
       ├─ inputSchema                  参数校验 + 模型可见输入契约
       ├─ toolSchemas / outputTypes    结构化真相（TS + 契约测试）
       ├─ promptSpec                   暴露给模型的最小契约
       └─ modelResult                  投影为模型可读文本，再走统一投递管道
```

```typescript
HumanToolSpec = {
  name,                    // RuntimeToolName
  familyId,                // AiToolFamilyId
  toolsetIds[],              // 归属工具包
  inputSchema,             // zod
  promptSpec,              // { name, description }
  modelResult: {
    renderSuccess,
    renderError?           // 缺省走通用错误渲染
  }
}
```

**registry 完整性**：`ALL_TOOL_SPECS` 须覆盖全部 `RuntimeToolName`；编译期 `MissingToolSpecName extends never` 断言。每个工具必须提供 `modelResult.renderSuccess`。

**family 组织**：docx / pdf / ppt / excel / text-file / kb / web / terminal / agent-control 等；`getToolSpec(name, platform?)` 为唯一查表入口（terminal_run 可按平台变体）。

单工具完整输入、输出与渲染例子由契约源码维护，使用 `pnpm doc:ai-tool-prompt-audit` 按需生成对照，生成产物不入库。

---

## 4. 参数规范化

### 4.1 normalizeToolCallArgs

brain 先按工具 schema 校验原始参数。校验通过时保留原值，包括文件正文中完整的 JSON 文本。校验失败或由节点自行校验时，再调用 `normalizeToolCallArgs`。

- 递归展开「被 JSON 字符串化的 object/array」（最多 3 层 unwrap）；
- 普通 prose、路径、非容器标量**不改写**；
- 开放括号不完整的 fragment 不强行 jsonrepair。

brain 在 schema 校验失败后允许做一次受 schema 约束的基础类型修复：只有 issue 明确指出目标字段期望
`boolean`，且实际值是字符串 `true` / `false`（允许首尾空格和大小写差异）时，才转换为真正的
boolean 并重新校验。修复成功后按正常工具调用执行，不产生校验错误反馈；其他字符串、数字和语义值不做猜测，
仍按原 schema 错误处理。修复规则集中在共享参数层，工具不单独实现类型兜底。

### 4.2 节点自有校验

| 工具                          | brain schema 校验                 | 校验方                                  |
| ----------------------------- | --------------------------------- | --------------------------------------- |
| `load_toolset` / `load_skill` | `inputSchema.safeParse`（strict） | brain；节点分别解析工具组名称与技能名称 |
| `update_plan`                 | **跳过**                          | `plan` 节点                             |
| 其余                          | `inputSchema.safeParse`           | brain → 失败写 ToolMessage 反馈         |

跳过 schema 的工具仍走 `normalizeToolCallArgs`。

参数失败统一保留校验器的字段路径和诊断，节点自有校验同样复用公共格式化；错误来源、语言与兜底规则见 [Human Harness 工具错误反馈原则](human-harness.md#工具错误反馈原则)。

---

## 5. 统一结果投递

工具执行 → 结构化 `ToolCallResult` → `modelResult.render*` → `renderedText`；成功结果的**整段文本**按以下规则处理，失败结果经错误渲染后直接投递：

| 条件                                   | 行为                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| > 51,200 UTF-8 bytes **或** > 2,000 行 | `ok: false`，提示缩小范围                                                                                         |
| 否则 > 32,000 字符                     | 全文落盘 `userData/partners/{id}/runtime/toolresult/<runId>/` 目录，返回 head/tail 预览 + 路径 + `file_read` 指引 |
| 否则                                   | 整段直出 ToolMessage                                                                                              |

实现：`buildModelToolResultDelivery`（`shared/modelToolResult.ts`）。
预览常量：`HEAD=6000` chars，`TAIL=2000` chars。

### 5.1 生产者有界读取

搜索、列表和文件读取在工具执行层限制结果范围，通过分页或数量上限控制单次返回；参数和缺省值由各工具 schema 维护。生产者有界读取与上述 delivery 大小守卫分别生效。

---

## 6. 渲染格式族

每个工具保留独立 `renderSuccess`，内部复用 `renderFamilies/` 共享块：

| 族                    | 典型工具                                        | 格式要点                                              |
| --------------------- | ----------------------------------------------- | ----------------------------------------------------- |
| **A** 纯 prose        | 各类 edit / mutation；`terminal_stop`           | 单行确认，如文件已更新 / 会话已停止                   |
| **B** XML envelope    | `file_read`、`pdf_read_pages`、`read_image`     | `<file path="…">` + 行号或正文                        |
| **C** 终端流 + marker | `terminal_run`、`terminal_read`                 | 输出正文 + `[status: …]` 等方括号标记                 |
| **D** 分组纯文本      | search / list / outline；`web_search`（search） | 标题 + 分组列表；SERP 用 rank / title / url / snippet |
| **E** Markdown/Web    | `web_search`（fetch）、`browser_use`（extract） | 不可信内容前缀 + Markdown 正文                        |

`terminal_run` 的失败结果由 `modelResult.renderError` 单独投影：并发上限渲染可回收的会话清单（`terminalId`、命令、运行时长），其余错误回退通用错误渲染。

### 6.1 控制类工具

| 工具                | 渲染要点                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `load_toolset`      | 由 `toolset_loading` 节点直接写 ToolMessage（loaded / duplicate / unknown / evicted 摘要），不走 `buildModelToolResultDelivery` |
| `load_skill`        | 由 `skill_loading` 节点反馈名称 / 状态，当前正文由 System 说明区提供，不写入历史 tool 消息                                      |
| `update_plan`       | 由 `plan` 节点直接写 ToolMessage（计划项列表 `[status] title`），不走 `buildModelToolResultDelivery`                            |
| `read_image`        | 路径列表 + 尺寸；`images[]` 进 log 供多模态（human-harness 第 3.5 节）                                                          |
| `ask_user_question` | 立即返回自然语言回执，交互 ID 用于内部关联。后续按题追加问题和可读答案 |
| `delegate_to_subagent` | 立即返回包含伙伴名称的自然语言回执。任务 ID 用于内部关联，后台在回执持久化后启动，结果和产物通过追加消息投递 |

### 6.2 写工具输出

写成功使用简短确认或继续操作所需的新锚点，不返回 diff 全文；模型通过 read 验证。

## 7. 执行与 hand 节点

```text
hand 收到 call batch
  → terminal_run 副作用规则判断（未命中则默认通过）
  → 命中项由本次主模型做一次结构化 AI 审核（传入本次任务、用户默认工作区目录、平台、终端默认启动目录和 commandId + command）
  → AI 未自动通过的项进入人工批量审批（整批执行前）
  → 执行 tool runtime
  → buildModelToolResultDelivery
  → append ToolMessage + log tool
  → 同一 assistant 的全部 tool 结果齐全后：append 多模态 HumanMessage
  → dispatch 继续消费调用队列
  → 队列清空后进入 context_budget
```

- 工具失败：`renderError` 或通用错误 → `ok: false` ToolMessage。
- 图片 ref 写入 log `tool.images[]`，不进 ToolMessage 正文。

---

### 7.1 子任务与审批

主子共用工具链和审核，子任务的能力限制在执行层持续生效，不因加载工具包或 skill 而解除。人工决定返回原执行位置，待审操作在允许前不执行。子会话的派发、续接与生命周期见 [Human Harness](human-harness.md#17-子会话与派发)。

子任务交付走公共 modelResult 和大小守卫；各工具参数由 schema 维护。

### 电脑操作

内置 `computer-use` 暴露只读的 `cua_get_api_reference` 和串行执行的 `cua_run_code`。说明按需查询，没有初始化或加载前置条件。关闭时两个工具保留注册，只投递 `用户已在设置中关闭了「允许 AI 操作电脑」。`。应用与直接键鼠许可由本地服务发起，复用运行审批队列，完全访问不能代答。授权完成后同一次工具调用继续。程序输出走统一文本与图片投递，不把成功回执作为业务完成的依据。

系统权限、应用访问和直接键鼠申请均支持 `guide`。发送指导时结束当前待授权的操作，保留任务与连接，不向执行器写入许可或拒绝。原 `cua_run_code` 只投递一次正常文本结果，首行说明本次未确认的权限，下一行起保留用户指导原文。无需另发用户消息或发起提问。已执行的操作不会回滚。

### 7.2 执行资源范围

- 浏览器标签发现与操作限定当前执行范围，以真实 Target ID 定位；控制释放后标签归主伙伴。导航、检查响应取消，恢复与清理有时限，避免后续调用无限排队。
- sidecar 搜索与抓取共用 FIFO 串行队列；排队可取消且不计入执行超时。已提交请求取消后仍占位到完成或超时，不关闭共享进程。
- 受控文件按 ownerRunId 归属主运行，Office 工作态持排他租约。版本、备份与审核的保留清理见 [存储设计](../storage/design.md#5-生命周期与一致性)。

## 附录：关键代码索引

| Concern     | 路径                                                                               |
| ----------- | ---------------------------------------------------------------------------------- |
| Registry    | `src/main/services/ai/human/tools/registry.ts`                                     |
| 类型        | `src/main/services/ai/human/tools/types.ts`                                        |
| 投递管道    | `src/main/services/ai/human/shared/modelToolResult.ts`                             |
| 阈值 / 落盘 | `src/main/services/ai/human/shared/toolResultPersistence.ts`                       |
| 参数展开    | `src/main/services/ai/human/shared/toolArgsNormalize.ts`                           |
| 渲染族      | `src/main/services/ai/human/shared/modelToolResultRenderers.ts`、`renderFamilies/` |
| hand 执行   | `src/main/services/ai/human/node/handNode/index.ts`                                |
