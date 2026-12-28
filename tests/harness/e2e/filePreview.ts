import { readFile } from 'node:fs/promises'
import type { E2ETestRuntime } from './run-e2e-case'

export async function observeExternalNotices(runtime: E2ETestRuntime) {
  const { page } = runtime
  const counter = await page.evaluateHandle(() => {
    const state = {
      count: 0,
      observer: new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (
            [...mutation.addedNodes].some((node) =>
              node.textContent?.includes('检测到当前文件被外部修改，已自动刷新')
            )
          ) {
            state.count++
          }
        }
      })
    }
    state.observer.observe(document.body, { childList: true, subtree: true })
    return state
  })
  runtime.registerResource({
    name: 'external-change-notices',
    phase: 'before-app-close',
    dispose: async () => {
      try {
        if (!page.isClosed()) await counter.evaluate((state) => state.observer.disconnect())
      } finally {
        await counter.dispose()
      }
    }
  })
  return {
    count: () => counter.evaluate((state) => state.count),
    reset: () =>
      counter.evaluate((state) => {
        state.count = 0
      }),
    waitForCount: async (expected: number) => {
      const match = await page.waitForFunction(({ state, expected }) => state.count === expected, {
        state: counter,
        expected
      })
      await match.dispose()
    }
  }
}

export const waitForDiskIncludes = async (
  filePath: string,
  needle: string,
  timeout = 10_000
): Promise<boolean> => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if ((await readFile(filePath, 'utf8')).includes(needle)) return true
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return false
}
