import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { checkRetail } from '../../../harness/backend/officeRetail'
import { checkOrders } from '../../../harness/backend/officeOrders'
import { officeShell } from '../../../harness/backend/officeTerminal'
import { slideTextOnCanvas } from '../../../harness/backend/officeCharts'
import type { AiRunEvent } from '../../../../src/shared/types'
import {
  archiveBackendFileArtifact,
  collectBackendRunArtifacts
} from '../../../harness/backend/artifactCollector'
import { resolveRunArtifactsDir, resolveRunLogDir } from '../../../harness/core/write-run-log'
import {
  checkOfficeWorkspace,
  officeEditIssue,
  officeReviewStatus,
  officeSdkErrors,
  snapshotOfficeWorkspace
} from '../../../harness/backend/officeEvidence'

const createdDirs: string[] = []

describe('backend artifact collector', () => {
  afterEach(async () => {
    await Promise.all(
      createdDirs.map(async (dirPath) => {
        await fs.rm(dirPath, { recursive: true, force: true })
      })
    )
    createdDirs.length = 0
  })

  it.runIf(process.platform === 'darwin')(
    'isolates parallel office shells even with absolute temp paths',
    async () => {
      const makeRoot = async (parent: string) => {
        const root = await fs.realpath(await fs.mkdtemp(path.join(parent, 'ncurator-ai-')))
        createdDirs.push(root)
        return root
      }
      const roots = await Promise.all([makeRoot(os.tmpdir()), makeRoot(os.tmpdir())])
      const shared = await makeRoot('/tmp')
      await fs.writeFile(path.join(shared, 'guard'), 'unchanged')
      await Promise.all(
        roots.map(async (root, i) => {
          await fs.writeFile(path.join(root, 'guard'), String(i))
          const shell = await officeShell(root)
          const run = (command: string) =>
            promisify(execFile)(shell, ['-f', '-c', command], {
              cwd: root,
              env: { ...process.env, TMPDIR: root, OTHER: roots[1 - i], SHARED: shared }
            })
          await run(
            'cat > "$TMPDIR/report" <<EOF\nok\nEOF\nnode -e "require(\'fs\').readFileSync(\'report\')"'
          )
          expect(await fs.readFile(path.join(root, 'report'), 'utf8')).toBe('ok\n')
          for (const target of ['OTHER', 'SHARED']) {
            await expect(run('cat "$' + target + '/guard"')).rejects.toThrow()
            await expect(run('echo bad > "$' + target + '/guard"')).rejects.toThrow()
          }
        })
      )
      expect(await fs.readFile(path.join(shared, 'guard'), 'utf8')).toBe('unchanged')
    }
  )

  it.each(['separate', 'below', 'right'])(
    'checks orders, totals and frozen headers with summary %s',
    async (layout) => {
      const name = '出库.xlsx'
      const input = await fs.readFile(path.join('tests/fixtures/workspace/出库管理', name))
      const original = new Map([[name, input]])
      const book = new ExcelJS.Workbook()
      await book.xlsx.load(input as never)
      const records = book.getWorksheet('出库记录')!
      const summary = layout === 'separate' ? book.addWorksheet('交付汇总') : records
      const startRow = layout === 'below' ? records.rowCount + 2 : 1
      const startColumn = layout === 'right' ? records.columnCount + 2 : 1
      const rows = [
        ['交付汇总'],
        ['站点', '订单数', '设备台数', '应收款'],
        ['东北', 20, 200, 14634],
        ['华南', 17, 239, 16024],
        ['华东', 27, 272, 17792],
        ['西北', 20, 235, 17818],
        ['合计', 84, 946, 66268]
      ]
      rows.forEach((values, r) =>
        values.forEach((value, c) => {
          summary.getCell(startRow + r, startColumn + c).value = value
        })
      )
      const check = async () =>
        checkOrders(new Map([[name, Buffer.from(await book.xlsx.writeBuffer())]]), 1, original)
      await check()
      const total = summary.getCell(startRow + rows.length - 1, startColumn + 3)
      total.value = 0
      await expect(check()).rejects.toThrow()
      total.value = 66268
      const station = summary.getCell(startRow + 2, startColumn)
      station.value = '华南'
      await expect(check()).rejects.toThrow()
      station.value = '东北'
      records.views = []
      await expect(check()).rejects.toThrow('冻结首行')
      records.getCell('E2').value = '改动'
      await expect(check()).rejects.toThrow('原始明细')
    }
  )

  it('rejects duplicate countries even when a later row contains the right total', async () => {
    const book = new ExcelJS.Workbook()
    const tab = book.addWorksheet('销量')
    tab.addRows([
      ['国家', '销量'],
      ['法国', 112104],
      ['葡萄牙', 16258],
      ['德国', 119263]
    ])
    const check = async () =>
      checkRetail(new Map([['销量.xlsx', Buffer.from(await book.xlsx.writeBuffer())]]), 1)
    await check()
    tab.addRow(['法国', 112104])
    await expect(check()).rejects.toThrow()
  })
  it('counts editable text only inside the displayed slide, including translated groups', async () => {
    const zip = new JSZip()
    const page = 'ppt/slides/slide1.xml'
    zip.file('ppt/presentation.xml', '<presentation><sldSz cx="100" cy="100"/></presentation>')
    const shape = (x: number, value: string, hidden = 0) =>
      `<sp><cNvPr hidden="${hidden}"/><xfrm><off x="${x}" y="1"/><ext cx="10" cy="10"/></xfrm><t>${value}</t></sp>`
    zip.file(
      page,
      `<sld>${shape(0, 'visible')}${shape(105, 'off')}${shape(-20, 'left')}${shape(12, 'hidden', 1)}<grpSp><xfrm><off x="100" y="0"/><ext cx="10" cy="10"/><chOff x="0" y="0"/><chExt cx="10" cy="10"/></xfrm>${shape(2, 'group')}</grpSp></sld>`
    )
    expect(await slideTextOnCanvas(zip, page)).toBe('visible')
  })
  it('checks all sources and finds unique deliveries in nested workspace folders', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-evidence-'))
    createdDirs.push(root)
    const original = path.join(root, '合同.docx')
    const untouched = path.join(root, '记录.txt')
    const missing = path.join(root, '参考.pdf')
    const nested = path.join(root, '交付')
    await fs.mkdir(nested)
    for (const file of [original, untouched, missing]) await fs.writeFile(file, 'before')
    const before = await snapshotOfficeWorkspace(root)
    const inputs = new Map([['合同.docx', original]])
    const outputs = ['合同.docx', '分析.xlsx']
    const report = path.join(nested, '分析.xlsx')
    await fs.writeFile(original, 'edited')
    await fs.writeFile(report, 'result')
    const expected = checkOfficeWorkspace(
      before,
      await snapshotOfficeWorkspace(root),
      inputs,
      outputs
    )
    expect(expected.damaged).toEqual([])
    expect(expected.created).toEqual([report])
    expect(expected.targets.map((target) => target.file)).toEqual([original, report])
    const backup = path.join(nested, '合同.docx')
    const extra = path.join(root, '分析.xlsx')
    await fs.writeFile(backup, 'before')
    await fs.copyFile(report, extra)
    const locations = new Map(inputs).set('分析.xlsx', report)
    const copies = await snapshotOfficeWorkspace(root)
    const checked = checkOfficeWorkspace(before, copies, locations, outputs)
    expect(checked.targets.map((t) => t.file)).toEqual([original, report])
    expect(checked.created).toContain(backup)
    copies.delete(report)
    expect(checkOfficeWorkspace(before, copies, locations, outputs).targets[1].issue).toBe(
      'missing 分析.xlsx'
    )
    await fs.rm(original)
    await fs.writeFile(untouched, 'wrong edit')
    await fs.rm(missing)
    const damaged = checkOfficeWorkspace(
      before,
      await snapshotOfficeWorkspace(root),
      inputs,
      outputs
    )
    expect(damaged.damaged.sort()).toEqual([untouched, missing].sort())
    expect(damaged.targets.map((target) => target.issue)).toEqual([
      'missing 合同.docx',
      'ambiguous 分析.xlsx'
    ])
  })

  it('keeps naming violations while tracking only unambiguous new file deliveries', () => {
    const deck = path.resolve('交付', '季度分析.pptx')
    const spare = path.resolve('副本.pptx')
    const original = path.resolve('原稿.pptx')
    const baseline = new Map([[original, 'old']])
    const current = new Map([
      [deck, 'new'],
      [spare, 'other']
    ])
    const known = new Map([['原稿.pptx', original]])
    const expected = ['原稿.pptx', '分析.pptx']
    const check = (paths: string[]) =>
      checkOfficeWorkspace(baseline, current, known, expected, new Set(paths)).targets
    expect(check([deck])).toEqual([
      { name: '原稿.pptx', issue: 'missing 原稿.pptx' },
      { name: '分析.pptx', file: deck, issue: 'filename 季度分析.pptx expected 分析.pptx' }
    ])
    expect(check([])[1].file).toBeUndefined()
    expect(check([deck, spare])[1].file).toBeUndefined()
    expect(
      checkOfficeWorkspace(baseline, current, known, [...expected, '另一个.pptx'], new Set([deck]))
        .targets[1].file
    ).toBeUndefined()
    known.set('分析.pptx', deck)
    expect(check([spare])[1].file).toBe(deck)
    current.delete(deck)
    expect(check([spare])[1].issue).toBe('missing 分析.pptx')
  })

  it('distinguishes backing up the original from editing only a copy', () => {
    const original = path.resolve('采购', 'quote.xlsx')
    const copy = path.resolve('备份', 'quote.xlsx')
    const inputs = new Map([['quote.xlsx', original]])
    const before = new Map([[original, 'first']])
    for (const [oldHash, copyHash, issue] of [
      ['first', 'second', 'unchanged'],
      ['second', 'first', null]
    ] as const) {
      const current = new Map([
        [original, oldHash],
        [copy, copyHash]
      ])
      const { targets } = checkOfficeWorkspace(before, current, inputs, ['quote.xlsx'])
      const target = targets[0].file!
      expect(target).toBe(original)
      expect(officeEditIssue(true, before.get(target)!, current.get(target)!)).toBe(issue)
      expect(officeEditIssue(false, before.get(target)!, current.get(target)!)).toBe(
        issue ? null : 'unexpected edit'
      )
    }
  })

  it('requires the review to start and end at the actual versions of the turn', () => {
    const record = {
      operation: 'updated',
      status: 'applied',
      previewPath: 'review.xlsx',
      beforeChecksum: 'original',
      afterChecksum: 'delivered'
    } as const
    expect(officeReviewStatus('original', 'delivered', record)).toBe('matched')
    expect(
      officeReviewStatus('original', 'delivered', { ...record, beforeChecksum: 'partial' })
    ).toBe('baseline-mismatch')
    expect(officeReviewStatus('original', 'external', record)).toBe('changed')
    expect(officeReviewStatus('original', 'original')).toBe('unchanged')
    expect(officeReviewStatus(null, 'delivered')).toBe('untracked')
    expect(officeReviewStatus(null, 'delivered', record)).toBe('baseline-mismatch')
    expect(
      officeReviewStatus(null, 'delivered', {
        ...record,
        operation: 'created',
        beforeChecksum: undefined
      })
    ).toBe('matched')
  })

  it('records structured SDK failures even when a pipeline exits successfully', () => {
    const call = { runId: 'turn', toolCallId: 'call', toolName: 'terminal_run' }
    const data = {
      output: 'other text\n{"code":"SCRIPT_ERROR","message":"get failed"}\n',
      exitCode: 0
    }
    const events: AiRunEvent[] = [
      {
        ...call,
        type: 'tool_call_started',
        input: { command: 'ncurator-excel run a.js | head' },
        createdAt: 1
      },
      {
        ...call,
        type: 'tool_call_result',
        result: { toolName: call.toolName, ok: true, data },
        completedAt: 2
      }
    ]
    expect(officeSdkErrors(events)).toEqual([
      { toolCallId: 'call', code: 'SCRIPT_ERROR', message: 'get failed', exitCode: 0, masked: true }
    ])
    expect(officeSdkErrors(events.slice(1))).toEqual([])
  })

  it('keeps each version and display metadata after editing and reverting the same path', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-backend-artifacts-'))
    createdDirs.push(tempRoot)
    const previousCwd = process.cwd()
    process.chdir(tempRoot)

    try {
      const workspaceRoot = path.join(tempRoot, 'workspace')
      const runtimeEventsPath = path.join(tempRoot, 'runtime-events.jsonl')
      const artifactSourcePath = path.join(
        workspaceRoot,
        '输出',
        'draft-深度学习与图形学复习总结.docx'
      )
      await fs.mkdir(path.dirname(artifactSourcePath), { recursive: true })
      await fs.writeFile(artifactSourcePath, 'draft-bytes', 'utf8')

      const event = {
        type: 'file_artifact',
        runId: 'run-1',
        taskId: 'task-1',
        artifactId: 'artifact-123',
        capability: 'docx',
        path: artifactSourcePath,
        fileName: 'draft-深度学习与图形学复习总结.docx',
        operation: 'created',
        applyId: 'apply-123',
        createdAt: Date.now()
      } satisfies Extract<AiRunEvent, { type: 'file_artifact' }>
      const logTarget = {
        scope: 'temp/unit',
        caseId: 'backend-artifact-collector',
        runId: '20260428-120000-000'
      }
      const artifactsDir = resolveRunArtifactsDir(logTarget)
      const edited = { ...event, runId: 'run-2', artifactId: 'artifact-456', applyId: 'apply-456' }
      archiveBackendFileArtifact(event, workspaceRoot, artifactsDir)
      await fs.writeFile(artifactSourcePath, 'edited-bytes')
      archiveBackendFileArtifact(edited, workspaceRoot, artifactsDir)
      await fs.rm(artifactSourcePath)
      await fs.writeFile(
        runtimeEventsPath,
        [event, edited].map((item) => JSON.stringify(item)).join('\n')
      )

      const artifacts = await collectBackendRunArtifacts({
        ...logTarget,
        workspaceRoot,
        runtimeEventsPath
      })

      expect(artifacts).toHaveLength(2)
      expect(artifacts[0]).toMatchObject({
        id: 'artifact-123',
        kind: 'other',
        path: 'artifacts/file-artifacts/artifact-123.docx',
        fileName: 'draft-深度学习与图形学复习总结.docx',
        capability: 'docx'
      })
      expect(artifacts[0]?.path).not.toContain('深度学习')

      const logDir = resolveRunLogDir(logTarget)
      const copied = await fs.readFile(path.join(logDir, artifacts[0]!.path), 'utf8')
      expect(copied).toBe('draft-bytes')
      expect(await fs.readFile(path.join(logDir, artifacts[1]!.path), 'utf8')).toBe('edited-bytes')
    } finally {
      process.chdir(previousCwd)
    }
  })
})
