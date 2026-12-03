import { z } from 'zod/v4'

const localPathSchema = z.string().trim().min(1).describe('本地绝对路径')
const editPathSchema = localPathSchema.describe('可编辑工程 JSON 的绝对路径')
const objectIdSchema = z.string().trim().min(1).describe('工程中的对象 ID')
const secondsSchema = z.number().nonnegative().describe('时间，单位秒')
const timelineTimeSchema = secondsSchema.describe('工程时间，单位秒')
const durationSchema = z.number().positive().describe('时长，单位秒')
const frameRateSchema = z
  .string()
  .regex(/^\d+(?:\/\d+)?$/)
  .refine((value) => {
    const [numerator, denominator = 1] = value.split('/').map(Number)
    return (
      Number.isSafeInteger(numerator) &&
      Number.isSafeInteger(denominator) &&
      numerator > 0 &&
      denominator > 0 &&
      numerator / denominator <= 120
    )
  }, '帧率须为大于 0、至多 120 的整数或分数')
  .describe('每秒帧数，如 30 或 30000/1001，最高 120')

const dimensionsSchema = z
  .object({
    width: z.number().int().min(2).max(8192).describe('宽度，单位像素'),
    height: z.number().int().min(2).max(8192).describe('高度，单位像素')
  })
  .strict()
export const canvasSchema = dimensionsSchema.extend({ fps: frameRateSchema })
export const rangeSchema = z
  .object({
    start: secondsSchema.describe('区间起点，秒，包含'),
    end: secondsSchema.describe('区间终点，秒，不包含')
  })
  .strict()
  .refine(({ start, end }) => end > start, 'end must exceed start')
const sourceRangeSchema = rangeSchema.describe('原素材的时间区间 [start,end)')
const timelineRangeSchema = rangeSchema.describe('工程时间区间 [start,end)')

const trackSchema = z
  .string()
  .regex(/^[VA][1-9]\d*$/)
  .describe('V1、V2…由下至上，A1、A2…同时混音')
const videoTrackSchema = z
  .string()
  .regex(/^V[1-9]\d*$/)
  .describe('画面轨道，如 V1')
const audioTrackSchema = z
  .string()
  .regex(/^A[1-9]\d*$/)
  .describe('音频轨道，如 A1')
const rippleField = z.boolean().optional().describe('顺移同轨后续对象，默认 false')
const followFields = {
  followId: objectIdSchema.optional().describe('跟随的片段 ID，省略时固定在工程时间'),
  followRate: z.boolean().optional().describe('随关联片段变速，默认 true')
}
const sourceClipFields = {
  path: localPathSchema.describe('素材文件的绝对路径'),
  sourceRange: sourceRangeSchema
    .optional()
    .describe('音视频素材的时间区间 [start,end)，省略时取全长'),
  duration: durationSchema.optional().describe('仅静态图片必填，指定显示秒数'),
  includeAudio: z.boolean().optional().describe('保留视频原声，默认 true')
}

const easingField = z
  .enum(['linear', 'hold', 'ease-in', 'ease-out', 'ease-in-out'])
  .optional()
  .describe('到下一关键帧的插值方式，默认 linear')
const keyframeTimeSchema = secondsSchema.describe('距对象起点的秒数')
const hasIncreasingTimes = (points: { at: number }[]) =>
  points.every((point, index) => index === 0 || point.at > points[index - 1].at)

const animatedNumberSchema = (value: z.ZodNumber) =>
  z.union([
    value,
    z
      .array(z.object({ at: keyframeTimeSchema, value, ease: easingField }).strict())
      .min(1)
      .refine(hasIncreasingTimes, '关键帧时间必须严格递增')
  ])
export const rateSchema = z
  .union([
    z.number().positive(),
    z
      .array(
        z
          .object({
            sourceOffset: secondsSchema.describe('距素材入点的秒数，首点为 0，严格递增'),
            rate: z.number().positive().describe('该点播放倍速，相邻点按素材时间线性插值')
          })
          .strict()
      )
      .min(1)
      .refine(
        (points) =>
          points[0]?.sourceOffset === 0 &&
          points.every(
            (point, index) => index === 0 || point.sourceOffset > points[index - 1].sourceOffset
          ),
        'Source offsets must increase from zero'
      )
  ])
  .describe('固定倍速或变速曲线，1 为原速')

export const videoClipEditSchema = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('create').describe('新建剪辑工程'),
      editPath: editPathSchema,
      canvas: canvasSchema.optional().describe('画布尺寸与帧率，省略时取首个视频，无视频时必填'),
      clips: z
        .array(z.object(sourceClipFields).strict())
        .min(1)
        .optional()
        .describe('在 V1 依次拼接的素材')
    })
    .strict(),
  z
    .object({
      operation: z.literal('canvas').describe('调整工程画布与帧率'),
      editPath: editPathSchema,
      canvas: canvasSchema
    })
    .strict(),
  z
    .object({
      operation: z.literal('insert').describe('将素材放入指定轨道'),
      editPath: editPathSchema,
      items: z
        .array(
          z
            .object({
              ...sourceClipFields,
              track: trackSchema,
              at: timelineTimeSchema.optional().describe('操作前的工程秒数，省略时追加到该轨末尾'),
              ...followFields
            })
            .strict()
        )
        .min(1)
        .describe('插入项，开启顺移时同点素材按数组顺序排列'),
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('split').describe('拆分对象，左段沿用原 ID，返回右段 ID'),
      editPath: editPathSchema,
      id: objectIdSchema,
      at: timelineTimeSchema
    })
    .strict(),
  z
    .object({
      operation: z.literal('trim').describe('调整素材入出点，保持对象的工程起点'),
      editPath: editPathSchema,
      id: objectIdSchema,
      sourceRange: sourceRangeSchema,
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('remove').describe('移除指定对象及跟随内容'),
      editPath: editPathSchema,
      ids: z.array(objectIdSchema).min(1).describe('待移除的对象 ID'),
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('move').describe('移动对象及跟随内容'),
      editPath: editPathSchema,
      id: objectIdSchema,
      at: timelineTimeSchema,
      track: trackSchema.optional(),
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('duplicate').describe('复制对象及跟随内容，返回副本 ID'),
      editPath: editPathSchema,
      id: objectIdSchema,
      at: timelineTimeSchema,
      track: trackSchema.optional(),
      count: z.number().int().positive().optional().describe('连续副本数，默认 1'),
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('replace').describe('替换单个对象的素材，保留时长、构图和声音设置'),
      editPath: editPathSchema,
      id: objectIdSchema,
      path: localPathSchema.describe('替换素材的绝对路径'),
      sourceRange: sourceRangeSchema.optional()
    })
    .strict(),
  z
    .object({
      operation: z.literal('speed').describe('调整播放速度或倒放'),
      editPath: editPathSchema,
      id: objectIdSchema,
      rate: rateSchema,
      reverse: z.boolean().optional().describe('倒放，速率曲线仍按正向素材时间定义，默认 false'),
      preservePitch: z.boolean().optional().describe('变速时保持音高，默认 true'),
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('freeze').describe('将视频对象定格在指定素材帧'),
      editPath: editPathSchema,
      id: objectIdSchema,
      sourceAt: secondsSchema.describe('定格帧在原素材中的秒数'),
      duration: durationSchema,
      ripple: rippleField
    })
    .strict(),
  z
    .object({
      operation: z.literal('bind').describe('按当前工程位置建立或解除跟随'),
      editPath: editPathSchema,
      id: objectIdSchema,
      followId: objectIdSchema.nullable().describe('跟随的片段 ID，null 解除跟随'),
      followRate: followFields.followRate
    })
    .strict()
])

const boxSchema = z
  .object({
    x: z.number().describe('左边缘的横坐标'),
    y: z.number().describe('上边缘的纵坐标'),
    width: z.number().positive().describe('宽度比例'),
    height: z.number().positive().describe('高度比例')
  })
  .strict()
const cropSchema = boxSchema.refine(
  ({ x, y, width, height }) => x >= 0 && y >= 0 && x + width <= 1.000001 && y + height <= 1.000001,
  'Box exceeds source'
)
const cropField = cropSchema.optional().describe('相对原素材的裁切框，左上为原点，边界在 0–1 内')
const placementField = boxSchema
  .optional()
  .describe('相对输出画布的归一化放置框，左上为原点，允许超出边界')
const transformKeyframeSchema = z
  .object({
    at: keyframeTimeSchema,
    crop: cropField,
    placement: placementField,
    ease: easingField
  })
  .strict()
  .refine(
    ({ crop, placement }) => crop !== undefined || placement !== undefined,
    '构图关键帧至少提供 crop 或 placement'
  )

export const transformSchema = z
  .object({
    crop: cropField,
    placement: placementField,
    fit: z
      .enum(['contain', 'cover'])
      .optional()
      .describe('contain 完整显示并留边（默认），cover 填满放置框并裁去超出部分'),
    rotation: animatedNumberSchema(z.number())
      .optional()
      .describe('旋转角度或角度关键帧，正值顺时针'),
    opacity: animatedNumberSchema(z.number().min(0).max(1))
      .optional()
      .describe('不透明度或不透明度关键帧，0 透明，1 不透明'),
    mask: z
      .object({
        shape: z.enum(['rectangle', 'ellipse', 'rounded']).describe('矩形、椭圆或圆角矩形'),
        radius: z.number().min(0).max(0.5).optional().describe('圆角半径占短边的比例，默认 0.08')
      })
      .strict()
      .nullable()
      .optional()
      .describe('画面遮罩，null 清除'),
    keyframes: z
      .array(transformKeyframeSchema)
      .refine(hasIncreasingTimes, '关键帧时间必须严格递增')
      .optional()
      .describe('按时间递增的裁切或放置关键帧')
  })
  .strict()

const colorSchema = z
  .string()
  .regex(/^#[a-f\d]{6}([a-f\d]{2})?$/i)
  .describe('颜色，格式为 #RRGGBB 或 #RRGGBBAA')
export const styleSchema = z
  .object({
    fontFamily: z.string().min(1).optional().describe('字体名称'),
    fontSize: z.number().positive().optional().describe('原画布上的字号，单位像素'),
    color: colorSchema.optional().describe('文字颜色，默认白色'),
    background: colorSchema.optional().describe('文字框背景色，默认透明'),
    strokeColor: colorSchema.optional().describe('文字描边颜色'),
    strokeWidth: z.number().nonnegative().optional().describe('描边宽度，原画布像素，0 关闭'),
    align: z.enum(['left', 'center', 'right']).optional().describe('文字对齐，默认居中'),
    box: boxSchema.optional().describe('文字布局框，相对画布归一化，左上为原点')
  })
  .strict()
const textSchema = z.string().min(1).describe('显示的文字内容')
const effectRegionField = cropSchema
  .optional()
  .describe('效果在原素材内的归一化区域，省略时作用于整幅画面')

export const visualEffect = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('color'),
      brightness: z.number().min(-1).max(1).optional().describe('亮度调整量，0 保持原亮度'),
      contrast: z.number().min(0).max(3).optional().describe('对比度倍率，1 保持原值'),
      saturation: z.number().min(0).max(3).optional().describe('饱和度倍率，1 保持原值')
    })
    .strict(),
  z
    .object({
      type: z.literal('blur'),
      radius: z.number().positive().describe('模糊半径，原画布像素'),
      region: effectRegionField
    })
    .strict(),
  z
    .object({
      type: z.literal('mosaic'),
      blockSize: z.number().int().positive().describe('马赛克块边长，原画布像素'),
      region: effectRegionField
    })
    .strict(),
  z
    .object({
      type: z.literal('chroma_key'),
      color: colorSchema.describe('要移除的颜色，格式为 #RRGGBB 或 #RRGGBBAA'),
      tolerance: z.number().min(0).max(1).describe('颜色匹配容差，越大移除的颜色范围越广'),
      softness: z.number().min(0).max(1).optional().describe('抠像边缘的过渡宽度')
    })
    .strict()
])
export const transitionType = z.enum(['cut', 'dissolve', 'wipe-left', 'wipe-right'])

function hasProvidedSetting(input: object, settings: z.ZodRawShape): boolean {
  return Object.entries(input).some(
    ([key, value]) => Object.hasOwn(settings, key) && value !== undefined
  )
}

export const videoVisualEditSchema = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('transform').describe('局部更新对象的构图、旋转、不透明度或遮罩'),
      editPath: editPathSchema,
      id: objectIdSchema,
      ...transformSchema.shape
    })
    .strict()
    .refine(
      (input) => hasProvidedSetting(input, transformSchema.shape),
      'transform 至少提供一项画面设置，如 crop 或 placement'
    ),
  z
    .object({
      operation: z.literal('text_add').describe('添加标题或字幕，返回新对象 ID'),
      editPath: editPathSchema,
      items: z
        .array(
          z
            .object({
              kind: z.enum(['title', 'caption']).describe('标题或字幕'),
              text: textSchema,
              range: timelineRangeSchema,
              track: videoTrackSchema,
              style: styleSchema.optional(),
              followId: followFields.followId
            })
            .strict()
        )
        .min(1)
        .describe('要添加的文字对象')
    })
    .strict(),
  z
    .object({
      operation: z.literal('text_update').describe('按 ID 更新文字、时间或样式，样式按字段合并'),
      editPath: editPathSchema,
      items: z
        .array(
          z
            .object({
              id: objectIdSchema,
              text: textSchema.optional(),
              range: timelineRangeSchema.optional(),
              style: styleSchema.optional()
            })
            .strict()
            .refine(
              ({ text, range, style }) =>
                text !== undefined || range !== undefined || style !== undefined,
              'text_update 每项至少提供 text、range 或 style'
            )
        )
        .min(1)
        .describe('要修改的标题或字幕')
    })
    .strict(),
  z
    .object({
      operation: z.literal('captions_import').describe('为字幕文件中的每条字幕创建可编辑对象'),
      editPath: editPathSchema,
      path: localPathSchema.describe('UTF-8 SRT 或 VTT 文件的绝对路径'),
      track: videoTrackSchema,
      at: timelineTimeSchema.optional().describe('字幕整体偏移的工程秒数，默认 0'),
      followId: followFields.followId,
      style: styleSchema.optional()
    })
    .strict(),
  z
    .object({
      operation: z.literal('effects').describe('设置对象的画面效果'),
      editPath: editPathSchema,
      id: objectIdSchema,
      effects: z
        .array(visualEffect)
        .describe('替换图片或视频的全部画面效果，按数组顺序应用，空数组清除')
    })
    .strict(),
  z
    .object({
      operation: z.literal('transition').describe('在同轨相邻画面间建立重叠转场，自动移动后续对象'),
      editPath: editPathSchema,
      fromId: objectIdSchema.describe('出场的画面对象 ID'),
      toId: objectIdSchema.describe('入场的画面对象 ID'),
      type: transitionType,
      duration: durationSchema.optional().describe('重叠秒数，cut 时省略')
    })
    .strict()
])

export const audioEffect = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('eq'),
      frequencyHz: z.number().positive().lt(24000).describe('均衡器中心频率，单位 Hz'),
      gainDb: z.number().describe('该频段增益，单位 dB'),
      q: z.number().positive().optional().describe('均衡器品质因数，越大频带越窄')
    })
    .strict(),
  z
    .object({
      type: z.literal('limiter'),
      ceilingDb: z.number().max(0).describe('峰值上限，单位 dBFS')
    })
    .strict(),
  z
    .object({
      type: z.literal('duck'),
      sidechainId: objectIdSchema.describe('触发当前对象音量衰减的有声对象 ID'),
      thresholdDb: z.number().max(0).describe('触发衰减的阈值，单位 dB'),
      ratio: z.number().min(1).max(20).describe('压缩比，如 4 表示 4:1'),
      attackMs: z.number().positive().optional().describe('启动时间，毫秒，默认 20'),
      releaseMs: z.number().positive().optional().describe('释放时间，毫秒，默认 250')
    })
    .strict(),
  z
    .object({
      type: z.literal('denoise'),
      reductionDb: z.number().positive().max(97).describe('最大降噪幅度，单位 dB')
    })
    .strict()
])
export const mixSchema = z
  .object({
    gainDb: animatedNumberSchema(z.number()).optional().describe('增益 dB 或增益关键帧，默认 0 dB'),
    mute: z.boolean().optional().describe('是否静音'),
    fadeIn: secondsSchema.optional().describe('淡入时长，秒'),
    fadeOut: secondsSchema.optional().describe('淡出时长，秒'),
    pan: z.number().min(-1).max(1).optional().describe('声像，-1 左、0 中、1 右'),
    loop: z.boolean().optional().describe('循环播放独立音频的所选源区间')
  })
  .strict()
export const masterSchema = z
  .object({
    gainDb: z.number().optional().describe('总输出增益，单位 dB'),
    targetLufs: z
      .number()
      .min(-70)
      .max(-5)
      .nullable()
      .optional()
      .describe('集成响度目标，单位 LUFS，null 取消'),
    ceilingDbtp: z
      .number()
      .min(-9)
      .max(0)
      .nullable()
      .optional()
      .describe('真峰值上限，单位 dBTP，null 取消')
  })
  .strict()

export const videoAudioEditSchema = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('detach').describe('分离视频原声到独立音轨，返回声音对象 ID'),
      editPath: editPathSchema,
      id: objectIdSchema,
      track: audioTrackSchema
    })
    .strict(),
  z
    .object({
      operation: z.literal('mix').describe('调整指定对象的混音设置'),
      editPath: editPathSchema,
      id: objectIdSchema,
      ...mixSchema.shape
    })
    .strict()
    .refine(
      (input) => hasProvidedSetting(input, mixSchema.shape),
      'mix 至少提供 gainDb、mute、fadeIn、fadeOut、pan 或 loop 中的一项'
    ),
  z
    .object({
      operation: z.literal('duration').describe('调整独立音频对象的播放时长'),
      editPath: editPathSchema,
      id: objectIdSchema,
      duration: durationSchema
    })
    .strict(),
  z
    .object({
      operation: z.literal('sync').describe('对齐独立音频的素材时间和工程时间'),
      editPath: editPathSchema,
      id: objectIdSchema,
      anchors: z
        .array(
          z
            .object({
              timelineAt: timelineTimeSchema,
              sourceAt: secondsSchema.describe('对应的原音频秒数')
            })
            .strict()
        )
        .min(1)
        .max(2)
        .describe('一个点校正偏移，两个点同时校正匀速漂移')
    })
    .strict(),
  z
    .object({
      operation: z.literal('effects').describe('设置对象的声音效果'),
      editPath: editPathSchema,
      id: objectIdSchema,
      effects: z.array(audioEffect).describe('替换对象的全部声音效果，按数组顺序应用，空数组清除')
    })
    .strict(),
  z
    .object({
      operation: z.literal('master').describe('调整全片混音'),
      editPath: editPathSchema,
      ...masterSchema.shape
    })
    .strict()
    .refine(
      (input) => hasProvidedSetting(input, masterSchema.shape),
      'master 至少提供 gainDb、targetLufs 或 ceilingDbtp 中的一项'
    )
])

const exportFields = {
  editPath: editPathSchema,
  outputPath: localPathSchema.describe('新输出文件的绝对路径，后缀决定格式'),
  range: timelineRangeSchema.optional().describe('工程时间区间 [start,end)，省略时导出整片')
}
export const videoExportSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('video').describe('导出 MP4 或 WebM 视频'),
      ...exportFields,
      quality: z
        .enum(['preview', 'final'])
        .optional()
        .describe('默认 final。preview 默认最长边 1280 像素，只缩小'),
      size: dimensionsSchema.optional().describe('输出宽高为偶数像素，保持工程宽高比'),
      fps: frameRateSchema.optional().describe('输出帧率，整数或分数，默认沿用工程帧率')
    })
    .strict(),
  z
    .object({
      kind: z.literal('audio').describe('导出 WAV 或 M4A 混音'),
      ...exportFields
    })
    .strict(),
  z
    .object({
      kind: z.literal('subtitles').describe('导出指定轨道的字幕为 SRT 或 VTT'),
      ...exportFields,
      track: videoTrackSchema
    })
    .strict(),
  z
    .object({
      kind: z.literal('frames').describe('从工程或原素材提取检查帧'),
      editPath: editPathSchema.optional().describe('工程 JSON 绝对路径，与 sourcePath 二选一'),
      sourcePath: localPathSchema.optional().describe('原素材的绝对路径，与 editPath 二选一'),
      times: z
        .array(secondsSchema)
        .min(1)
        .max(32)
        .describe('工程或原素材的取帧秒数，按输入顺序返回，限 1–32 帧'),
      outputDir: localPathSchema.describe('保存 PNG 检查帧的目录绝对路径')
    })
    .strict()
    .refine(
      ({ editPath, sourcePath }) => Boolean(editPath) !== Boolean(sourcePath),
      'Specify editPath or sourcePath, but not both'
    )
])

export type ClipEditInput = z.infer<typeof videoClipEditSchema>
export type VisualEditInput = z.infer<typeof videoVisualEditSchema>
export type AudioEditInput = z.infer<typeof videoAudioEditSchema>
export type ExportInput = z.infer<typeof videoExportSchema>
export type VideoEditingOutput = { createdIds?: string[]; frames?: { path: string; time: number }[] }
export type CanvasSpec = z.infer<typeof canvasSchema>
export type Transform = z.infer<typeof transformSchema>
export type Style = z.infer<typeof styleSchema>
export type Rate = z.infer<typeof rateSchema>
export type Range = z.infer<typeof rangeSchema>
export type VisualEffect = z.infer<typeof visualEffect>
export type AudioEffect = z.infer<typeof audioEffect>
export type Mix = z.infer<typeof mixSchema>
export type Master = z.infer<typeof masterSchema>
export type Transition = z.infer<typeof transitionType>
