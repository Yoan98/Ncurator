export const COMPACTION_SYSTEM_PROMPT = `你正在执行上下文压缩。请生成一份交接摘要，供另一个模型继续当前任务。

包括：
- 当前进度和已经做出的关键决策
- 重要背景、约束和用户偏好
- 尚未完成的工作及明确的下一步
- 继续工作所需的关键数据、示例或引用

保持简洁、结构清晰，重点帮助后续模型顺利继续工作。`

export const wrapCompactionCheckpointContent = (summary: string): string =>
  `另一个模型已经开始处理这项任务，并生成了以下工作摘要。
你可以继续使用已有的工具状态。请基于已经完成的工作继续，
避免重复劳动。

以下是该模型生成的摘要：
${summary}`
