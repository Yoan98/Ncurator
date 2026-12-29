import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { createChatServiceTestRunner } from '../../../../../harness/backend/aiServiceHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { buildCompleteTaskDecision, buildToolDecision } from '../testUtils'

describe('background document scripts', () => {
  it('human-document-background-finalization', async () => {
    await runBackendCase({
      caseId: 'human-document-background-finalization',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: [],
      runMode: 'single',
      description: '等真实文档脚本完成最后一次保存后，由已回复的主任务收尾。',
      execute: async (runtime) => {
        const file = (name: string) => path.join(runtime.workspaceRoot, name)
        await fs.writeFile(
          file('write.mjs'),
          `
          import {Document} from '@ncurator/word'
          import {existsSync,writeFileSync} from 'node:fs'
          import {setTimeout} from 'node:timers/promises'
          const doc=Document.create()
          doc.addParagraph('first version')
          await doc.saveAs('background.docx')
          writeFileSync('ready','1')
          const deadline=Date.now()+20000
          while(!existsSync('resume')) {
            if(Date.now()>deadline) throw Error('timeout')
            await setTimeout(30)
          }
          doc.addParagraph('second version')
          await doc.save()
        `
        )
        const runner = await createChatServiceTestRunner(runtime, {
          executionPermission: 'full_access',
          llmScript: {
            'human.brain': [
              {
                output: buildToolDecision({
                  toolName: 'terminal_run',
                  args: {
                    command: 'ncurator-word run write.mjs',
                    workdir: runtime.workspaceRoot,
                    maxWaitSeconds: 0
                  },
                  summary: '开始写入文件'
                })
              },
              async () => {
                await expect
                  .poll(() => fs.readFile(file('ready'), 'utf8').catch(() => ''), {
                    timeout: 12000
                  })
                  .toBe('1')
                return buildCompleteTaskDecision({ summary: '正在后台保存文件' })
              }
            ]
          }
        })
        try {
          const task = await runner.submit()
          const owner = await task.wait()
          expect(owner?.status).toBe('completed')
          expect(runner.events.some((e) => e.type === 'file_artifact')).toBe(false)
          expect(
            (
              await runner.files.sessions.read(
                runner.partnerId,
                task.runId,
                file('background.docx')
              )
            )?.workingPath
          ).toBeTruthy()
          await fs.writeFile(file('resume'), '1')
          await expect
            .poll(
              () =>
                runner.events.filter(
                  (e) => e.type === 'file_changes_finalized' && e.runId === task.runId
                ).length,
              { timeout: 15000 }
            )
            .toBe(1)
          const records = (await runner.files.listRecords({ runId: task.runId })).items
          expect(records).toHaveLength(1)
          expect(records[0].source).toBe('document_engine')
          expect(records[0].status).toBe('applied')
          const updated = await runtime.storageService.aiRun.getRun(task.runId)
          expect(updated?.artifacts?.filter((a) => a.kind === 'file')).toHaveLength(1)
          expect(
            await runner.files.sessions.read(runner.partnerId, task.runId, file('background.docx'))
          ).toBeUndefined()
          const zip = await JSZip.loadAsync(await fs.readFile(file('background.docx')))
          expect(await zip.file('word/document.xml')!.async('text')).toContain('second version')
        } finally {
          await fs.writeFile(file('resume'), '1')
          await runner.service.disposeBackgroundTasks()
        }
      },
      assert: async () => {}
    })
  }, 60000)
})
