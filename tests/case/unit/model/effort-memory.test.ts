import { describe, expect, it } from 'vitest'
import {
  normalizeSelectionEffort,
  rememberModelEffort,
  selectWithRememberedEffort
} from '../../../../src/shared/workbenchModelSelection'

const deepseekEffort = {
  default: 'high',
  options: [
    { value: 'low', label: '轻' },
    { value: 'high', label: '高' },
    { value: 'max', label: '极高' }
  ]
}

describe('effort memory across model switches', () => {
  const flash = { configId: 'cfg-deepseek', modelName: 'deepseek-flash' }
  const other = { configId: 'cfg-deepseek', modelName: 'deepseek-pro' }

  it('restores a saved tier after switching away and back', () => {
    const { mainModel, effortMemory } = rememberModelEffort({ ...flash, manual: true }, 'max')
    expect(mainModel).toEqual({ ...flash, manual: true, effort: 'max' })
    expect(effortMemory).toEqual({ 'cfg-deepseek::deepseek-flash': 'max' })
    expect(selectWithRememberedEffort(other, effortMemory).effort).toBeUndefined()
    const restored = selectWithRememberedEffort(flash, effortMemory)
    expect(normalizeSelectionEffort(restored, deepseekEffort)?.effort).toBe('max')
  })

  it('keeps each model memory separate', () => {
    const first = rememberModelEffort(flash, 'max')
    const second = rememberModelEffort(other, 'low', first.effortMemory)
    expect(selectWithRememberedEffort(flash, second.effortMemory).effort).toBe('max')
    expect(selectWithRememberedEffort(other, second.effortMemory).effort).toBe('low')
    expect(first.effortMemory).toEqual({ 'cfg-deepseek::deepseek-flash': 'max' })
  })

  it('does not leak tiers across configs with the same model name', () => {
    const target = { ...flash, configId: 'another' }
    const { effortMemory } = rememberModelEffort(flash, 'max')
    expect(selectWithRememberedEffort(target, effortMemory).effort).toBeUndefined()
  })

  it('uses the default when a remembered tier disappears', () => {
    const restored = selectWithRememberedEffort(flash, { 'cfg-deepseek::deepseek-flash': 'xhigh' })
    expect(normalizeSelectionEffort(restored, deepseekEffort)?.effort).toBe('high')
  })

  it('uses the default for a model without history', () => {
    const selected = selectWithRememberedEffort(flash)
    expect(normalizeSelectionEffort(selected, deepseekEffort)?.effort).toBe('high')
  })
})
