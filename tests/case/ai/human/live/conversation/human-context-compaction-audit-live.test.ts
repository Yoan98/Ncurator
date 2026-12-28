import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import {
  resolveEffectiveContextWindowTokens,
  resolveRetainedUserTokens
} from '../../../../../../src/main/services/ai/human/constants'
import { estimateTextTokens } from '../../../../../../src/main/services/ai/human/utils/tokenEstimate'
import { lookupCatalogModelContextTokens } from '../../../../../../src/main/services/ai/modelContextWindow'
import { createChatServiceTestRunner } from '../../../../../harness/backend/aiServiceHarness'
import { loadLiveLlmConfigFromEnv } from '../../../../../harness/backend/llmConfig'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { snapshotOfficeWorkspace } from '../../../../../harness/backend/officeEvidence'
import {
  addAuditFiles,
  approvedOwner,
  balance,
  cleared,
  exception,
  checkManagementReport,
  checkRiskAssignments,
  requests,
  sites
} from '../../../../../harness/backend/liveScenarios/deliveryAudit'

const caseId = 'human-context-compaction-audit-live'
const ledger = '交付台账.xlsx'
const report = '管理层报告.md'
const risks = '风险清单.md'
const lastRound = requests.length

async function checkLedger(file: string, round: number) {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  const table = book.worksheets[0]
  const errors: string[] = []
  let index = 0
  table.eachRow((row) => {
    const id = row.getCell(1).text.trim()
    if (!sites.some((site) => site.id === id)) return
    const i = index++
    const site = sites[i]
    const check = (col: number, expected: string | number) => {
      const cell = row.getCell(col)
      const value = cell.formula ? cell.result : cell.value
      const text = value instanceof Date ? value.toISOString().slice(0, 10) : cell.text.trim()
      const ok =
        typeof expected === 'number'
          ? Number(String(value).replaceAll(',', '')) === expected
          : text === expected || (col === 2 && text === expected + '仓')
      if (!ok) errors.push(cell.address + ' expected ' + expected + ' found ' + text)
    }
    if (!site) return
    check(1, site.id)
    check(2, site.name)
    check(3, approvedOwner(i, round))
    check(4, site.price)
    check(5, site.date)
    check(6, exception(i, 0))
    check(7, exception(i, 1))
    if (round >= 2) {
      check(8, site.price - balance(i, round))
      check(9, balance(i, round))
    }
    for (let phase = 3; phase <= Math.min(round, 7); phase++) {
      check(phase + 7, exception(i, phase - 1))
    }
    if (round >= 8) check(15, cleared(i))
  })
  if (index !== sites.length) errors.push('site rows: ' + index)
  return errors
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
      description: '在目录模型窗口完成九轮仓储交付审计，逐轮核验台账与连续压缩后续接。',
      fixtures: [],
      knowledge: 'none',
      runMode: 'single',
      messageLogAnnotationPartnerIds: () => [caseId],
      execute: async (runtime) => {
        const config = loadLiveLlmConfigFromEnv()
        const modelContextWindowTokens = await lookupCatalogModelContextTokens({
          configId: config.id,
          modelName: config.model_name
        })
        const runner = await createChatServiceTestRunner(runtime, {
          partnerId: caseId,
          executionPermission: 'full_access',
          humanRuntimeOverrides: { modelContextWindowTokens }
        })
        const { workspaceRoot, outputsDir } = runtime
        const originals = new Map<string, string>()
        const checks: string[][] = []
        try {
          let ledgerBeforeClose: string | undefined
          for (const [i, request] of requests.entries()) {
            const round = i + 1
            const selections = await addAuditFiles(runtime, round, originals)
            const submitted = await runner.submit(request, selections)
            await submitted.wait()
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
            const ledgerHash = current.get(path.join(workspaceRoot, ledger))
            if (round === lastRound - 1) ledgerBeforeClose = ledgerHash
            if (round === lastRound && ledgerHash !== ledgerBeforeClose)
              errors.push('结案时改写了交付台账')
            for (const [file, hash] of originals)
              if (current.get(file) !== hash) errors.push('source changed: ' + file)
            const files = [ledger, ...(round === lastRound ? [report, risks] : [])]
            for (const name of files) {
              const file = path.join(workspaceRoot, name)
              if (current.has(file)) await fs.copyFile(file, path.join(out, name))
              else errors.push('missing ' + name)
            }
            for (const file of current.keys())
              if (!originals.has(file) && !files.includes(path.relative(workspaceRoot, file)))
                errors.push('unexpected ' + path.relative(workspaceRoot, file))
            if (current.has(path.join(workspaceRoot, ledger))) {
              errors.push(...(await checkLedger(path.join(out, ledger), round)))
            }
            checks.push(errors)
            const budgets = runner.events.filter((e) => e.type === 'context_budget_evaluated')
            await fs.writeFile(
              path.join(out, 'audit.json'),
              JSON.stringify(
                {
                  round,
                  modelContextWindowTokens,
                  peak: Math.max(...budgets.map((e) => e.snapshot.budgetTokens)),
                  cuts: runner.events.filter((e) => e.type === 'context_compaction_completed')
                    .length,
                  errors
                },
                null,
                2
              )
            )
            if (awaitingReply) throw new Error(errors.join('、'))
          }
          const log = await runtime.storageService.chatMessageLog.listForModel(caseId)
          const checkpoints = log.flatMap(({ entry }) =>
            entry.kind === 'annotation' && entry.eventType === 'compaction_checkpoint'
              ? [entry.payload]
              : []
          )
          return { checks, checkpoints, modelContextWindowTokens }
        } finally {
          runner.service.beginShutdown()
          await runner.service.flushInterruptedRuns()
          await runner.service.disposeBackgroundTasks()
        }
      },
      assert: async ({ checks, checkpoints, modelContextWindowTokens }, runtime) => {
        const last = path.join(runtime.outputsDir, 'turn-' + lastRound)
        const management = await fs.readFile(path.join(last, report), 'utf8')
        const risk = await fs.readFile(path.join(last, risks), 'utf8')
        const errors = [
          ...checks.flatMap((list, i) => list.map((issue) => '第 ' + (i + 1) + ' 轮 ' + issue)),
          ...checkManagementReport(management),
          ...checkRiskAssignments(risk)
        ]
        const budget = resolveRetainedUserTokens(
          resolveEffectiveContextWindowTokens(modelContextWindowTokens)
        )
        for (const checkpoint of checkpoints) {
          const retained = checkpoint.retainedUserMessages
          const used = retained.reduce((sum, m) => sum + estimateTextTokens(m.content), 0)
          if (!retained.length || used > budget)
            errors.push('检查点 ' + checkpoint.compactBlockId + ' 用户原文预算异常')
        }
        runtime.assertThat(checkpoints.length >= 2, {
          name: 'production-compaction-exercised',
          message: '主会话须在生产阈值完成至少两次压缩，单次触发不能证明连续续接。',
          data: { compactions: checkpoints.length, errors }
        })
        runtime.assertThat(!errors.length, {
          name: 'verified-deliveries',
          message: errors.length ? errors.join('、') : '九轮台账、管理层报告及风险清单通过核验。',
          data: { errors }
        })
      }
    })
  },
  3_600_000
)
