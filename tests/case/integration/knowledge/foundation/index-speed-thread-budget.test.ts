import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'vitest'
import { z } from 'zod/v4'
import { getModelsPath } from '../../../../../src/main/utils/paths'
import {
  resolveOrtThreadBudget,
  toOrtSessionOptions
} from '../../../../../src/main/services/vector/indexSpeed'
import { osThreadDeltasFollowIndexSpeed } from '../../../../harness/core/indexSpeedThreads'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'

const PROBE_PATH = fileURLToPath(
  new URL('../../../../harness/backend/measure-index-speed-threads.mjs', import.meta.url)
)
const PROBE_PREFIX = 'NCURATOR_THREAD_PROBE:'

const threadProbe = z.object({
  before: z.number().int().nonnegative(),
  after: z.number().int().nonnegative(),
  delta: z.number().int(),
  dims: z.array(z.number().int().positive()).min(1)
})
type ThreadProbeResult = z.infer<typeof threadProbe>

const parseProbeResult = (stdout: string): ThreadProbeResult => {
  const line = stdout
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith(PROBE_PREFIX))
  if (!line) {
    throw new Error(`thread probe did not print result: ${stdout}`)
  }
  return threadProbe.parse(JSON.parse(line.slice(PROBE_PREFIX.length)))
}

const measureIndexSpeedThreads = (speed: 'slow' | 'fast'): ThreadProbeResult => {
  const budget = resolveOrtThreadBudget(speed)
  const result = spawnSync(
    process.execPath,
    [
      PROBE_PATH,
      JSON.stringify({
        modelsPath: getModelsPath(),
        sessionOptions: toOrtSessionOptions(budget)
      })
    ],
    {
      encoding: 'utf8',
      timeout: 180_000,
      env: { ...process.env }
    }
  )
  if (result.status !== 0) {
    throw new Error(
      `thread probe failed for ${speed}: ${result.stderr || result.stdout || result.error?.message}`
    )
  }
  return parseProbeResult(result.stdout)
}

describe('knowledge foundation', () => {
  it('index-speed-thread-budget', async () => {
    await runBackendCase({
      caseId: 'index-speed-thread-budget',
      knowledge: 'cold',
      harnessMode: 'tool-real',
      domain: 'knowledge',
      suite: 'foundation',
      description: '慢/高速必须在独立 Node 进程的真实 embedding session 上改变操作系统线程数。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        await runtime.prepareEmbeddingModel()
        const budgets = [
          ['slow', 4, 2],
          ['slow', 8, 4],
          ['slow', 16, 8],
          ['fast', 4, 3],
          ['fast', 8, 7],
          ['fast', 16, 14]
        ] as const
        const slowBudget = resolveOrtThreadBudget('slow')
        const fastBudget = resolveOrtThreadBudget('fast')
        const slowThreads = measureIndexSpeedThreads('slow')
        const fastThreads = measureIndexSpeedThreads('fast')
        return {
          budgets: budgets.map(([speed, cores, expected]) => ({
            speed,
            cores,
            expected,
            actual: resolveOrtThreadBudget(speed, cores)
          })),
          slowBudget,
          fastBudget,
          slowThreads,
          fastThreads
        }
      },
      assert: async (result, runtime) => {
        for (const { speed, cores, expected, actual } of result.budgets) {
          const fast = speed === 'fast'
          runtime.assertThat(
            actual.intraOpNumThreads === expected && actual.allowSpinning === fast,
            {
              name: `${speed}-${cores}-cores`,
              message: `${cores} 核${fast ? '高速' : '慢速'}应为 ${expected} 线程且${fast ? '开启' : '关闭'} spinning。`,
              data: actual
            }
          )
        }
        runtime.assertThat(
          osThreadDeltasFollowIndexSpeed({
            slowDelta: result.slowThreads.delta,
            fastDelta: result.fastThreads.delta,
            slowAfter: result.slowThreads.after,
            fastAfter: result.fastThreads.after,
            slowIntraOp: result.slowBudget.intraOpNumThreads,
            fastIntraOp: result.fastBudget.intraOpNumThreads
          }),
          {
            name: 'index-session-os-threads-follow-speed',
            message:
              '独立 Node 进程里真实 embedding session 的操作系统线程增量必须跟随档位：Mac 不少于该档 intraOp，Windows 不少于 intraOp-1（ORT 调用线程计入池）；高速 after 大于慢速，且两档增量之差等于 intraOp 之差。',
            data: {
              slowBudget: result.slowBudget,
              fastBudget: result.fastBudget,
              slowThreads: result.slowThreads,
              fastThreads: result.fastThreads
            }
          }
        )
      }
    })
  })
})
