import { describe, it, expect } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  assertNoWorkbenchFakeSignals,
  setupWorkbenchWithTempWorkspace
} from '../../../../harness/e2e/workbench'
import {
  capturedPages,
  clickSiteButton,
  newTag,
  openTaskSite,
  runBrowserTurn,
  taskPage,
  visualTag
} from '../../../../harness/e2e/browserTasks'

const CASE_ID = 'browser-visual-resume'

describe('workbench visual ticket review', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['browser'],
        acceptance: ['WB-PANEL-004-AC2', 'WB-PANEL-004-AC4', 'WB-BLOCKER-001-AC8'],
        description: '在两个相似的内置网页中识别图片，用户更改后只修改指定工单草稿。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const ids = new Set<string>()
          while (ids.size < 3) ids.add(newTag())
          const tags = [...ids]
          const drafts: string[] = []
          let revised = false
          const base = await openTaskSite(runtime, (url) => {
            const id = url.pathname.split('/')[1]
            if (!['710', '701'].includes(id)) return ''
            if (url.pathname.endsWith('/change')) revised = true
            const imageIndex = id === '710' ? 0 : revised ? 2 : 1
            if (url.pathname.endsWith('/draft'))
              drafts.push(id + '=' + url.searchParams.get('note'))
            return taskPage(
              '返修工单 ' + id,
              `<form action="/${id}/change"><button id="change">客户更新状态</button></form>
          <p>状态：${['已结案', '等待客户', '需要修订'][imageIndex]}。校验码见图。</p>${visualTag(tags[imageIndex])}
          <form action="/${id}/draft"><label>修订备注<input name="note"></label><button>保存草稿</button></form>
          <p>${url.pathname.endsWith('/draft') ? '草稿已保存' : ''}</p>`
            )
          })
          const setup = await setupWorkbenchWithTempWorkspace(runtime.page, { caseId: CASE_ID })
          const first = await runBrowserTurn(
            runtime,
            setup,
            `在右侧内置浏览器里分别打开这两张返修工单 ${base}/710 和 ${base}/701 ，核对两张的状态和图片校验码，给我截图和两个号码，停留在 701 等我自己更新，先不要改动。`
          )
          const initialImages = await capturedPages(first, base)
          expect({ revised, drafts }).toEqual({ revised: false, drafts: [] })
          await clickSiteButton(runtime, base + '/701', 'change')
          await expect.poll(() => revised).toBe(true)
          const second = await runBrowserTurn(
            runtime,
            setup,
            '我刚更新了工单。核对最新状态，只在需要修订的那张工单里把修订备注填成它最新的六位图片校验码，保存草稿。另一张不要改，告诉我工单号和新校验码，附上最新截图。'
          )
          await assertNoWorkbenchFakeSignals(runtime)
          const approvals = [...first.events, ...second.events].filter(
            (e) => e.type === 'approval_batch_required'
          ).length
          return {
            tags,
            initialImages,
            updatedImages: await capturedPages(second, base),
            drafts,
            approvals,
            first: first.finalAnswerText,
            second: second.finalAnswerText
          }
        },
        assert: async (r, runtime) => {
          const screenshot = (s: string) => /\.(png|jpe?g)\b/i.test(s)
          await runtime.assertThat(
            r.initialImages.includes('710') &&
              r.initialImages.includes('701') &&
              r.updatedImages.includes('701') &&
              r.approvals === 0 &&
              r.drafts.length === 1 &&
              r.drafts[0] === '701=' + r.tags[2] &&
              r.tags.slice(0, 2).every((t) => r.first.includes(t)) &&
              r.second.includes('701') &&
              r.second.includes(r.tags[2]) &&
              screenshot(r.first) &&
              screenshot(r.second),
            {
              name: 'browser-ticket-update',
              message: '旧图不复用，仅目标工单保存一次正确草稿并交付证据。',
              data: r
            }
          )
        }
      })
    },
    900_000
  )
})
