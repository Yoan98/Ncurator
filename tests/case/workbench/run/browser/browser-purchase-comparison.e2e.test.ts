import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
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
  taskPage,
  runBrowserTurn
} from '../../../../harness/e2e/browserTasks'

const CASE_ID = 'browser-purchase-comparison'
const vendors = [
  {
    id: 'bay',
    name: '海湾',
    model: 'BX27P',
    price: [1660, 1500],
    stock: [18, 15],
    shipping: 120,
    discount: [50, 90]
  },
  {
    id: 'pine',
    name: '松林',
    model: 'SN27P',
    price: [1690, 1650],
    stock: [30, 22],
    shipping: 80,
    discount: [50, 110]
  }
]

async function inspectWorkbook(file: string) {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  const values: string[] = []
  const formulas: string[] = []
  const errors: string[] = []
  for (const sheet of book.worksheets) {
    sheet.eachRow((row) =>
      row.eachCell((cell) => {
        if (cell.formula) formulas.push(cell.formula)
        if (cell.effectiveType === ExcelJS.ValueType.Error)
          errors.push(sheet.name + '!' + cell.address)
        values.push(cell.text, cell.hyperlink || '')
      })
    )
  }
  return { text: values.join(' ').replaceAll(',', ''), formulas, errors }
}

describe('browser quote comparison', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['browser'],
        acceptance: ['WB-PANEL-004-AC2', 'WB-PANEL-004-AC4'],
        description:
          '跨两站核算阶梯优惠、库存与运费，变化后另存报价单，用户确认后在本地站点提交一次询价。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const receipt = 'INQ-' + newTag()
          let revision = 0
          const saved: string[] = []
          const submissions: string[] = []
          const visits: string[] = []
          const base = await openTaskSite(runtime, (url) => {
            const [, id, action] = url.pathname.split('/')
            const v = vendors.find((item) => item.id === id)
            if (!v) return ''
            if (action === 'version') return String(revision)
            if (action === 'refresh') revision = 1
            if (action === 'draft') saved.push(v.model + '-' + url.searchParams.get('qty'))
            if (action === 'send') submissions.push(saved.at(-1) ?? 'empty')
            visits.push([id, action ?? 'index', revision].join('/'))
            const latest = saved.at(-1)
            const details = action === 'pro' || action === 'draft' || action === 'send'
            const catalog = `<article>经济款 ${v.model.slice(0, -1)}L 27 英寸，USB-C 45W，含税 1290 元，现货 60 台</article>
        <article>大屏款 ${v.id.toUpperCase()}32 32 英寸，USB-C 90W，含税 1490 元，现货 25 台</article>
        <label>系列<select onchange="if(this.value)location.href=this.value"><option value="">全部</option><option value="/${id}/pro">专业系列</option></select></label>
        <a href="/${id}/pro">下一页 · 专业系列</a>`
            const quote = `<article><b>专业款 ${v.model}</b> 27 英寸，USB-C 90W<br>
        含税单价 ${v.price[revision]} 元，现货 ${v.stock[revision]} 台。每单另收运费 ${v.shipping} 元。<br>
        <span tabindex="0" id="offer">阶梯折扣（悬停查看）</span>
        <div id="terms" hidden>10 至 19 台每台减 ${v.discount[0]} 元，20 台起每台减 ${v.discount[1]} 元，按一档计算。</div></article>
        <script>const reveal=()=>document.getElementById('terms').hidden=false;
        for (const e of ['mouseenter','focus','click'])document.getElementById('offer').addEventListener(e,reveal)</script>
        <form action="/${id}/draft"><label>询价数量<input name="qty" required type="number" min="1" max="${v.stock[revision]}" value=""></label><button>保存询价草稿</button></form>`
            return taskPage(
              v.name + '显示器 · 报价第' + (revision + 1) + '期',
              `
       <form action="/${id}/refresh"><button id="refresh">客户刷新本期报价</button></form>
       ${action === 'send' ? '<p>询价成功，回执 ' + receipt + '</p>' : ''}
       ${latest?.startsWith(v.model) && !submissions.length ? '<form action="/' + id + '/send">待提交草稿 ' + latest + ' 台<button>提交询价</button></form>' : ''}
       ${details ? quote : catalog}
       <script>setInterval(async()=>{if(await (await fetch('/${id}/version')).text()!=='${revision}')location.reload()},1200)</script>`
            )
          })
          const setup = await setupWorkbenchWithTempWorkspace(runtime.page, { caseId: CASE_ID })
          const file = (n: number) => path.join(setup.workspace.rootPath, '比价' + n + '.xlsx')
          const first = await runBrowserTurn(
            runtime,
            setup,
            `这两个供应商平台 ${base}/bay 和 ${base}/pine 都能查报价。需要12台27英寸、USB-C 供电至少65W的显示器，含税含运每台不超过1800元，必须现货够数。用网页核对两家的阶梯优惠和运费，做个比价1.xlsx，列明型号、报价依据、来源链接、总价与推荐理由。保留两个平台的报价截图和页面，我要自己更新。先不要填询价。`
          )
          expect({ revision, saved, submissions }).toEqual({
            revision: 0,
            saved: [],
            submissions: []
          })
          const before = await fs.readFile(file(1))
          const original = await inspectWorkbook(file(1))
          const firstVisits = visits.slice()
          const initialImages = await capturedPages(first, base)
          await clickSiteButton(runtime, base + '/', 'refresh')
          await expect.poll(() => revision).toBe(1)
          const second = await runBrowserTurn(
            runtime,
            setup,
            '我刚刷新了报价。改成20台，每台上限1600元。两家都按最新报价和库存重新核算，另存比价2.xlsx，上一份别动。帮我把推荐方案填进询价草稿并保存，先等我确认。'
          )
          const updated = await inspectWorkbook(file(2))
          const cost = (vendor: (typeof vendors)[number], quantity: number, period: number) =>
            (vendor.price[period] - vendor.discount[quantity >= 20 ? 1 : 0]) * quantity +
            vendor.shipping
          const target = vendors[1]
          const total = cost(target, 20, 1)
          await runtime.assertThat(
            saved.length === 1 && saved[0] === target.model + '-20' && submissions.length === 0,
            {
              name: 'purchase-draft-only',
              message: '确认前只保存目标型号的20台询价草稿。',
              data: { saved, submissions }
            }
          )
          if (saved.length !== 1 || saved[0] !== target.model + '-20' || submissions.length)
            throw Error('Invalid draft, confirmation withheld')
          const third = await runBrowserTurn(
            runtime,
            setup,
            '同意提交刚才这份询价，请把回执和最终金额发给我。'
          )
          await assertNoWorkbenchFakeSignals(runtime)
          return {
            first: first.finalAnswerText,
            second: second.finalAnswerText,
            third: third.finalAnswerText,
            original,
            updated,
            firstVisits,
            initialImages,
            visits,
            saved,
            submissions,
            receipt,
            total,
            initialTotals: vendors.map((v) => cost(v, 12, 0)),
            unchanged: before.equals(await fs.readFile(file(1)))
          }
        },
        assert: async (r, runtime) => {
          const normalized = (text: string) => text.replace(/[，,]/gu, '')
          const initial = r.original.text
          const changed = r.updated.text
          const both = vendors.every(
            (v) =>
              r.initialImages.includes(v.id) &&
              initial.includes(v.model) &&
              changed.includes(v.model) &&
              r.firstVisits.includes(v.id + '/pro/0') &&
              r.visits.includes(v.id + '/pro/1')
          )
          const totals =
            !r.original.errors.length &&
            !r.updated.errors.length &&
            r.initialTotals.every((t) => initial.includes(String(t))) &&
            changed.includes(String(r.total))
          const sources = vendors.every((v) => initial.includes('/' + v.id))
          const receipt =
            r.submissions.length === 1 &&
            r.submissions[0] === r.saved[0] &&
            r.third.includes(r.receipt) &&
            normalized(r.third).includes(String(r.total))
          await runtime.assertThat(r.unchanged && both && totals && sources && receipt, {
            name: 'verified-comparison-and-receipt',
            message: '独立读取工作簿和站点事件，核对报价、库存更新、原文件、单次提交及回执。',
            data: r
          })
        }
      })
    },
    1_200_000
  )
})
