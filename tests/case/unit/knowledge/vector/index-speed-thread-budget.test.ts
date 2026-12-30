import { describe, expect, it } from 'vitest'
import { resolveOrtThreadBudget } from '../../../../../src/main/services/vector/indexSpeed'

describe('index speed thread budget', () => {
  it.each([
    ['slow', 4, 2],
    ['slow', 8, 4],
    ['slow', 16, 8],
    ['fast', 4, 3],
    ['fast', 8, 7],
    ['fast', 16, 14]
  ] as const)('%s on %i cores uses %i threads', (speed, cores, expected) => {
    const budget = resolveOrtThreadBudget(speed, cores)
    expect(budget.intraOpNumThreads).toBe(expected)
    expect(budget.allowSpinning).toBe(speed === 'fast')
  })
})
