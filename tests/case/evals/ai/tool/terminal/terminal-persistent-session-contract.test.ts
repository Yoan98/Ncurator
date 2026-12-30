import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { terminalToolFamily } from '../../../../../../src/main/services/ai/human/tools/terminal'
import { createHumanRuntimeCache } from '../../../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { describe, it } from 'vitest'
import { createTerminalToolHarness } from '../../../../../harness/backend/aiToolHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

type TerminalRunResult = {
  terminalId: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  output: string
  exitCode: number | null
  readEndPosition: number
  hasMoreOutput: boolean
}

type TerminalReadResult = {
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  output: string
  exitCode: number | null
  readEndPosition: number
  hasMoreOutput: boolean
}

const isWindows = process.platform === 'win32'

describe('ai tool terminal backend', () => {
  it('terminal-execution-contract', async () => {
    await runBackendCase({
      caseId: 'terminal-execution-contract',
      evaluation: 'EV-AI-TOOL-001',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['terminal'],
      description:
        '验证真实终端在隔离工作目录执行命令、长命令让出控制权并可增量读取、退出码与分离执行。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        await fs.mkdir(path.join(runtime.workspaceRoot, 'nested'))
        const harness = createTerminalToolHarness(runtime, {}, { yieldMs: 2000 })

        const { ctx } = harness
        const productionRun = terminalToolFamily
          .buildTools({
            ctx,
            cache: createHumanRuntimeCache(),
            runId: ctx.runId,
            partnerId: ctx.partnerId,
            taskId: runtime.taskId
          })
          .find((item) => item.name === 'terminal_run')
        if (!productionRun) throw new Error('Missing terminal_run')
        const home = (await productionRun.invoke({
          command: isWindows ? '(Get-Location).Path' : 'pwd'
        })) as TerminalRunResult

        const relativeRejected = await harness
          .invoke('terminal_run', {
            command: 'echo invalid',
            workdir: 'nested'
          })
          .then(
            () => false,
            () => true
          )
        const inDirectory = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows ? 'Get-Location' : 'pwd',
          workdir: path.join(runtime.workspaceRoot, 'nested')
        })
        const detectTty = isWindows
          ? "if ([Console]::IsOutputRedirected) { 'plain-pipe' } else { 'real-tty' }"
          : 'if [ -t 1 ]; then echo real-tty; else echo plain-pipe; fi'
        const pipe = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: detectTty,
          maxWaitSeconds: 8
        })
        const pty = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: detectTty,
          tty: true,
          maxWaitSeconds: 8
        })
        const missing = await harness.invoke<{ error: string }>('terminal_run', {
          command: 'echo should-not-run',
          workdir: path.join(runtime.workspaceRoot, 'missing')
        })
        const pwdAtRoot = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows ? 'Get-Location' : 'pwd'
        })
        const cdNested = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows ? 'Set-Location nested; Get-Location' : 'cd nested; pwd'
        })
        const completedFile = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows
            ? 'Set-Content -LiteralPath terminal-completed.txt -Value completed; Start-Sleep -Milliseconds 400'
            : 'printf "completed\\n" > terminal-completed.txt; sleep 0.4'
        })
        const running = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows
            ? 'Set-Content -LiteralPath terminal-running.txt -Value running; for ($i=0; $i -lt 5; $i++) { Write-Output "terminal-tick"; Start-Sleep -Milliseconds 500 }'
            : 'printf "running\\n" > terminal-running.txt; for i in 1 2 3 4 5; do echo terminal-tick; sleep 0.5; done'
        })
        const read = await harness.invoke<TerminalReadResult>('terminal_write_stdin', {
          terminalId: running.terminalId,
          readEndPosition: running.readEndPosition
        })
        const completedRead =
          read.status === 'running'
            ? await harness.invoke<TerminalReadResult>('terminal_write_stdin', {
                terminalId: running.terminalId,
                maxWaitSeconds: 10,
                readEndPosition: read.readEndPosition
              })
            : read
        const paged = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows
            ? "[Console]::Write('x' * 41617); exit 23"
            : "printf '%041617d' 0; exit 23",
          maxWaitSeconds: 10
        })
        const outOfRange = await harness.invoke<{ error: string }>('terminal_write_stdin', {
          terminalId: paged.terminalId,
          readEndPosition: 9_007_199_254_740
        })
        const tail = await harness.invoke<TerminalReadResult>('terminal_write_stdin', {
          terminalId: paged.terminalId
        })
        const nonZero = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows
            ? 'Set-Content -LiteralPath terminal-nonzero.txt -Value nonzero; cmd /c exit 1'
            : 'printf "nonzero\\n" > terminal-nonzero.txt; false'
        })
        const detachedAllowed = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows
            ? 'Start-Process -FilePath cmd.exe -ArgumentList "/c","echo detached-ok" -Wait -NoNewWindow; Write-Output detached-ok'
            : 'sleep 0.2 & wait; echo detached-ok'
        })
        const redirectAllowed = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: 'echo redirect-ok 2>&1'
        })
        const watchedStartedAt = Date.now()
        const watched = await harness.invoke<TerminalRunResult>('terminal_run', {
          command: isWindows ? 'Start-Sleep -Seconds 8' : 'sleep 8',
          maxWaitSeconds: 1
        })
        const watchedElapsedMs = Date.now() - watchedStartedAt
        await harness.release()
        const writtenFiles = {
          completed: await fs.readFile(
            path.join(runtime.workspaceRoot, 'terminal-completed.txt'),
            'utf8'
          ),
          running: await fs.readFile(
            path.join(runtime.workspaceRoot, 'terminal-running.txt'),
            'utf8'
          ),
          nonzero: await fs.readFile(
            path.join(runtime.workspaceRoot, 'terminal-nonzero.txt'),
            'utf8'
          )
        }
        const fileChangeRecords = await harness.ctx.listFileChangeRecords({ runId: runtime.runId })
        return {
          home,
          pipe,
          pty,
          relativeRejected,
          inDirectory,
          missing,
          pwdAtRoot,
          cdNested,
          completedFile,
          running,
          read,
          completedRead,
          outOfRange,
          tail,
          nonZero,
          detachedAllowed,
          redirectAllowed,
          watched,
          watchedElapsedMs,
          writtenFiles,
          fileChangeRecords
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.outOfRange.error ===
            'readEndPosition 超出当前输出范围，当前末尾位置为 41617。\n省略 readEndPosition 可从上次交付位置 39488 继续读取。' &&
            result.tail.output.length === 2129 &&
            result.tail.readEndPosition === 41617 &&
            !result.tail.hasMoreOutput &&
            result.tail.exitCode === 23,
          {
            name: 'terminal-out-of-range-read-preserves-tail',
            message: '读取位置越界应保留末页，默认续读仍可取得剩余输出与退出码。',
            data: { outOfRange: result.outOfRange, tail: result.tail }
          }
        )
        runtime.assertThat(
          result.pipe.exitCode === 0 &&
            result.pipe.output.trim() === 'plain-pipe' &&
            result.pty.exitCode === 0 &&
            result.pty.output.trim() === 'real-tty',
          {
            name: 'terminal-selects-transport',
            message: '默认走普通管道，显式 tty 才分配虚拟终端。',
            data: { pipe: result.pipe, pty: result.pty }
          }
        )
        runtime.assertThat(
          result.home.output.trim() === os.homedir() &&
            result.relativeRejected &&
            result.inDirectory.output.includes('nested') &&
            result.missing.error.includes('workdir') &&
            !result.pwdAtRoot.output.includes('nested') &&
            result.pwdAtRoot.status === 'succeeded' &&
            result.pwdAtRoot.output.length > 0 &&
            result.cdNested.status === 'succeeded' &&
            result.cdNested.output.includes('nested'),
          {
            name: 'terminal-uses-absolute-workdir',
            message: '只接受绝对工作目录，未指定时回到隔离默认目录，命令内可用相对路径。',
            data: result
          }
        )
        runtime.assertThat(
          result.running.status === 'running' &&
            result.completedRead.status === 'succeeded' &&
            result.completedRead.exitCode === 0 &&
            (result.running.output.includes('terminal-tick') ||
              result.read.output.includes('terminal-tick')) &&
            result.detachedAllowed.status === 'succeeded' &&
            result.detachedAllowed.output.includes('detached-ok'),
          {
            name: 'terminal-yields-reads-and-allows-detached',
            message:
              '长命令应固定让出控制权并允许增量读取；后台分离执行（& / Start-Process）应可正常完成。',
            data: result
          }
        )
        runtime.assertThat(
          result.watched.status === 'running' &&
            result.watchedElapsedMs >= 800 &&
            // 发布门禁并发下 PowerShell 启动抖动可能超过 1.8s；关键是未等到 8s sleep 结束就让出。
            result.watchedElapsedMs < 5_000,
          {
            name: 'terminal-max-wait-yields-without-stopping',
            message: 'maxWaitSeconds 到点后本次调用不再盯，命令继续执行。',
            data: {
              status: result.watched.status,
              watchedElapsedMs: result.watchedElapsedMs,
              output: result.watched.output
            }
          }
        )
        runtime.assertThat(
          result.redirectAllowed.status === 'succeeded' &&
            result.redirectAllowed.output.includes('redirect-ok') &&
            result.nonZero.status === 'failed' &&
            result.nonZero.exitCode === 1 &&
            result.writtenFiles.completed.includes('completed') &&
            result.writtenFiles.running.includes('running') &&
            result.writtenFiles.nonzero.includes('nonzero') &&
            result.fileChangeRecords.length === 0,
          {
            name: 'terminal-returns-status-writes-files-without-apply-records',
            message:
              '命令应返回 succeeded/failed 状态，写文件只落磁盘，不产生修改记录；带 2>&1 的验证命令应正常执行。',
            data: result
          }
        )
      }
    })
  })
})
