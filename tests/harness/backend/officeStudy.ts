import fs from 'node:fs/promises'
import path from 'node:path'
import type { JsonObject } from '../../../src/shared/types'
import { createAiServiceTestRunner } from './aiServiceHarness'
import { assertRunFileReviews } from './fileReviewAssertions'
import {
  checkOfficeWorkspace,
  officeEditIssue,
  digest,
  officeReviewStatus,
  officeSdkErrors,
  snapshotOfficeWorkspace,
  verifyOfficeReverts,
  type OfficeRevert
} from './officeEvidence'
import { WORKSPACE_FIXTURE } from '../core/workspace'
import type { OfficeFiles } from './officeFiles'
import type { TestCaseDefinition } from './test-types'

export type OfficeTask = {
  caseId: string
  evaluation: string
  inputs: string[]
  holdout?: boolean
  turns: { request: string; writes: string[] }[]
  checkAnswer?: (turn: number, answer: string) => void
  check: (
    files: OfficeFiles,
    turn: number,
    original: OfficeFiles,
    answer: string,
    previous: OfficeFiles
  ) => Promise<void>
}

type StudyResult = { rounds: string[][]; revertFailures: string[] }
export const study = (task: OfficeTask): TestCaseDefinition<StudyResult> => {
  return {
    caseId: task.caseId,
    evaluation: task.evaluation,
    domain: 'ai',
    suite: 'harness',
    groups: task.holdout ? ['office', 'holdout'] : ['office'],
    harnessMode: 'live',
    runMode: 'single',
    description: task.turns[0].request,
    fixtures: [WORKSPACE_FIXTURE],
    execute: async (runtime) => {
      const original: OfficeFiles = new Map()
      const sources = new Map<string, string>()
      for (const input of task.inputs) {
        const file = runtime.getFixtureWorkspacePath(path.join(WORKSPACE_FIXTURE, input))
        sources.set(path.basename(file), file)
        original.set(path.basename(file), await fs.readFile(file))
      }
      const inputs = Array.from(sources, ([name, file]) => ({
        name: path.relative(runtime.workspaceRoot, file),
        sha256: digest(original.get(name)!)
      }))
      const planned = new Set(task.turns.flatMap((turn) => turn.writes))
      const expected = new Set<string>()
      const locations = new Map(sources)
      let previous: OfficeFiles = new Map()
      const originals = new Map(runtime.fixtureBindings.map((f) => [f.workspacePath, f.sha256]))
      let before = originals
      const rounds: string[][] = []
      const reverts: OfficeRevert[] = []
      let revertFailures: string[]
      try {
        for (const [i, { request: userInput, writes }] of task.turns.entries()) {
          for (const name of writes) expected.add(name)
          const runId = runtime.runId + '-part-' + (i + 1)
          const runner = await createAiServiceTestRunner(runtime, {
            partnerId: task.caseId,
            runId,
            userInput
          })
          const started = Date.now()
          const result = await runner.run()
          const elapsed = Date.now() - started
          const dir = path.join(runtime.outputsDir, 'turn-' + (i + 1))
          await fs.mkdir(dir, { recursive: true })
          const files: OfficeFiles = new Map()
          const fileIssues: string[] = []
          const reviewIssues: string[] = []
          const answerIssues: string[] = []
          const records = (await runtime.storageService.aiFileChange.listRecords({ runId })).items
          const attachments = runner.events.filter((event) => event.type === 'file_artifact')
          const outputs: JsonObject[] = []
          const current = await snapshotOfficeWorkspace(runtime.workspaceRoot)
          const { created, targets, damaged } = checkOfficeWorkspace(
            originals,
            current,
            locations,
            [...expected],
            new Set(
              attachments
                .filter(
                  (item) =>
                    item.operation === 'created' &&
                    !before.has(item.path) &&
                    !planned.has(path.basename(item.path))
                )
                .map((item) => item.path)
            )
          )
          for (const file of damaged)
            fileIssues.push('source ' + path.relative(runtime.workspaceRoot, file))
          const delivered = new Set<string>()
          for (const target of targets) {
            const { name } = target
            if (target.issue !== undefined) fileIssues.push(target.issue)
            if (target.file === undefined) {
              if (!name.endsWith('.mjs')) reviewIssues.push(target.issue)
              continue
            }
            const f = target.file
            locations.set(name, f)
            delivered.add(f)
            const data = await fs.readFile(f)
            files.set(name, data)
            await fs.writeFile(path.join(dir, path.basename(f)), data)
            const real = await fs.realpath(f)
            const record = records.find((item) => item.path === f || item.path === real)
            const sha256 = digest(data)
            const baseline = before.get(f) ?? null
            const review = name.endsWith('.mjs')
              ? 'not-applicable'
              : officeReviewStatus(baseline, sha256, record)
            outputs.push({
              name,
              path: path.relative(runtime.workspaceRoot, f),
              sha256,
              bytes: data.length,
              review,
              beforeSha256: baseline,
              reviewBeforeSha256: record?.beforeChecksum ?? null,
              reviewSha256: record?.afterChecksum ?? null
            })
            const issue = officeEditIssue(writes.includes(name), baseline, sha256)
            if (issue) fileIssues.push(issue + ' ' + path.relative(runtime.workspaceRoot, f))
            if (review === 'unchanged' || review === 'not-applicable') continue
            const changeId = review === 'matched' && record ? record.id : null
            reverts.push({ turn: i + 1, name, file: f, changeId, before: baseline })
            if (!changeId) {
              reviewIssues.push(review + ' ' + name)
              continue
            }
            const artifact = attachments.find((item) => item.applyId === changeId)
            if (!artifact) {
              reviewIssues.push('missing attachment ' + name)
              continue
            }
            try {
              await assertRunFileReviews(runtime, {
                finalArtifacts: [{ ...artifact, kind: 'file' }]
              })
            } catch (error) {
              reviewIssues.push(name + ' ' + String(error).slice(0, 300))
            }
          }
          const versions: JsonObject[] = []
          for (const source of created) {
            const name = path.basename(source)
            if (planned.has(name) && !expected.has(name))
              fileIssues.push('premature delivery ' + name)
            const ext = path.extname(source).toLowerCase()
            if (delivered.has(source) || !['.docx', '.xlsx', '.pptx', '.pdf'].includes(ext))
              continue
            const relative = path.relative(runtime.workspaceRoot, source)
            if (!writes.length && before.get(source) !== current.get(source))
              fileIssues.push('read-only turn wrote ' + relative)
            const target = path.join(dir, 'versions', relative)
            await fs.mkdir(path.dirname(target), { recursive: true })
            await fs.copyFile(source, target)
            const record = records.find((item) => item.path === source)
            const sha256 = current.get(source)!
            const copyOf = Array.from(locations).find(([, file]) => before.get(file) === sha256)
            versions.push({
              name: relative,
              copyOf: copyOf?.[0] ?? null,
              bytes: (await fs.stat(source)).size,
              sha256,
              review: officeReviewStatus(before.get(source) ?? null, sha256, record),
              reviewSha256: record?.afterChecksum ?? null
            })
          }
          before = current
          // A valid file may already exist when a run ends without a final reply.
          if (files.size === expected.size) {
            try {
              await task.check(files, i + 1, original, result.finalDeliveryMarkdown ?? '', previous)
            } catch (error) {
              const issues = writes.length ? fileIssues : answerIssues
              issues.push(String(error).slice(0, 600))
            }
          }
          try {
            task.checkAnswer?.(i + 1, result.finalDeliveryMarkdown ?? '')
          } catch (error) {
            answerIssues.push(String(error).slice(0, 600))
          }
          previous = files
          const taskPass = result.status === 'completed'
          const deliveredAnswer =
            Boolean(result.finalDeliveryMarkdown?.trim()) &&
            runner.events.some(
              (event) =>
                event.runId === runId && event.type === 'answer_completed' && event.text.trim()
            )
          const violations = [
            ...(!taskPass ? [result.status] : []),
            ...fileIssues,
            ...reviewIssues.map((issue) => 'review ' + issue),
            ...answerIssues.map((issue) => 'answer ' + issue),
            ...(!deliveredAnswer ? ['empty answer'] : [])
          ]
          runtime.recordEvent({
            type: 'step',
            name: 'office-turn',
            id: runId,
            status: violations.length ? 'failed' : 'ok',
            message: `第 ${i + 1} 轮交付核验`,
            data: {
              turn: i + 1,
              runId,
              elapsedMs: elapsed,
              toolCalls: runner.events.filter((event) => event.type === 'tool_call_started').length,
              llmCalls: runner.io.length,
              taskPass,
              filePass: !fileIssues.length,
              reviewPass: !reviewIssues.length,
              answerPass: deliveredAnswer && !answerIssues.length,
              sdkErrors: officeSdkErrors(runner.events),
              status: result.status,
              violations,
              inputs,
              outputs,
              reviews: records.map((record) => record.fileName),
              versions
            }
          })
          rounds.push(violations)
          if (!taskPass) break
        }
      } finally {
        revertFailures = await verifyOfficeReverts(runtime, reverts)
      }
      return { rounds, revertFailures }
    },
    assert: async ({ rounds, revertFailures }, runtime) => {
      const missing = rounds.flatMap((issues, i) =>
        issues.map((issue) => 'turn ' + (i + 1) + ': ' + issue)
      )
      runtime.assertThat(
        rounds.length === task.turns.length && !missing.length && !revertFailures.length,
        {
          name: 'office-deliveries',
          message: '所有轮次均应完成，文件、审核、最终回复和回退均应通过核验。',
          data: { missing, revertFailures, turns: rounds.length, planned: task.turns.length }
        }
      )
    }
  }
}
