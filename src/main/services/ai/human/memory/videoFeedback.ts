import { HumanMessage } from '@langchain/core/messages'
import type { ChatMessageContentNode } from '../../../../../shared/types'
import { groupVideoFeedback, videoFeedback } from '../../../../../shared/videoFeedback'
import { videoScreenshotLine } from '../prompts/referenceScope'
import { createImageReferenceBlock } from './multimodal'

export const videoFeedbackUserMessage = (
  content: string,
  nodes: ChatMessageContentNode[] = []
): HumanMessage => {
  const frames = groupVideoFeedback(videoFeedback(nodes)).flatMap(({ notes }) => notes)
  if (!frames.length) return new HumanMessage(content)

  // Each generated reference follows its opinion. Work backwards so the same literal
  // line in user text cannot consume the screenshot. Never read paths from the text.
  const blocks: Exclude<HumanMessage['content'], string> = []
  let end = content.length
  for (const frame of frames.reverse()) {
    const line = videoScreenshotLine(frame)
    const index = content.lastIndexOf(line, end - line.length)
    if (index < 0) throw new Error('视频意见缺少对应的截图引用')
    const tail = content.slice(index + line.length, end)
    if (tail) blocks.push({ type: 'text', text: tail })
    blocks.push(
      createImageReferenceBlock({
        path: frame.screenshotPath,
        mimeType: 'image/png',
        ...frame.screenshotSize
      })
    )
    end = index
  }
  blocks.push({ type: 'text', text: content.slice(0, end) })
  return new HumanMessage({
    content: blocks.reverse(),
    additional_kwargs: { ncurator_user_message: true }
  })
}
