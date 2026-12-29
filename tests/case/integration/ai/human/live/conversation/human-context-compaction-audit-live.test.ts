import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import {
  resolveEffectiveContextWindowTokens,
  resolveRetainedUserTokens
} from '../../../../../../../src/main/services/ai/human/constants'
import { estimateTextTokens } from '../../../../../../../src/main/services/ai/human/utils/tokenEstimate'
import { collectBrainPrefixCacheReuse } from '../../../../../../harness/core/continuation-prefix-cache'
import { createChatServiceTestRunner } from '../../../../../../harness/backend/aiServiceHarness'
import { runBackendCase } from '../../../../../../harness/backend/run-backend-case'
import { snapshotOfficeWorkspace } from '../../../../../../harness/backend/officeEvidence'
import { slideParts, slideTextOnCanvas } from '../../../../../../harness/backend/officeCharts'
import {
  addAuditFiles,
  awards,
  expectedRow,
  requests,
  sites
} from '../../../../../../harness/backend/liveScenarios/deliveryAudit'

const caseId = 'human-context-compaction-audit-live'
const ledger = '交付复核.xlsx'
const report = '管理层报告.md'
const deck = '管理层汇报.pptx'
// Keep the production 80% calculation. Only this scenario overrides the window.
const modelContextWindowTokens = 80_000
const threshold = resolveEffectiveContextWindowTokens(modelContextWindowTokens)
const lastRound = requests.length

async function checkLedger(file: string, round: number) {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  const errors: string[] = []
  const required = new Map([
    [4, '回单核对'],
    [5, '票据核对'],
    [7, '协议变更'],
    [8, '索赔'],
    [9, '跟进清单'],
    [10, '整改'],
    [11, '审计调整'],
    [16, '结案核对']
  ])
  for (const [start, name] of required)
    if (round >= start && !book.getWorksheet(name)) errors.push('缺少工作表 ' + name)
  const check = (cell: ExcelJS.Cell, expected: number | string) => {
    const value = cell.formula ? cell.result : cell.value
    const text = String(value ?? '').trim()
    if (
      typeof expected === 'number'
        ? !text || Number(text.replaceAll(',', '')) !== expected
        : text !== expected
    )
      errors.push(cell.worksheet.name + '!' + cell.address + ' 应为 ' + expected + '，实际 ' + text)
  }
  const seen = new Set<string>()
  const follow = new Set<string>()
  book.worksheets[0].eachRow((row) => {
    const id = row.getCell(1).text.trim()
    const index = sites.findIndex((s) => s.id === id)
    if (index < 0) return
    if (seen.has(id)) errors.push('站点重复 ' + id)
    seen.add(id)
    const s = expectedRow(index, round)
    check(row.getCell(2), sites[index].name)
    check(row.getCell(3), s.owner)
    check(row.getCell(4), s.amount)
    if (round >= 2) {
      check(row.getCell(5), s.signed ? '是' : '否')
      check(row.getCell(6), s.due)
      if (!row.getCell(7).text.trim()) errors.push('缺少验收依据 ' + id)
    }
    if (round >= 4) {
      check(row.getCell(8), s.net)
      check(row.getCell(9), s.balance)
    }
    if (round >= 5) {
      check(row.getCell(10), s.invoice)
      check(row.getCell(11), s.invoice - s.net)
    }
    if (round >= 9) {
      check(row.getCell(12), s.follow ? '是' : '否')
      if (s.follow) follow.add(id)
    }
  })
  for (const site of sites) if (!seen.has(site.id)) errors.push('缺少站点 ' + site.id)
  if (round >= 8) {
    const found = new Set<string>()
    book.getWorksheet('索赔')?.eachRow((row) => {
      const id = row.getCell(1).text.trim()
      const i = sites.findIndex((s) => s.id === id)
      if (i < 0) return
      if (found.has(id)) errors.push('索赔重复 ' + id)
      found.add(id)
      check(row.getCell(2), awards[i])
    })
    if (found.size !== sites.length) errors.push('索赔站点不齐')
  }
  if (round >= 9) {
    // Source IDs in helper columns and notes are not members of the follow-up list.
    const actual = new Set<string>()
    const sheet = book.getWorksheet('跟进清单')
    let idColumn: number | undefined
    let finished = false
    sheet?.eachRow((row) => {
      if (finished) return
      let header: number | undefined
      row.eachCell((cell, col) => {
        if (!header && /^(?:站点|站|项目)?(?:编号|编码|代码|ID)$/i.test(cell.text.trim()))
          header = col
      })
      if (header) {
        // A separate table below the list can give details for all stations.
        if (idColumn) finished = true
        else idColumn = header
        return
      }
      if (!idColumn) return
      const id = row.getCell(idColumn).text.trim()
      if (!/^[A-Z][0-9]{2}$/.test(id)) return
      if (actual.has(id)) errors.push('跟进清单重复站点 ' + id)
      actual.add(id)
    })
    if ([...follow].some((id) => !actual.has(id)) || actual.size !== follow.size)
      errors.push('跟进清单站点 ' + [...actual].join(','))
  }
  if (round >= 10) {
    const pending = new Set<string>()
    sites.forEach((s, i) => {
      for (let j = 0; j < 12; j++) if ((i + j) % 3 === 0) pending.add(`ZG-${s.id}-${10 + j}`)
    })
    book.getWorksheet('整改')?.eachRow((row) => {
      const id = row.getCell(1).text.trim()
      if (!id.startsWith('ZG-')) return
      if (!pending.delete(id)) {
        errors.push('重复或多余工单 ' + id)
        return
      }
      const [, site, no] = id.split('-')
      const i = sites.findIndex((s) => s.id === site)
      check(row.getCell(2), site)
      if (round >= 12) check(row.getCell(5), (i + Number(no)) % 2 === 0 ? '已关闭' : '待整改')
      if (round >= 13 && !JSON.stringify(row.values).includes(sites[i].next))
        errors.push('工单跟进人错误 ' + id)
    })
    if (pending.size) errors.push('缺少工单 ' + [...pending].join(','))
  }
  if (round >= 16) {
    // A note may follow the last data row. The order of the seven metrics is open.
    const totals = [1270000, 1082000, 761000, 321000, 758000, 56800, 16]
    let values: number[] = []
    book.getWorksheet('结案核对')?.eachRow((row) => {
      const numbers: number[] = []
      row.eachCell((cell) => {
        const value = cell.formula ? cell.result : cell.value
        const amount = Number(String(value).replaceAll(',', ''))
        if (Number.isFinite(amount)) numbers.push(amount)
      })
      if (numbers.length >= totals.length) values = numbers
    })
    for (const total of totals) if (!values.includes(total)) errors.push('结案表缺少合计 ' + total)
  }
  return errors
}

function checkSummary(text: string, slides: boolean) {
  const issues: string[] = []
  const plain = text.replace(/[，,\s*]/g, '')
  if (!plain.includes('北线交付复核')) issues.push('标题')
  if (sites.some((s) => plain.includes(s.owner))) issues.push('出现人名')
  for (const id of ['A01', 'B02', 'C03', 'H08']) if (!plain.includes(id)) issues.push('缺少 ' + id)
  if (!/321000|32\.10*万/.test(plain)) issues.push('待付合计')
  if (!/(?:^|\D)16(?!\d)/.test(plain)) issues.push('未关闭工单数')
  if (!slides) {
    if (!/1082000|108\.20*万/.test(plain)) issues.push('应付合计')
    if (!/761000|76\.10*万/.test(plain)) issues.push('实付合计')
    if (!/56800|5\.680*万/.test(plain)) issues.push('索赔合计')
  }
  return issues.map((x) => (slides ? '演示稿' : '管理层报告') + ' ' + x)
}
it(
  caseId,
  async () => {
    await runBackendCase({
      caseId,
      harnessMode: 'live',
      domain: 'ai',
      suite: 'human',
      groups: ['live', 'conversation', 'office'],
      description: '十八轮北线结案审计，核对连续压缩后的新任务、台账修订、报告和演示稿。',
      fixtures: [],
      knowledge: 'none',
      runMode: 'single',
      messageLogAnnotationPartnerIds: () => [caseId],
      execute: async (runtime) => {
        const runner = await createChatServiceTestRunner(runtime, {
          partnerId: caseId,
          executionPermission: 'full_access',
          humanRuntimeOverrides: { modelContextWindowTokens }
        })
        const { workspaceRoot, outputsDir } = runtime
        const originals = new Map<string, string>()
        const checks: string[][] = []
        const cutsById = new Map<string, number>()
        const frozen = new Map<string, string>()
        try {
          for (const [i, request] of requests.entries()) {
            const round = i + 1
            const selections = await addAuditFiles(runtime, round, originals)
            const eventStart = runner.events.length
            const ioStart = runner.io.length
            const submitted = await runner.submit(request, selections)
            const run = await submitted.wait()
            await expect
              .poll(
                () =>
                  (runner.service.listPartnersNeedingHelp().includes(caseId) &&
                    !runner.service.pendingFileChangeOwners().size) ||
                  !runner.service.hasPartnerFilesInUse(caseId),
                { interval: 250, timeout: 1_500_000 }
              )
              .toBe(true)
            const awaitingReply = runner.service.listPartnersNeedingHelp().includes(caseId)
            const out = path.join(outputsDir, 'turn-' + round)
            await fs.mkdir(out, { recursive: true })
            const current = await snapshotOfficeWorkspace(workspaceRoot)
            const errors: string[] = []
            if (awaitingReply) errors.push('等待用户澄清，未完成第 ' + round + ' 阶段')
            if (run?.status === 'failed' || run?.status === 'cancelled')
              errors.push('运行状态 ' + run.status)
            for (const [file, hash] of originals)
              if (current.get(file) !== hash) errors.push('改动原始材料 ' + file)
            for (const [file, hash] of frozen)
              if (current.get(file) !== hash) errors.push('改动已冻结文件 ' + file)
            const files = [ledger]
            if (round >= 17) files.push(report)
            if (round === lastRound) files.push(deck)
            for (const file of current.keys())
              if (!originals.has(file) && !files.includes(path.relative(workspaceRoot, file)))
                errors.push('额外文件 ' + path.relative(workspaceRoot, file))
            for (const name of files) {
              const src = path.join(workspaceRoot, name)
              const hash = current.get(src)
              if (!hash) {
                errors.push('缺少 ' + name)
                continue
              }
              if ((round === 16 && name === ledger) || (round === 17 && name === report))
                frozen.set(src, hash)
              const copy = path.join(out, name)
              await fs.copyFile(src, copy)
              try {
                if (name === ledger) errors.push(...(await checkLedger(copy, round)))
                if (name === report)
                  errors.push(...checkSummary(await fs.readFile(copy, 'utf8'), false))
                if (name === deck) {
                  const zip = await JSZip.loadAsync(await fs.readFile(copy))
                  const slides = await slideParts(zip)
                  const pages = await Promise.all(
                    slides.map((part) => slideTextOnCanvas(zip, part, undefined, '|'))
                  )
                  if (pages.length !== 4 || pages.some((s) => !s.trim()))
                    errors.push('需要四页含可编辑文字的幻灯片')
                  errors.push(...checkSummary(pages.join('\n'), true))
                  await fs.writeFile(path.join(out, 'slides.txt'), pages.join('\n\n'))
                }
              } catch (error) {
                errors.push(name + ' 无法核验 ' + String(error))
              }
            }
            checks.push(errors)
            // Background receipts can resume the main conversation with a new run ID.
            const mainCalls = runner.io.slice(ioStart).filter((x) => !x.agentId)
            const mainIds = new Set(mainCalls.map((x) => x.runId))
            const events = runner.events.slice(eventStart).filter((e) => mainIds.has(e.runId))
            const budgets = events.filter((e) => e.type === 'context_budget_evaluated')
            const cuts = events.filter((e) => e.type === 'context_compaction_completed')
            for (const cut of cuts) cutsById.set(cut.compactBlockId, round)
            const first = mainCalls.find((x) => x.caller === 'human.brain')
            const previous = runner.io
              .slice(0, ioStart)
              .findLast((x) => !x.agentId && x.caller === 'human.brain')
            const { prefixPreserved, reuseRatio } = collectBrainPrefixCacheReuse({
              previousLastBrain: previous,
              nextFirstBrain: first
            })
            const audit = {
              round,
              runId: submitted.runId,
              modelContextWindowTokens,
              threshold,
              peak: Math.max(0, ...budgets.map((e) => e.snapshot.budgetTokens)),
              cuts: cuts.length,
              continuation: previous && first ? { prefixPreserved, reuseRatio } : null,
              errors
            }
            await fs.writeFile(path.join(out, 'audit.json'), JSON.stringify(audit, null, 2))
            if (awaitingReply || run?.status === 'failed' || run?.status === 'cancelled') break
          }
          const log = await runtime.storageService.chatMessageLog.listForModel(caseId)
          const checkpoints = log.flatMap(({ entry }) =>
            entry.kind === 'annotation' && entry.eventType === 'compaction_checkpoint'
              ? [entry.payload]
              : []
          )
          return { checks, cutsById, checkpoints }
        } finally {
          runner.service.beginShutdown()
          await runner.service.flushInterruptedRuns()
          await runner.service.disposeBackgroundTasks()
        }
      },
      assert: async ({ checks, cutsById, checkpoints }, runtime) => {
        const errors = checks.flatMap((list, i) =>
          list.map((issue) => '第 ' + (i + 1) + ' 轮 ' + issue)
        )
        if (checks.length !== lastRound) errors.push('未完成全部轮次')
        const budget = resolveRetainedUserTokens(threshold)
        const coverage: string[] = []
        const cutRounds = checkpoints.map(({ compactBlockId }) => cutsById.get(compactBlockId) ?? 0)
        if (cutsById.size !== checkpoints.length || cutRounds.includes(0))
          coverage.push('主会话压缩事件与检查点不一致')
        if (cutRounds.length < 2 || cutRounds[1] >= checks.length)
          coverage.push('至少两次主会话压缩且第二次之后需有新任务')
        const retained = checkpoints.map(({ retainedUserMessages: messages, throughSeq }, i) => {
          const used = messages.reduce((sum, m) => sum + estimateTextTokens(m.content), 0)
          if (!messages.length || used > budget) coverage.push('用户快照预算异常')
          if (i > 0 && throughSeq <= checkpoints[i - 1].throughSeq) coverage.push('检查点未推进')
          const selection = messages.find((m) => m.content.includes('复核指引.md'))
          if (
            selection &&
            (!selection.content.includes('字符范围') || selection.content.includes('<选中内容>'))
          )
            coverage.push('指引选区未仅保留定位')
          return { throughSeq, used, count: messages.length, hasGuidance: !!selection }
        })
        await fs.writeFile(
          path.join(runtime.outputsDir, 'compaction.json'),
          JSON.stringify(
            { modelContextWindowTokens, threshold, budget, cutRounds, retained, coverage, errors },
            null,
            2
          )
        )
        runtime.assertThat(!errors.length, {
          name: 'verified-deliveries',
          message: errors.join('、') || '十八轮交付核验通过',
          data: { errors }
        })
        runtime.assertThat(!coverage.length, {
          name: 'continuous-compaction',
          message: coverage.join('、') || '二次压缩后继续处理新任务',
          data: { cutRounds }
        })
      }
    })
  },
  5_400_000
)
