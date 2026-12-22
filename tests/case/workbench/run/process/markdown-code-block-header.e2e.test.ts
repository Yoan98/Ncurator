import type { Page } from 'playwright'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  configureLiveModelThroughSettingsUi,
  createPartnerThroughWorkbenchUi,
  getWorkbenchPrefixLocator,
  loadWorkbenchLiveModelEnv,
  navigateToWorkbench,
  recordWorkbenchAiEvidence,
  selectWorkbenchModel,
  sendWorkbenchMessage,
  waitForAntMessageText,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'
import { navigateToSettingsSection } from '../../../../harness/e2e/settings'

const CASE_ID = 'markdown-code-block-header'
const PARTNER_NAME = 'Markdown Code Block'
const MARKER = 'NCURATOR-CODEBLOCK-VERIFY'
const PLAIN_LINE_1 = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDwFPramfhp1GrKy4m8d3a7tQhjhr+e6 ${MARKER}-key`
const PLAIN_LINE_2 = `echo ${MARKER}-plain-line2`
const PYTHON_FN_NAME = `verify_codeblock_${MARKER.replace(/-/g, '_')}`
const PROMPT = [
  '请只回复下面三段 Markdown 围栏代码，不要调用任何工具，不要加标题、编号或代码块之外的解释。',
  `第一段标 bash，共两行：第一行是一条较长的命令，进入 /srv/app/logs 后用 grep -F '${MARKER}-part1.log' 过滤，接 awk 只保留第三列以 2026 开头且第二列不是 inactive 且第一列不以 tmp_ 开头的行，再经 sort、uniq -c、sort -rn、head -n 20，整行至少 140 个字符且中间不要换行；第二行原样写 date +%s > ${MARKER}-part2.log。`,
  `第二段不要标注任何语言，只放两行纯文本：第一行原样输出 ${PLAIN_LINE_1}，第二行原样输出 ${PLAIN_LINE_2}。`,
  `第三段标 python，用一行定义一个名为 ${PYTHON_FN_NAME} 的函数，参数是 values，返回各元素平方之和。`,
  '三段之间各留一个空行；最后另起一行写：请先运行 `npm run check`，其余不要输出。'
].join('\n')

type CodeBlockSample = {
  dpr: number
  shellBackground: string
  shellBorderWidth: string
  shellRadius: string
  shellBorderColor: string
  shellColor: string
  shellLeft: number
  shellWidth: number
  extraChildCount: number
  headerHeight: number
  headerTop: number
  headerLeft: number
  headerRight: number
  headerBackground: string
  headerBackgroundImage: string
  headerBottomBorderWidth: string
  languageText: string
  languageLeft: number
  languageTop: number
  languageColor: string
  languageFontSize: string
  languageFontWeight: string
  iconWidth: number
  iconHeight: number
  iconLeft: number
  iconColor: string
  iconPath: string
  hasCopy: boolean
  copyLabel: string | null
  copied: string | null
  copyWidth: number
  copyHeight: number
  copyLeft: number
  copyRight: number
  copyTop: number
  copyColor: string | null
  copyBackground: string | null
  copyRadius: string | null
  preBackground: string
  preBorderWidth: string
  preRadius: string
  prePaddingTop: string
  prePaddingLeft: string
  preTop: number
  preClientWidth: number
  preScrollWidth: number
  preScrollLeft: number
  codeBackground: string
  codeBorderWidth: string
  codeRadius: string
  codeFontSize: string
  codeTop: number
  codeColor: string
  codeText: string
  codeTokenCount: number
  tokenColor: string | null
}

/** 只在 renderer 内执行：读取当前答案里的每个围栏外壳，不修改任何状态。 */
const readCodeBlocksInPage = (): CodeBlockSample[] => {
  const answers = document.querySelectorAll('[data-testid^="workbench-assistant-final-answer-"]')
  const answer = answers.item(answers.length - 1)
  if (!answer) return []
  const isTransparent = (value: string) => value === 'transparent' || value === 'rgba(0, 0, 0, 0)'
  return Array.from(answer.querySelectorAll('.markdown-code-shell')).map((shellNode) => {
    const shell = shellNode as HTMLElement
    const header = shell.querySelector<HTMLElement>('.markdown-code-header')
    if (!header) throw new Error('code shell missing header')
    const language = header.querySelector<HTMLElement>('.markdown-code-lang')
    const icon = header.querySelector<HTMLElement>('.markdown-code-lang-icon')
    const copy = header.querySelector<HTMLButtonElement>('.markdown-code-copy')
    const pre = shell.querySelector<HTMLPreElement>('pre.markdown-code-block')
    const code = pre?.querySelector<HTMLElement>('code')
    if (!language || !icon || !pre || !code) throw new Error('code shell incomplete')
    const shellStyle = getComputedStyle(shell)
    const headerStyle = getComputedStyle(header)
    const languageStyle = getComputedStyle(language)
    const preStyle = getComputedStyle(pre)
    const codeStyle = getComputedStyle(code)
    const shellRect = shell.getBoundingClientRect()
    const headerRect = header.getBoundingClientRect()
    const languageRect = language.getBoundingClientRect()
    const iconRect = icon.getBoundingClientRect()
    const preRect = pre.getBoundingClientRect()
    const codeRect = code.getBoundingClientRect()
    const tokens = Array.from(code.querySelectorAll<HTMLElement>('span'))
    const coloredSpan =
      tokens.find((span) => {
        const color = getComputedStyle(span).color
        return !isTransparent(color) && color !== codeStyle.color
      }) ?? null
    const copyRect = copy ? copy.getBoundingClientRect() : null
    const copyStyle = copy ? getComputedStyle(copy) : null
    return {
      dpr: window.devicePixelRatio,
      shellBackground: shellStyle.backgroundColor,
      shellBorderWidth: shellStyle.borderTopWidth,
      shellRadius: shellStyle.borderTopLeftRadius,
      shellBorderColor: shellStyle.borderTopColor,
      shellColor: shellStyle.color,
      shellLeft: shellRect.left,
      shellWidth: shellRect.width,
      extraChildCount: Array.from(shell.children).filter(
        (child) =>
          !child.classList.contains('markdown-code-header') &&
          !child.classList.contains('markdown-code-block')
      ).length,
      headerHeight: headerRect.height,
      headerTop: headerRect.top,
      headerLeft: headerRect.left,
      headerRight: headerRect.right,
      headerBackground: headerStyle.backgroundColor,
      headerBackgroundImage: headerStyle.backgroundImage,
      headerBottomBorderWidth: headerStyle.borderBottomWidth,
      languageText: (language.textContent ?? '').trim(),
      languageLeft: languageRect.left,
      languageTop: languageRect.top,
      languageColor: languageStyle.color,
      languageFontSize: languageStyle.fontSize,
      languageFontWeight: languageStyle.fontWeight,
      iconWidth: iconRect.width,
      iconHeight: iconRect.height,
      iconLeft: iconRect.left,
      iconColor: getComputedStyle(icon).color,
      iconPath: icon.querySelector('svg path')?.getAttribute('d') ?? '',
      hasCopy: Boolean(copy),
      copyLabel: copy?.getAttribute('aria-label') ?? null,
      copied: copy?.getAttribute('data-copied') ?? null,
      copyWidth: copyRect?.width ?? 0,
      copyHeight: copyRect?.height ?? 0,
      copyLeft: copyRect?.left ?? 0,
      copyRight: copyRect?.right ?? 0,
      copyTop: copyRect?.top ?? 0,
      copyColor: copyStyle?.color ?? null,
      copyBackground: copyStyle?.backgroundColor ?? null,
      copyRadius: copyStyle?.borderTopLeftRadius ?? null,
      preBackground: preStyle.backgroundColor,
      preBorderWidth: preStyle.borderTopWidth,
      preRadius: preStyle.borderTopLeftRadius,
      prePaddingTop: preStyle.paddingTop,
      prePaddingLeft: preStyle.paddingLeft,
      preTop: preRect.top,
      preClientWidth: pre.clientWidth,
      preScrollWidth: pre.scrollWidth,
      preScrollLeft: pre.scrollLeft,
      codeBackground: codeStyle.backgroundColor,
      codeBorderWidth: codeStyle.borderTopWidth,
      codeRadius: codeStyle.borderTopLeftRadius,
      codeFontSize: codeStyle.fontSize,
      codeTop: codeRect.top,
      codeColor: codeStyle.color,
      codeText: code.textContent ?? '',
      codeTokenCount: tokens.length,
      tokenColor: coloredSpan ? getComputedStyle(coloredSpan).color : null
    }
  })
}

const readCodeBlocks = (page: Page): Promise<CodeBlockSample[]> =>
  page.evaluate(readCodeBlocksInPage)

type StreamingSample = {
  t: number
  lang: string
  hasCopy: boolean
  tokens: number
  headerHeight: number
  preTop: number
  shellHeight: number
}

/** 在 renderer 内按帧记录流式期间的代码块状态，只读。 */
const installStreamingRecorderInPage = (): void => {
  const bucket = window as unknown as {
    __ncCodeBlockFrames?: StreamingSample[]
    __ncStopCodeBlockFrames?: boolean
  }
  const frames: StreamingSample[] = []
  bucket.__ncCodeBlockFrames = frames
  bucket.__ncStopCodeBlockFrames = false
  const seen = new Set<string>()
  const tick = (): void => {
    if (bucket.__ncStopCodeBlockFrames) return
    const answers = document.querySelectorAll('[data-testid^="workbench-assistant-final-answer-"]')
    const answer = answers.item(answers.length - 1)
    if (answer) {
      for (const shellNode of Array.from(answer.querySelectorAll('.markdown-code-shell'))) {
        const shell = shellNode as HTMLElement
        const header = shell.querySelector<HTMLElement>('.markdown-code-header')
        const pre = shell.querySelector<HTMLElement>('pre.markdown-code-block')
        const code = pre?.querySelector<HTMLElement>('code')
        if (!header || !pre || !code) continue
        const sample: StreamingSample = {
          t: performance.now(),
          lang: (header.querySelector('.markdown-code-lang')?.textContent ?? '').trim(),
          hasCopy: Boolean(header.querySelector('.markdown-code-copy')),
          tokens: code.querySelectorAll('span').length,
          headerHeight: header.getBoundingClientRect().height,
          preTop: pre.getBoundingClientRect().top,
          shellHeight: shell.getBoundingClientRect().height
        }
        const signature = `${sample.lang}|${sample.hasCopy}|${sample.tokens}`
        if (seen.has(signature)) continue
        seen.add(signature)
        frames.push(sample)
      }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

const collectStreamingSamples = (page: Page): Promise<StreamingSample[]> =>
  page.evaluate(() => {
    const bucket = window as unknown as {
      __ncCodeBlockFrames?: StreamingSample[]
      __ncStopCodeBlockFrames?: boolean
    }
    bucket.__ncStopCodeBlockFrames = true
    return bucket.__ncCodeBlockFrames || []
  })

/** Windows 剪贴板会把纯文本换行规范化为 CRLF；比较内容时统一按 LF。 */
const normalizeClipboardNewlines = (value: string): string => value.replace(/\r\n/g, '\n')

/** 读取 CSS 长度数值；用于容忍缩放下的几何量化（见测试计划 §2，0.05px 以内）。 */
const cssPx = (value: string | null): number => {
  const parsed = Number.parseFloat(value ?? '')
  return Number.isFinite(parsed) ? parsed : Number.NaN
}
/** Chromium 将 1 CSS px 的边框向下对齐到整设备像素，至少一像素。Retina 2× 屏幕上应为两像素。 */
const isOneCssPixelBorder = (value: string | null, dpr: number): boolean =>
  Math.abs(cssPx(value) * dpr - Math.max(1, Math.floor(dpr))) <= 0.06

const waitForClipboardText = async (
  page: Page,
  read: () => Promise<string>,
  expected: string,
  timeoutMs = 8_000
): Promise<string> => {
  const deadline = Date.now() + timeoutMs
  let current = ''
  for (;;) {
    current = normalizeClipboardNewlines(await read())
    if (current === expected) return current
    if (Date.now() >= deadline) {
      throw new Error(
        `clipboard did not match within ${timeoutMs}ms; expected=${JSON.stringify(expected).slice(0, 200)} actual=${JSON.stringify(current).slice(0, 200)}`
      )
    }
    await page.waitForTimeout(120)
  }
}

const selectThemeThroughUi = async (page: Page, theme: 'light' | 'dark'): Promise<void> => {
  await navigateToSettingsSection(page, 'general')
  await page.getByTestId(`settings-theme-${theme}`).click()
  await page.waitForFunction(
    async (expected: string) => {
      if (document.documentElement.dataset.theme !== expected) return false
      const settings = await window.api.appSettingsGet()
      return settings.theme === expected
    },
    theme,
    { timeout: 15_000 }
  )
}

const waitForFinalCodeBlocks = (page: Page, expectedCount: number): Promise<void> =>
  page.waitForFunction(
    (count: number) => {
      const answers = document.querySelectorAll(
        '[data-testid^="workbench-assistant-final-answer-"]'
      )
      const answer = answers.item(answers.length - 1)
      if (!answer) return false
      const shells = answer.querySelectorAll('.markdown-code-shell')
      if (shells.length !== count) return false
      return Array.from(shells).every(
        (shell) => shell.querySelector('.markdown-code-copy') !== null
      )
    },
    expectedCount,
    { timeout: 60_000 }
  )

/** 从设置页返回工作台，必要时重新点选原伙伴，等历史里的三段代码块重新出现。 */
const reopenPartnerConversation = async (page: Page, expectedCount: number): Promise<void> => {
  await page.evaluate(() => {
    window.location.hash = '#/'
  })
  await navigateToWorkbench(page, { waitForSessionListText: false })
  const alreadyThere = await page
    .locator('[data-testid^="workbench-assistant-final-answer-"] .markdown-code-shell')
    .first()
    .isVisible()
    .catch(() => false)
  if (!alreadyThere) {
    const partnerRow = page
      .locator(`[data-testid^="${workbenchSelectors.partnerItemPrefix}"]`)
      .filter({ hasText: PARTNER_NAME })
      .first()
    await partnerRow.click()
  }
  await waitForFinalCodeBlocks(page, expectedCount)
}

describe('workbench run e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          'WB-COMPOSER-019-AC1',
          'WB-COMPOSER-019-AC5',
          'WB-COMPOSER-019-AC2',
          'WB-COMPOSER-019-AC3',
          'WB-COMPOSER-019-AC4',
          'WB-COMPOSER-003-AC10',
          'WB-SESSION-017-AC1',
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description:
          '真实模型输出带语言与未标注语言的围栏代码块，验证头部行语言名、纯文本、单块复制、单层底色、横向滚动与流式未闭合行为。',
        fixtures: [],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const target = loadWorkbenchLiveModelEnv()
          await configureLiveModelThroughSettingsUi(page, target)
          await navigateToWorkbench(page)
          await createPartnerThroughWorkbenchUi(page, PARTNER_NAME)
          await selectWorkbenchModel(page, target.modelName)
          const readClipboard = async (): Promise<string> =>
            runtime.electronApp.evaluate(({ clipboard }) => clipboard.readText())
          await runtime.electronApp.evaluate(({ clipboard }) => clipboard.writeText(''))

          await page.evaluate(installStreamingRecorderInPage)
          const startedAtMs = Date.now()
          await sendWorkbenchMessage(page, PROMPT)
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            startedAtMs,
            target.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, evidence, 0.9)
          const streamingSamples = await collectStreamingSamples(page)
          await waitForFinalCodeBlocks(page, 3)
          await page.waitForTimeout(250)

          const lightBlocks = await readCodeBlocks(page)
          await runtime.captureScreenshot({
            name: 'codeblock-light',
            message: '浅色主题下三段围栏代码：头部行有图标、语言名与复制按钮，只有一层外壳底色。'
          })

          const blockShell = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantFinalAnswerPrefix
          )
            .last()
            .locator('.markdown-code-shell')
          const copyButtons = blockShell.locator('.markdown-code-copy')
          const bashCopy = copyButtons.nth(0)

          // 复制按钮四态中的常态、悬停与成功态（键盘 focus-visible 由样式与人工边界覆盖）。
          await page.mouse.move(0, 0)
          await page.waitForTimeout(180)
          const copyRestStyle = await copyButtons.nth(0).evaluate((button) => {
            const style = getComputedStyle(button)
            return { color: style.color, background: style.backgroundColor }
          })
          await copyButtons.nth(0).hover()
          await page.waitForTimeout(240)
          const copyHoverStyle = await copyButtons.nth(0).evaluate((button) => {
            const style = getComputedStyle(button)
            return { color: style.color, background: style.backgroundColor }
          })

          const bashText = lightBlocks[0]?.codeText ?? ''
          await bashCopy.click()
          const successToast = await waitForAntMessageText(page, '已复制', 5_000)
          const clipboardAfterCopy = await waitForClipboardText(page, readClipboard, bashText)
          const copiedState = await copyButtons.nth(0).evaluate((button) => {
            const style = getComputedStyle(button)
            return {
              copied: button.getAttribute('data-copied'),
              label: button.getAttribute('aria-label'),
              color: style.color,
              svgMarkup: button.innerHTML
            }
          })
          await runtime.captureScreenshot({
            name: 'codeblock-copied',
            message: '点击首块复制后按钮显示中性色对勾，页面提示已复制。'
          })
          await page.waitForTimeout(2_500)
          // 点击后指针仍在按钮上，属于悬停态；先移开指针再采恢复后的常态。
          await page.mouse.move(0, 0)
          await page.waitForTimeout(240)
          const afterFeedback = await copyButtons.nth(0).evaluate((button) => {
            const style = getComputedStyle(button)
            return {
              copied: button.getAttribute('data-copied'),
              color: style.color,
              svgMarkup: button.innerHTML
            }
          })

          // 页脚复制消息仍复制完整 Markdown。
          await runtime.electronApp.evaluate(({ clipboard }) => clipboard.writeText(''))
          // getWorkbenchPrefixLocator 会自动补结尾连字符，这里给不带连字符的前缀。
          const footerCopy = getWorkbenchPrefixLocator(page, 'workbench-assistant-copy').last()
          await footerCopy.click()
          await waitForAntMessageText(page, '已复制', 5_000)
          let footerClipboard = ''
          const footerDeadline = Date.now() + 8_000
          for (;;) {
            footerClipboard = await readClipboard()
            if (/```bash/.test(footerClipboard)) break
            if (Date.now() >= footerDeadline) break
            await page.waitForTimeout(120)
          }

          // 长命令横向滚动：只动 pre，头部行与复制键纹丝不动，且不存在遮罩子节点。
          const scrolled = await blockShell.nth(0).evaluate((shell) => {
            const header = shell.querySelector<HTMLElement>('.markdown-code-header')!
            const pre = shell.querySelector<HTMLPreElement>('pre.markdown-code-block')!
            const copy = shell.querySelector<HTMLElement>('.markdown-code-copy')!
            const shellRect = shell.getBoundingClientRect()
            const before = {
              headerLeft: header.getBoundingClientRect().left,
              headerRight: header.getBoundingClientRect().right,
              headerTop: header.getBoundingClientRect().top,
              copyLeft: copy.getBoundingClientRect().left,
              copyTop: copy.getBoundingClientRect().top
            }
            pre.scrollLeft = pre.scrollWidth
            const after = {
              headerLeft: header.getBoundingClientRect().left,
              headerRight: header.getBoundingClientRect().right,
              headerTop: header.getBoundingClientRect().top,
              copyLeft: copy.getBoundingClientRect().left,
              copyTop: copy.getBoundingClientRect().top
            }
            return {
              before,
              after,
              scrollLeft: pre.scrollLeft,
              clientWidth: pre.clientWidth,
              scrollWidth: pre.scrollWidth,
              shellRight: shellRect.right,
              shellLeft: shellRect.left,
              headerBackgroundImage: getComputedStyle(header).backgroundImage,
              headerBottom: header.getBoundingClientRect().bottom,
              preTop: pre.getBoundingClientRect().top
            }
          })
          await runtime.captureScreenshot({
            name: 'codeblock-scrolled',
            message: '超长 bash 命令横向滚到末尾后，头部行与复制按钮仍在原位。'
          })

          // 深色主题下同样只有一层块底色，高亮主题跟着切到 oneDark。
          await selectThemeThroughUi(page, 'dark')
          await reopenPartnerConversation(page, 3)
          await page.waitForTimeout(350)
          const darkBlocks = await readCodeBlocks(page)
          await runtime.captureScreenshot({
            name: 'codeblock-dark',
            message: '深色主题下代码块外壳与头部同一底色，内层不再出现亮底条带。'
          })
          await selectThemeThroughUi(page, 'light')
          await reopenPartnerConversation(page, 3)

          // 行内代码保持原有浅底、细边框与圆角（写在最后一行正文里）。
          const inlineCode = await page.evaluate(() => {
            const answers = document.querySelectorAll(
              '[data-testid^="workbench-assistant-final-answer-"]'
            )
            const answer = answers.item(answers.length - 1)
            const node = answer?.querySelector<HTMLElement>('p code.markdown-inline-code') ?? null
            if (!node) return null
            const style = getComputedStyle(node)
            return {
              text: node.textContent ?? '',
              background: style.backgroundColor,
              borderWidth: style.borderTopWidth,
              dpr: window.devicePixelRatio,
              radius: style.borderTopLeftRadius,
              inline: node.closest('pre') === null && node.parentElement?.tagName === 'P'
            }
          })

          await runtime.assertThat(
            lightBlocks.length === 3 &&
              lightBlocks.every((block) => block.hasCopy) &&
              Boolean(inlineCode?.inline),
            {
              name: 'codeblock-shells',
              message: '最终回答应渲染三段围栏代码，每段都有复制按钮，并保留一段行内代码。',
              data: { count: lightBlocks.length, inlineCode }
            }
          )
          const [bashBlock, plainBlock, pythonBlock] = lightBlocks
          await runtime.assertThat(
            Boolean(
              bashBlock &&
              plainBlock &&
              pythonBlock &&
              bashBlock.languageText === 'Bash' &&
              plainBlock.languageText === '纯文本' &&
              pythonBlock.languageText === 'Python' &&
              bashBlock.iconPath !== plainBlock.iconPath &&
              bashBlock.iconWidth >= 14 - 0.05 &&
              bashBlock.iconWidth <= 14 + 0.05 &&
              bashBlock.iconHeight >= 14 - 0.05 &&
              bashBlock.iconHeight <= 14 + 0.05 &&
              bashBlock.languageFontSize === '12px' &&
              Number(bashBlock.languageFontWeight) >= 600 &&
              Math.abs(bashBlock.headerHeight - 34) <= 0.05 &&
              Math.abs(plainBlock.headerHeight - 34) <= 0.05 &&
              Math.abs(pythonBlock.headerHeight - 34) <= 0.05 &&
              bashBlock.headerBackgroundImage === 'none' &&
              isOneCssPixelBorder(bashBlock.headerBottomBorderWidth, bashBlock.dpr) &&
              isOneCssPixelBorder(plainBlock.headerBottomBorderWidth, plainBlock.dpr) &&
              isOneCssPixelBorder(pythonBlock.headerBottomBorderWidth, pythonBlock.dpr)
            ),
            {
              name: 'codeblock-header-language-and-icon',
              message:
                '头部行高 34px：bash 显示 Bash、无语言围栏显示纯文本、python 显示 Python；有语言与纯文本使用不同图标，图标 14px，语言名 12px/600。',
              data: lightBlocks.map((block) => ({
                languageText: block.languageText,
                iconPath: block.iconPath.slice(0, 24),
                iconWidth: block.iconWidth,
                iconHeight: block.iconHeight,
                languageFontSize: block.languageFontSize,
                languageFontWeight: block.languageFontWeight,
                headerHeight: block.headerHeight,
                headerBackgroundImage: block.headerBackgroundImage,
                headerBottomBorderWidth: block.headerBottomBorderWidth
              }))
            }
          )
          await runtime.assertThat(
            lightBlocks.every(
              (block) =>
                block.shellBackground === 'rgb(251, 251, 250)' &&
                block.headerBackground === 'rgb(251, 251, 250)' &&
                block.preBackground === 'rgba(0, 0, 0, 0)' &&
                block.codeBackground === 'rgba(0, 0, 0, 0)' &&
                block.preBorderWidth === '0px' &&
                block.codeBorderWidth === '0px' &&
                block.preRadius === '0px' &&
                block.codeRadius === '0px' &&
                isOneCssPixelBorder(block.shellBorderWidth, block.dpr) &&
                block.shellRadius === '8px' &&
                block.extraChildCount === 0 &&
                block.prePaddingTop === '12px' &&
                block.prePaddingLeft === '14px' &&
                block.languageColor === 'rgb(55, 53, 47)' &&
                block.iconColor === 'rgb(120, 119, 116)' &&
                block.preTop >= block.headerTop
            ),
            {
              name: 'codeblock-single-layer-light',
              message:
                '浅色主题下三段代码块外壳与头部同为 #FBFBFA，pre 与 code 背景透明、无边框圆角，只有外壳一层底色、1px 描边和 8px 圆角。',
              data: lightBlocks.map((block) => ({
                shellBackground: block.shellBackground,
                headerBackground: block.headerBackground,
                preBackground: block.preBackground,
                codeBackground: block.codeBackground,
                preBorderWidth: block.preBorderWidth,
                codeBorderWidth: block.codeBorderWidth,
                preRadius: block.preRadius,
                codeRadius: block.codeRadius,
                shellBorderWidth: block.shellBorderWidth,
                shellRadius: block.shellRadius,
                extraChildCount: block.extraChildCount,
                prePaddingTop: block.prePaddingTop,
                prePaddingLeft: block.prePaddingLeft,
                languageColor: block.languageColor,
                iconColor: block.iconColor
              }))
            }
          )
          await runtime.assertThat(
            lightBlocks.every(
              (block) =>
                block.hasCopy &&
                block.copyLabel === '复制代码' &&
                block.copyWidth >= 28 - 0.05 &&
                block.copyWidth <= 28 + 0.05 &&
                block.copyHeight >= 28 - 0.05 &&
                block.copyHeight <= 28 + 0.05 &&
                block.copyRadius === '6px' &&
                Math.abs(block.shellLeft + block.shellWidth - 1 - block.copyRight - 6) <= 1 &&
                Math.abs(block.copyTop - (block.headerTop + 3)) <= 1 &&
                Math.abs(block.iconLeft - (block.headerLeft + 14)) <= 1
            ),
            {
              name: 'codeblock-copy-geometry',
              message:
                '复制按钮 28×28、6px 圆角，距头部右侧 6px、顶部 3px，与头部高度居中；图标起点与左内距 14px 的代码文字对齐。',
              data: lightBlocks.map((block) => ({
                hasCopy: block.hasCopy,
                copyLabel: block.copyLabel,
                copyWidth: block.copyWidth,
                copyHeight: block.copyHeight,
                copyRadius: block.copyRadius,
                copyRightGap: block.shellLeft + block.shellWidth - 1 - block.copyRight,
                copyTopOffset: block.copyTop - block.headerTop,
                iconLeftOffset: block.iconLeft - block.headerLeft
              }))
            }
          )
          await runtime.assertThat(
            copyRestStyle.color === 'rgb(120, 119, 116)' &&
              copyRestStyle.background === 'rgba(0, 0, 0, 0)' &&
              copyHoverStyle.color === 'rgb(55, 53, 47)' &&
              copyHoverStyle.background === 'rgb(239, 239, 238)' &&
              copiedState.copied === 'true' &&
              copiedState.label === '复制代码' &&
              copiedState.color === 'rgb(55, 53, 47)' &&
              copiedState.svgMarkup !== afterFeedback.svgMarkup &&
              afterFeedback.copied === null &&
              afterFeedback.color === 'rgb(120, 119, 116)' &&
              successToast.includes('已复制'),
            {
              name: 'codeblock-copy-states',
              message:
                '复制键常态中性灰无底、悬停浅灰底配正文色图标、成功后切对勾并转为正文色，约 2 秒后恢复原态并提示已复制。',
              data: { copyRestStyle, copyHoverStyle, copiedState, afterFeedback }
            }
          )
          await runtime.assertThat(
            clipboardAfterCopy === bashText &&
              bashText.includes(`${MARKER}-part1.log`) &&
              bashText.includes(`${MARKER}-part2.log`) &&
              !clipboardAfterCopy.includes('Bash') &&
              !clipboardAfterCopy.includes('```') &&
              /^```bash/m.test(footerClipboard) &&
              /^```/m.test(footerClipboard) &&
              footerClipboard.includes(PARTNER_NAME) === false &&
              footerClipboard.length > bashText.length + plainBlock.codeText.length,
            {
              name: 'codeblock-copy-content',
              message:
                '单块复制得到的剪贴板文本等于该代码块原文，不含头部语言名与围栏标记；页脚复制消息仍得到含围栏标记与语言名的完整 Markdown。',
              data: {
                clipboard: clipboardAfterCopy.slice(0, 400),
                clipboardLength: clipboardAfterCopy.length,
                bashTextLength: bashText.length,
                footerClipboard: footerClipboard.slice(0, 400),
                footerClipboardLength: footerClipboard.length
              }
            }
          )
          await runtime.assertThat(
            bashBlock &&
              bashBlock.preScrollWidth > bashBlock.preClientWidth &&
              scrolled.scrollLeft > 0 &&
              scrolled.before.headerLeft === scrolled.after.headerLeft &&
              scrolled.before.headerRight === scrolled.after.headerRight &&
              scrolled.before.headerTop === scrolled.after.headerTop &&
              scrolled.before.copyLeft === scrolled.after.copyLeft &&
              scrolled.before.copyTop === scrolled.after.copyTop &&
              scrolled.headerBackgroundImage === 'none' &&
              Math.abs(scrolled.preTop - scrolled.headerBottom) <= 0.5,
            {
              name: 'codeblock-horizontal-scroll',
              message:
                '超长命令在 pre 内横向滚动时，头部行与复制按钮位置不变，代码区紧接头部下方且没有渐变遮罩。',
              data: {
                metrics: scrolled,
                preScrollWidth: bashBlock?.preScrollWidth,
                preClientWidth: bashBlock?.preClientWidth
              }
            }
          )
          await runtime.assertThat(
            plainBlock?.codeText.includes(`${MARKER}-key`) === true &&
              plainBlock?.codeText.includes(`${MARKER}-plain-line2`) === true &&
              plainBlock.codeTokenCount === 0 &&
              pythonBlock?.codeText.includes(PYTHON_FN_NAME) === true &&
              (pythonBlock?.codeTokenCount ?? 0) > 0 &&
              pythonBlock?.tokenColor !== null &&
              pythonBlock?.tokenColor !== pythonBlock?.codeColor &&
              bashBlock?.codeTokenCount !== undefined &&
              bashBlock.codeTokenCount > 0 &&
              bashBlock.tokenColor !== null &&
              bashBlock.tokenColor !== bashBlock.codeColor,
            {
              name: 'codeblock-highlight-tokens',
              message:
                '纯文本围栏不做 token 着色；bash 与 python 在收口后带主题 token 颜色，且颜色不同于代码基色。',
              data: {
                plainText: plainBlock?.codeText.slice(0, 160),
                plainTokens: plainBlock?.codeTokenCount,
                pythonTokens: pythonBlock?.codeTokenCount,
                pythonTokenColor: pythonBlock?.tokenColor,
                pythonCodeColor: pythonBlock?.codeColor,
                bashTokens: bashBlock?.codeTokenCount,
                bashTokenColor: bashBlock?.tokenColor,
                bashCodeColor: bashBlock?.codeColor
              }
            }
          )
          await runtime.assertThat(
            darkBlocks.length === 3 &&
              darkBlocks.every(
                (block) =>
                  block.shellBackground === 'rgb(32, 32, 32)' &&
                  block.headerBackground === 'rgb(32, 32, 32)' &&
                  block.preBackground === 'rgba(0, 0, 0, 0)' &&
                  block.codeBackground === 'rgba(0, 0, 0, 0)' &&
                  block.preBorderWidth === '0px' &&
                  block.codeBorderWidth === '0px' &&
                  block.shellBorderColor === 'rgb(47, 47, 47)' &&
                  block.languageColor === 'rgb(212, 212, 212)' &&
                  block.iconColor === 'rgb(154, 154, 151)' &&
                  block.shellColor === 'rgb(230, 230, 230)' &&
                  block.copyColor === 'rgb(154, 154, 151)' &&
                  Math.abs(block.headerHeight - 34) <= 0.05
              ) &&
              darkBlocks[0]?.tokenColor !== null &&
              darkBlocks[0]?.tokenColor !== darkBlocks[0]?.codeColor &&
              darkBlocks[2]?.tokenColor !== null,
            {
              name: 'codeblock-single-layer-dark',
              message:
                '深色主题下外壳与头部同为 #202020，描边 #2F2F2F，pre 与 code 背景透明：只有一层块底色，高亮 token 换成暗色主题配色。',
              data: darkBlocks.map((block) => ({
                shellBackground: block.shellBackground,
                headerBackground: block.headerBackground,
                preBackground: block.preBackground,
                codeBackground: block.codeBackground,
                shellBorderColor: block.shellBorderColor,
                languageColor: block.languageColor,
                iconColor: block.iconColor,
                copyColor: block.copyColor,
                codeColor: block.codeColor,
                tokenColor: block.tokenColor,
                headerHeight: block.headerHeight
              }))
            }
          )
          const unclosedSamples = streamingSamples.filter((sample) => !sample.hasCopy)
          await runtime.assertThat(
            unclosedSamples.length > 0 &&
              unclosedSamples.every(
                (sample) =>
                  sample.tokens === 0 &&
                  sample.lang.length > 0 &&
                  Math.abs(sample.headerHeight - 34) <= 0.05
              ) &&
              streamingSamples.some(
                (sample) =>
                  sample.hasCopy &&
                  sample.lang === 'Bash' &&
                  Math.abs(sample.headerHeight - 34) <= 0.05
              ) &&
              streamingSamples.some((sample) => sample.hasCopy && sample.lang === 'Python') &&
              streamingSamples.some((sample) => sample.hasCopy && sample.lang === '纯文本'),
            {
              name: 'codeblock-streaming-unclosed',
              message:
                '流式期间未闭合围栏已显示 34px 头部与语言名，但没有复制按钮也不做语法高亮；闭合后复制按钮才出现。',
              data: { sampleCount: streamingSamples.length, streamingSamples }
            }
          )
          await runtime.assertThat(
            inlineCode !== null &&
              inlineCode.background !== 'rgba(0, 0, 0, 0)' &&
              isOneCssPixelBorder(inlineCode.borderWidth, inlineCode.dpr) &&
              inlineCode.radius === '6px' &&
              inlineCode.text.includes('npm run check'),
            {
              name: 'codeblock-inline-code-unchanged',
              message: '行内代码保持原有浅底、1px 细边框与 6px 圆角，不套用围栏外壳。',
              data: inlineCode
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
          return {}
        },
        assert: async () => {}
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
