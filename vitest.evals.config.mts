import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/case/evals/**/*.test.ts'],
    exclude: [
      'tests/**/*.e2e.test.ts',
      'tests/harness/**',
      'tests/fixtures/**',
      'tests/logs/**',
      ...(process.env.NCURATOR_OFFICE_HOLDOUT_RUN === '1'
        ? []
        : ['tests/case/evals/ai/harness/office/holdout/**']),
      ...(process.env.NCURATOR_WECHAT_LIVE_RUN
        ? []
        : ['tests/case/evals/ai/harness/computer-use/human-computer-use-wechat-delivery-live.test.ts'])
    ],
    environment: 'node',
    globals: true,
    fileParallelism: true,
    testTimeout: 900_000,
    hookTimeout: 900_000,
    passWithNoTests: false
  }
})
