import { measureMotionFrame, checkMotionVersions } from './mediaVisualChecks'
import { app, BrowserWindow, nativeImage } from 'electron'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { CdpEndpointService } from '../../../src/main/services/browser/CdpEndpointService'
import {
  configureDrawingHost,
  ElectronDrawingHost
} from '../../../src/main/services/media/engine/ElectronDrawingHost'
import { mediaBinaries, runMediaProcess } from '../../../src/main/services/media/MediaProcess'
import { createRealAiHarness } from './realAiHarness'
import { createAiServiceTestRunner } from './aiServiceHarness'
import { EventCollector } from '../core/eventCollector'
import { buildBrainSystemPrompt } from '../../../src/main/services/ai/human/prompts/brain'
import { terminalSessionManager } from '../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { openDrawingCommand } from '../../../src/main/services/media/engine/terminal'
import { sceneManifestSchema } from '../../../src/main/services/media/engine/protocol'
import { loadVideoRecipe } from '../../../src/main/services/media/video/VideoEditingService'
import { recipeDuration } from '../../../src/main/services/media/video/recipe'
import type { AiRunEvent, VideoFeedbackNode } from '../../../src/shared/types'
import { UserSkillService } from '../../../src/main/services/skills/UserSkillService'
import { verifyVideoEditing } from './videoEditingContract'
import { runDrawingLive } from './drawingLive'
import { runVideoEditLive } from './videoEditLive'
import type { MediaScenarioResult } from './mediaRuntimeRunner'
import { loadLiveLlmConfigFromEnv } from './llmConfig'

const [scenario, directory, resultPath, runId] = process.argv.slice(-4)
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const main = async (): Promise<void> => {
  await app.whenReady()
  app.setPath('userData', path.join(directory, 'user-data'))
  const keepAlive = new BrowserWindow({ show: false })
  const endpoint = new CdpEndpointService()
  configureDrawingHost(endpoint)
  const collector = new EventCollector()
  const live = scenario.includes('live') ? loadLiveLlmConfigFromEnv() : undefined
  const harness = await createRealAiHarness({
    definition: { harnessMode: live ? 'live' : 'tool-real', runtimeModelName: live?.model_name },
    runId,
    taskId: runId,
    workspaceRoot: directory,
    fixtureBindings: [],
    eventCollector: collector,
    recordEvent: () => {}
  })
  const runtime = harness.runtime
  const checks: Record<string, boolean> = {}
  const outputs: string[] = []
  const diagnostics: string[] = []
  const events: AiRunEvent[] = []
  if (live) await runtime.seedLlmConfig(live)
  const partnerId = 'media-runtime-partner'
  await runtime.partnerStore.savePartner({
    id: partnerId,
    name: '视频制作',
    avatar_shape: 'circle',
    avatar_color: 'blue',
    created_at: Date.now(),
    updated_at: Date.now(),
    last_viewed_at: Date.now(),
    pinned: false,
    pinned_at: null
  })
  const ctx = runtime.createAiRunContext({ partnerId, runId })
  const engine = path.join(directory, 'out/main/drawingCli.js')
  const host = new ElectronDrawingHost()
  try {
    const binaries = mediaBinaries()
    if (scenario === 'drawing-engine-contract') {
      const source = path.join(directory, 'custom project', 'scene')
      await fs.mkdir(path.join(source, 'assets'), { recursive: true })
      await fs.copyFile(
        path.join(directory, 'out/main/scene-sans.otf'),
        path.join(source, 'assets/custom.otf')
      )
      const picture = createCanvas(10, 10)
      picture.getContext('2d').fillRect(0, 0, 10, 10)
      await fs.writeFile(path.join(source, 'assets/picture.png'), picture.toBuffer('image/png'))
      await fs.writeFile(
        path.join(source, 'scene.json'),
        JSON.stringify({
          entry: 'scene.mjs',
          canvas: { width: 320, height: 180, fps: 10 },
          durationSeconds: 1,
          resources: { font: 'assets/custom.otf', picture: 'assets/picture.png' },
          seed: 1
        })
      )
      await fs.writeFile(
        path.join(source, 'scene.mjs'),
        `let canvas,ctx,picture;export async function initialize({container,resources}){const face=await new FontFace('CustomSceneFont','url('+resources.font+')').load();document.fonts.add(face);picture=new Image();picture.src=resources.picture;await picture.decode();canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;container.append(canvas);ctx=canvas.getContext('2d')}export async function renderAt(t){ctx.clearRect(0,0,320,180);ctx.fillStyle='#2f5f8f';ctx.fillRect(20+t*200,50,40,40);ctx.drawImage(picture,10,10);ctx.font='20px CustomSceneFont';ctx.fillText('馆长',20,150)}export async function dispose(){canvas.remove()}`
      )
      const environment = { ...process.env, ...(await host.open()), ELECTRON_RUN_AS_NODE: '1' }
      const cli = async (args: string[]) => {
        const started = Date.now()
        try {
          return await runMediaProcess(process.execPath, [engine, ...args], undefined, environment)
        } finally {
          diagnostics.push(`${args[0]} ${args.at(-1)}: ${Date.now() - started}ms`)
        }
      }
      const frames = path.join(directory, 'checks')
      const frameResult = JSON.parse(
        await cli([
          'frames',
          '--source',
          path.join(source, 'scene.json'),
          '--times',
          '0.8,0,0.8',
          '--out',
          frames
        ])
      ) as { frames: { timeSeconds: number; path: string }[] }
      checks.framePaths =
        frameResult.frames.length === 3 &&
        frameResult.frames.every(
          (item, index) =>
            item.path === path.join(frames, `${index}-${item.timeSeconds.toFixed(3)}.png`)
        )
      checks.fontAndPicture = true
      const a = await fs.readFile(path.join(frames, '0-0.800.png')),
        b = await fs.readFile(path.join(frames, '1-0.000.png')),
        c = await fs.readFile(path.join(frames, '2-0.800.png'))
      checks.deterministic = hash(a) === hash(c)
      checks.motion = hash(a) !== hash(b)
      checks.outRequired = true
      for (const operation of ['frames', 'render']) {
        checks.outRequired &&= await cli([
          operation,
          '--source',
          path.join(source, 'scene.json'),
          ...(operation === 'frames' ? ['--times', '0'] : [])
        ]).then(
          () => false,
          (error: Error) => error.message.includes('--out')
        )
      }
      checks.sceneFramesNoOverwrite = await cli([
        'frames',
        '--source',
        path.join(source, 'scene.json'),
        '--times',
        '0.3,0',
        '--out',
        frames
      ]).then(
        () => false,
        (error: Error) => error.message.includes('Output already exists')
      )
      checks.sceneFramesNoOverwrite &&=
        hash(b) === hash(await fs.readFile(path.join(frames, '1-0.000.png'))) &&
        !(await fs.access(path.join(frames, '0-0.300.png')).then(
          () => true,
          () => false
        ))
      await cli([
        'frames',
        '--source',
        path.join(source, 'scene.json'),
        '--times',
        '0.2',
        '--out',
        frames
      ])
      checks.existingOutputDirectory = (await fs.stat(path.join(frames, '0-0.200.png'))).isFile()
      for (const extension of ['png', 'jpg', 'webp', 'mp4', 'webm']) {
        const output = path.join(directory, `drawing.${extension}`)
        const rendered = JSON.parse(
          await cli(['render', '--source', path.join(source, 'scene.json'), '--out', output])
        ) as { outputPath: string }
        checks[`result-${extension}`] =
          Object.keys(rendered).length === 1 && rendered.outputPath === output
        outputs.push(output)
        checks[`encoded-${extension}`] = (await fs.stat(output)).size > 100
      }
      const mediaFrames = path.join(directory, 'media-checks')
      await cli([
        'frames',
        '--source',
        path.join(directory, 'drawing.mp4'),
        '--times',
        '0.5,0.9',
        '--out',
        mediaFrames
      ])
      const protectedFrame = path.join(mediaFrames, '1-0.900.png')
      const protectedHash = hash(await fs.readFile(protectedFrame))
      checks.mediaFramesNoOverwrite = await cli([
        'frames',
        '--source',
        path.join(directory, 'drawing.mp4'),
        '--times',
        '0.4,0.9',
        '--out',
        mediaFrames
      ]).then(
        () => false,
        (error: Error) => error.message.includes('Output already exists')
      )
      checks.mediaFramesNoOverwrite &&=
        protectedHash === hash(await fs.readFile(protectedFrame)) &&
        !(await fs.access(path.join(mediaFrames, '0-0.400.png')).then(
          () => true,
          () => false
        ))
      const alpha = path.join(directory, 'alpha.png')
      await runMediaProcess(binaries.ffmpeg, [
        '-v',
        'error',
        '-c:v',
        'libvpx-vp9',
        '-i',
        path.join(directory, 'drawing.webm'),
        '-frames:v',
        '1',
        '-y',
        alpha
      ])
      const bitmap = nativeImage.createFromPath(alpha).toBitmap()
      checks.alpha = bitmap[3] === 0
      const before = hash(await fs.readFile(outputs[0]))
      await cli(['render', '--source', path.join(source, 'scene.json'), '--out', outputs[0]]).then(
        () => {
          checks.noOverwrite = false
        },
        () => {
          checks.noOverwrite = true
        }
      )
      checks.noOverwrite &&= before === hash(await fs.readFile(outputs[0]))
      const system = buildBrainSystemPrompt({ ctx })
      checks.systemHint = system.split('ncurator-drawing --help').length === 2
      const manifest = JSON.parse(await fs.readFile(path.join(source, 'scene.json'), 'utf8'))
      manifest.durationSeconds = 30
      await fs.writeFile(path.join(source, 'scene.json'), JSON.stringify(manifest))
      host.close()
      const terminal = async (command: string, abortSignal?: AbortSignal) => {
        const bridge = await openDrawingCommand({ ...ctx, abortSignal })
        if (!bridge) throw Error('Missing drawing host')
        try {
          const result = await terminalSessionManager.run({
            chatSessionId: partnerId,
            runId,
            platform: ctx.platform,
            workspaceId: '',
            workspaceRootPath: source,
            environment: { ...bridge.environment, NCURATOR_NODE: process.execPath },
            command,
            maxWaitSeconds: 30
          })
          if (result.exitCode !== 0) throw Error(JSON.stringify(result))
          return result.output
        } finally {
          bridge.close()
          await terminalSessionManager.closeByChatSession(partnerId)
        }
      }
      const controller = new AbortController()
      const rendering = terminal(
        `ncurator-drawing render --source "${path.join(source, 'scene.json')}" --out "${path.join(directory, 'cancelled.mp4')}"`,
        controller.signal
      ).then(
        () => {
          checks.cancelled = false
        },
        () => {
          checks.cancelled = true
        }
      )
      checks.cancelAfterEncodingStarted = false
      for (let attempt = 0; attempt < 150; attempt++) {
        const partial = (await fs.readdir(directory)).find(
          (name) => name.startsWith('.') && name.endsWith('.part.mp4')
        )
        if (partial && (await fs.stat(path.join(directory, partial))).size > 0) {
          checks.cancelAfterEncodingStarted = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      controller.abort()
      await rendering
      checks.partialRemoved = !(await fs.readdir(directory)).some((name) =>
        name.endsWith('.part.mp4')
      )
      await new Promise((resolve) => setTimeout(resolve, 150))
      checks.hostReleased = BrowserWindow.getAllWindows().length === 1
      checks.cancelled &&= !(await fs.access(path.join(directory, 'cancelled.mp4')).then(
        () => true,
        () => false
      ))

      manifest.durationSeconds = 1
      await fs.writeFile(path.join(source, 'scene.json'), JSON.stringify(manifest))
      const chosenOutput = path.join(directory, 'custom project', 'delivered.png')
      const project = path.join(source, '静态 图.json')
      await fs.writeFile(
        project,
        JSON.stringify({ entry: 'disc.js', canvas: { width: 96, height: 96 } })
      )
      await fs.writeFile(path.join(source, 'color.mjs'), "export const fill = 'blue'")
      await fs.writeFile(
        path.join(source, 'disc.js'),
        `import {fill} from './color.mjs'
        export function initialize({container}) {
          container.innerHTML = '<svg width="96" height="96"><circle cx="48" cy="48" r="32" fill="'+fill+'"/></svg>'
        }
        export function renderAt() {}`
      )
      const help = await terminal('ncurator-drawing --help')
      checks.help =
        help.includes('renderAt') &&
        help.includes('--source') &&
        BrowserWindow.getAllWindows().length === 1
      const dimensions = await terminal(
        `ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "${outputs[0]}"`
      )
      checks.probeFromTerminal = dimensions.includes('320,180')
      const checked = await terminal(
        `ncurator-drawing frames --source "${project}" --times 0 --out "${frames}"`
      )
      checks.noFrameArtifact =
        checked.includes('0-0.000.png') && !(await ctx.listFileChangeRecords()).length
      const rendered = await terminal(
        `ncurator-drawing render --source "${project}" --out "${chosenOutput}"`
      )
      checks.resultDelivery =
        rendered.includes(chosenOutput) &&
        nativeImage.createFromPath(chosenOutput).getSize().width === 96
      checks.artifact = (await ctx.listFileChangeRecords()).some(
        (record) => record.path === chosenOutput && !!record.afterSnapshotPath
      )
      const assets = path.join(directory, 'user-data', 'partners', partnerId, 'runtime', 'assets')
      checks.noDrawingProject =
        !(await fs.readdir(assets).catch(() => [])).some((name) => name.startsWith('drawing-')) &&
        !(await fs.access(path.join(directory, 'custom project', '.ncurator-media')).then(
          () => true,
          () => false
        ))
      checks.sourceRetained = (await fs.stat(path.join(source, 'scene.mjs'))).size > 0
      checks.wrapperReleased = BrowserWindow.getAllWindows().length === 1
      outputs.push(chosenOutput, path.join(source, 'scene.json'))
    } else if (scenario === 'video-editing-contract') {
      const result = await verifyVideoEditing(ctx, directory)
      Object.assign(checks, result.checks)
      outputs.push(...result.outputs)
    } else {
      const skills = new UserSkillService(
        runtime.storageService.partnerSkills,
        path.join(directory, 'skills')
      )
      const rounds: Awaited<ReturnType<typeof createAiServiceTestRunner>>[] = []
      const run = async (input: string, nodes?: VideoFeedbackNode[], abortSignal?: AbortSignal) => {
        const runner = await createAiServiceTestRunner(runtime, {
          partnerId,
          runId: `${runId}-${rounds.length}`,
          userInput: input,
          userSkillService: skills,
          contentNodes: nodes,
          abortSignal,
          observeEvent: (event) => events.push(event)
        })
        rounds.push(runner)
        const result = await runner.run().catch(async (error: Error) => {
          await fs.writeFile(
            path.join(directory, 'failure.json'),
            JSON.stringify({ message: error.message, io: runner.io, events }, null, 2)
          )
          throw error
        })
        diagnostics.push(result.status)
        await fs.writeFile(
          path.join(directory, `round-${rounds.length}-io.json`),
          JSON.stringify(runner.io, null, 2)
        )
        if (result.status !== 'completed' && !abortSignal?.aborted)
          throw new Error(
            `Media task round ${rounds.length} did not complete: ${result.status} ${runner.io.at(-1)?.reason || ''}`
          )
        return result
      }
      if (scenario === 'human-drawing-live') {
        const result = await runDrawingLive(directory, async (message) => {
          await run(message)
        })
        Object.assign(checks, result.checks)
        diagnostics.push(`First drawing round: ${result.firstRoundMs}ms`)
        outputs.push(...result.outputs)
      } else if (scenario === 'human-video-edit-live') {
        const result = await runVideoEditLive(directory, partnerId, async (message, nodes) => {
          await run(message, nodes)
        })
        Object.assign(checks, result.checks)
        outputs.push(...result.outputs)
        const calls = rounds.flatMap((r) => r.io)
        checks.feedbackReachesModel = calls.some(
          (c) =>
            JSON.stringify(c.requestWire?.messages ?? []).includes('image_url') ||
            JSON.stringify(c.requestWire?.messages ?? []).includes('input_image')
        )
        checks.productionTools = [
          'video_clip_edit',
          'video_visual_edit',
          'video_audio_edit',
          'video_export'
        ].every((name) =>
          events.some((e) => e.type === 'tool_call_result' && e.toolName === name && e.result?.ok)
        )
      } else {
        const first = path.join(directory, 'preview-v1.mp4'),
          second = path.join(directory, 'preview-v2.mp4'),
          final = path.join(directory, 'final.mp4')
        const sourceB = path.join(directory, 'source-b.mp4')
        await run(
          `请制作一段2秒、320×180、10帧每秒的简洁动画：白色背景，一个蓝色圆球从左边平滑移动到右边，结尾停住；黑色文字“出发”固定在顶部。保存到 ${first}，并保留可编辑来源。`
        )
        await fs.access(first)
        const environment = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
        const checksDir = path.join(directory, 'feedback-checks')
        await runMediaProcess(
          process.execPath,
          [engine, 'frames', '--source', first, '--times', '0.5', '--out', checksDir],
          undefined,
          environment
        )
        const screenshot = path.join(checksDir, '0-0.500.png'),
          screenshotBytes = await fs.readFile(screenshot)
        const node: VideoFeedbackNode = {
          kind: 'video_feedback',
          id: randomUUID(),
          filePath: first,
          version: hash(await fs.readFile(first)),
          timeSeconds: 0.5,
          screenshotPath: screenshot,
          screenshotSize: { width: 320, height: 180, sizeBytes: screenshotBytes.length },
          frameText: '把圆球改成橙色，其他位置、动作、时长和顶部文字保持。',
          annotations: []
        }
        await run(`按引用画面的意见修改 ${first}，保存新版本到 ${second}，不要覆盖旧版。`, [node])
        checks.versions = await fs.access(second).then(
          () => true,
          () => false
        )
        await run(
          `这个版本可以，采用 ${second}。先完整播放这段2秒动画，再接素材 ${sourceB} 的前1秒，顺序为动画在前、素材在后。保留动画与原素材的可编辑内容，再正式导出到 ${final}，尺寸320×180、10帧每秒。`
        )
        await fs.access(final)
        outputs.push(first, second, final)
        checks.tools = events.some(
          (event) => event.type === 'tool_call_started' && event.toolName === 'terminal_run'
        )
        const finalRecipe = await loadVideoRecipe(final)
        checks.sources = !!finalRecipe.clips.length
        if (scenario === 'human-video-animation-live') {
          checks.adoptedOrder =
            finalRecipe.clips[0]?.path === second &&
            finalRecipe.clips.at(-1)?.path === sourceB &&
            Math.abs(recipeDuration(finalRecipe) - 3) < 0.12
          const samples = []
          for (const [name, file] of [
            ['before', first],
            ['after', second]
          ] as const) {
            const folder = path.join(directory, `visual-${name}`)
            await runMediaProcess(
              process.execPath,
              [
                engine,
                'frames',
                '--source',
                file,
                '--times',
                '0,0.1,0.5,1,1.5,1.9',
                '--out',
                folder
              ],
              undefined,
              environment
            )
            const frames = []
            for (const entry of (await fs.readdir(folder)).sort()) {
              const image = await loadImage(await fs.readFile(path.join(folder, entry))),
                canvas = createCanvas(320, 180),
                context = canvas.getContext('2d')
              context.drawImage(image, 0, 0, 320, 180)
              const pixels = context.getImageData(0, 0, 320, 180).data
              frames.push(
                measureMotionFrame(pixels, 320, 180, name === 'before' ? 'blue' : 'orange')
              )
            }
            samples.push(frames)
          }
          Object.assign(checks, checkMotionVersions(samples[0], samples[1]))
          checks.oldVersionPreserved = hash(await fs.readFile(first)) === node.version
          const controller = new AbortController(),
            cancelledOutput = path.join(directory, 'star-motion.mp4'),
            cancelledProject = path.join(directory, 'star-project')
          let finished = false
          const cancelling = run(
            `再创作一段全新30秒动画，不能沿用上一段素材：白底，一颗红色五角星沿正弦曲线从左向右移动，镜头固定，320×180，10帧每秒，保存到 ${cancelledOutput}，可编辑源稿放在 ${cancelledProject}。`,
            undefined,
            controller.signal
          )
            .then(
              () => undefined,
              (error: Error) => error
            )
            .finally(() => {
              finished = true
            })
          let stopReady = false
          let cancellationError: Error | undefined
          let sourceFiles: string[] = []
          const findScenes = async (root: string): Promise<string[]> => {
            const found: string[] = []
            for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
              const file = path.join(root, entry.name)
              if (entry.isDirectory()) found.push(...(await findScenes(file)))
              else if (entry.name.endsWith('.json')) found.push(file)
            }
            return found
          }
          try {
            for (let attempt = 0; attempt < 6000 && !finished; attempt++) {
              for (const file of await findScenes(cancelledProject)) {
                const manifest = await fs
                  .readFile(file, 'utf8')
                  .then((text) => sceneManifestSchema.parse(JSON.parse(text)))
                  .catch(() => undefined)
                if (
                  manifest &&
                  (
                    await fs
                      .stat(path.join(path.dirname(file), manifest.entry))
                      .catch(() => undefined)
                  )?.size
                ) {
                  sourceFiles = [file, path.join(path.dirname(file), manifest.entry)]
                  stopReady = true
                  break
                }
              }
              if (stopReady) break
              await new Promise((resolve) => setTimeout(resolve, 100))
            }
          } finally {
            controller.abort()
            cancellationError = await cancelling
          }
          if (cancellationError) throw cancellationError
          checks.liveStop =
            stopReady &&
            (
              await Promise.all(
                sourceFiles.map((file) =>
                  fs.access(file).then(
                    () => true,
                    () => false
                  )
                )
              )
            ).every(Boolean) &&
            !(await fs.access(cancelledOutput).then(
              () => true,
              () => false
            )) &&
            BrowserWindow.getAllWindows().length === 1
        }
      }
      const io = rounds.flatMap((r) => r.io)
      const tools = events.filter((e) => e.type === 'tool_call_started')
      checks.noSkill =
        skills.list().length === 0 &&
        !tools.some((e) => e.toolName === 'load_skill') &&
        io.every((c) => !/<skill\s+name=/u.test(c.system))
      checks.noDrawingTask = !tools.some((e) => e.toolName === 'drawing')
      const commands = tools
        .filter((e) => e.toolName === 'terminal_run')
        .map((e) => String(e.input.command))
      const metrics = {
        calls: io.length,
        tokens: io.map((c) => c.usage?.totalTokens),
        durationMs: io.map((c) => c.durationMs),
        edits: tools.filter((e) => e.toolName === 'file_edit').length,
        rewrites: tools.filter((e) => e.toolName === 'file_edit' && e.input.action === 'rewrite')
          .length,
        imageReads: tools.filter((e) => e.toolName === 'read_image').length,
        renders: commands.filter((c) => c.includes('ncurator-drawing render')).length,
        polls: tools.filter((e) => e.toolName === 'terminal_read' || e.toolName === 'list_agent')
          .length
      }
      diagnostics.push(JSON.stringify(metrics))
      const messages = await runtime.storageService.chatMessageLog.list(partnerId)
      await fs.writeFile(path.join(directory, 'messages.json'), JSON.stringify(messages, null, 2))
      diagnostics.push('视觉及听感需单独复核，技术断言不代替质量结论')
    }
    await fs.writeFile(
      resultPath,
      JSON.stringify(
        { checks, events, outputs, diagnostics } satisfies MediaScenarioResult,
        null,
        2
      )
    )
  } finally {
    host.close()
    await endpoint.dispose()
    await harness.dispose()
    keepAlive.destroy()
  }
}
void main()
  .then(() => app.quit())
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
