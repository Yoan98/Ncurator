export const CLIENT_PERFORMANCE_CHANNEL = 'client-performance'

export const rendererThresholdMs = {
  frame: 100,
  click: 200,
  keydown: 200,
  input: 200,
  partnerSwitch: 200
} as const

export type RendererMetric = keyof typeof rendererThresholdMs
