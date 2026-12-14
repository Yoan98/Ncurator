import { z } from 'zod/v4'
import type { JSONSchema } from 'zod/v4/core'
import { sceneManifestSchema } from './protocol'

type SchemaNode = JSONSchema.BaseSchema

const renderFields = (schema: SchemaNode, prefix = ''): string =>
  Object.entries(schema.properties || {})
    .map(([name, field]) => {
      if (typeof field === 'boolean') return ''
      const key = prefix + name
      const type =
        field.type === 'object' &&
        field.additionalProperties &&
        typeof field.additionalProperties === 'object'
          ? 'Record<string, string>'
          : field.type
      const options = [schema.required?.includes(name) ? '必填' : '可选']
      if (field.default !== undefined) options.push(`默认 ${JSON.stringify(field.default)}`)
      if (typeof field.minimum === 'number' && field.minimum !== Number.MIN_SAFE_INTEGER)
        options.push(`最小 ${field.minimum}`)
      if (typeof field.exclusiveMinimum === 'number') options.push(`大于 ${field.exclusiveMinimum}`)
      if (typeof field.maximum === 'number' && field.maximum !== Number.MAX_SAFE_INTEGER)
        options.push(`最大 ${field.maximum}`)
      return `- ${key}: ${type}（${options.join('，')}）。${field.description || ''}${field.properties ? '\n' + renderFields(field, key + '.') : ''}`
    })
    .join('\n')

export const drawingHelp = (): string => `ncurator-drawing

使用浏览器运行场景代码，渲染图片、动画或指定时间的画面。
支持 Canvas、SVG、HTML、CSS、JavaScript 等浏览器原生能力。

## 命令

ncurator-drawing render --source <场景配置路径> --out <输出文件路径> [--at <秒数>]

将场景渲染为图片或视频。
- --source: string，必填，场景配置文件的绝对路径。
- --out: string，必填，输出文件的绝对路径，格式由扩展名决定。
- --at: number，可选，图片取帧时间，单位秒，默认 0。

支持 PNG、JPEG、WebP、MP4、WebM。
PNG、WebP 和 WebM 支持透明背景。视频输出完整场景，不包含音轨。
返回 JSON：outputPath: string，生成文件的绝对路径。

ncurator-drawing frames --source <场景配置或视频路径> --times <秒数列表> --out <输出目录>

将指定时间的画面保存为 PNG 图片。
- --source: string，必填，场景配置文件或视频文件的绝对路径。
- --times: string，必填，使用英文逗号分隔的秒数列表。
- --out: string，必填，图片输出目录的绝对路径。
返回 JSON：frames: Array<{ timeSeconds: number, path: string }>，取帧时间与图片绝对路径。

时间范围为 [0, 时长)。命令失败时输出错误原因，退出码非零。

## 场景配置

JSON 文件，包含以下字段：
${renderFields(z.toJSONSchema(sceneManifestSchema, { io: 'input' }))}

## 场景代码

入口文件作为浏览器 ES 模块运行，支持相对导入其他模块。
运行环境不提供 Node.js API 和外部网络访问。
导出以下函数，渲染程序会等待异步函数执行完成。

initialize(context): void | Promise<void>
场景加载时调用一次。创建绘制元素并挂载到 context.container，准备所需资源。
跨帧状态保存在模块变量中，renderAt 只接收时间参数。

renderAt(seconds: number): void | Promise<void>
绘制指定时间的完整画面。可能被重复、跳转或倒序调用。
动画状态应根据 seconds 计算。

dispose(): void | Promise<void>
可选。场景结束时调用，用于释放资源。

## context

- container: HTMLElement，场景根容器，尺寸与画布一致。
- canvas: { width: number, height: number, fps: number }，画布配置。
- durationSeconds: number，场景时长，单位秒，静态图片默认 1。
- resources: Record<string, string>，素材名称与本次运行可访问 URL 的映射。
- seed: number，随机种子，整数。

## 素材

本地图片、视频、字体等资源通过配置文件的 resources 登记，
场景内使用 context.resources[素材名称] 获取对应 URL。
内置中文字体为 NcuratorSceneSans。
自备字体可通过 FontFace 加载并注册到 document.fonts。

## 内置辅助函数

可通过 ES 模块 @ncurator/drawing 按需导入。

- loadImage(url: string, readPixels?: boolean): Promise<HTMLImageElement>
  加载并解码图片。需要读取像素时将 readPixels 设为 true。
- loadVideo(url: string, readPixels?: boolean): Promise<HTMLVideoElement>
  加载视频。需要读取像素时将 readPixels 设为 true。
- seekVideo(video: HTMLVideoElement, seconds: number): Promise<void>
  将视频定位到指定时间并等待定位完成。`
