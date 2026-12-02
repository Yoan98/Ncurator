import {
  renderVideoEditModelResult,
  renderVideoExportModelResult
} from '../../shared/modelToolResultRenderers'
import type { HumanToolSpec } from '../types'
import { createStaticExecutionMetaResolver, readStringArg } from '../utils/toolSpecUtils'
import {
  videoClipEditSchema,
  videoVisualEditSchema,
  videoAudioEditSchema,
  videoExportSchema
} from './toolSchemas'
import type { ClipEditInput, VisualEditInput, AudioEditInput, ExportInput } from './toolSchemas'

const meta = createStaticExecutionMetaResolver({
  mutability: 'mutating',
  getResourceKey: (args) =>
    readStringArg(args, 'editPath') ||
    readStringArg(args, 'outputPath') ||
    readStringArg(args, 'outputDir'),
  defaultResourceKey: 'video'
})
export const VIDEO_CLIP_TOOL_SPEC: HumanToolSpec<
  ClipEditInput,
  'video_clip_edit',
  'video-editing'
> = {
  name: 'video_clip_edit',
  familyId: 'video-editing',
  toolsetIds: ['video-editing'],
  inputSchema: videoClipEditSchema,
  promptSpec: {
    name: 'video_clip_edit',
    description: '创建或调整剪辑工程，编排时间线对象，编辑素材选段、播放速度和跟随关系。'
  },
  resolveExecutionMeta: meta,
  modelResult: { renderSuccess: renderVideoEditModelResult }
}
export const VIDEO_VISUAL_TOOL_SPEC: HumanToolSpec<
  VisualEditInput,
  'video_visual_edit',
  'video-editing'
> = {
  name: 'video_visual_edit',
  familyId: 'video-editing',
  toolsetIds: ['video-editing'],
  inputSchema: videoVisualEditSchema,
  promptSpec: {
    name: 'video_visual_edit',
    description: '调整指定对象的构图、遮罩、画面效果和转场，创建或修改文字与字幕。'
  },
  resolveExecutionMeta: meta,
  modelResult: { renderSuccess: renderVideoEditModelResult }
}
export const VIDEO_AUDIO_TOOL_SPEC: HumanToolSpec<
  AudioEditInput,
  'video_audio_edit',
  'video-editing'
> = {
  name: 'video_audio_edit',
  familyId: 'video-editing',
  toolsetIds: ['video-editing'],
  inputSchema: videoAudioEditSchema,
  promptSpec: {
    name: 'video_audio_edit',
    description: '调整片段原声、独立音轨及总输出的音量和效果，支持音画分离与同步。'
  },
  resolveExecutionMeta: meta,
  modelResult: { renderSuccess: renderVideoEditModelResult }
}
export const VIDEO_EXPORT_TOOL_SPEC: HumanToolSpec<ExportInput, 'video_export', 'video-editing'> = {
  name: 'video_export',
  familyId: 'video-editing',
  toolsetIds: ['video-editing'],
  inputSchema: videoExportSchema,
  promptSpec: {
    name: 'video_export',
    description: '从剪辑工程导出视频、音频或字幕，支持区间预览，也可从工程或原素材提取检查帧。'
  },
  resolveExecutionMeta: meta,
  modelResult: { renderSuccess: renderVideoExportModelResult }
}
export const VIDEO_EDITING_TOOL_SPECS = [
  VIDEO_CLIP_TOOL_SPEC,
  VIDEO_VISUAL_TOOL_SPEC,
  VIDEO_AUDIO_TOOL_SPEC,
  VIDEO_EXPORT_TOOL_SPEC
] as const
