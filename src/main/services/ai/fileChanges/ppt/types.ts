export type PptDiffFrame = {
  index: number
  svg: string
}

export type PptDiffElementSnapshot = {
  elementId: string
  fingerprint: string
  zIndex: number
}

export type PptDiffSlideSnapshot = {
  slideId: string
  index: number
  pageFingerprint: string
  elements: PptDiffElementSnapshot[]
}

export type PptDiffElementChange = {
  kind: 'added' | 'deleted' | 'modified'
  beforeElementId?: string
  afterElementId?: string
}

export type PptDiffSlide = {
  slideId: string
  changed: boolean
  changes: Array<'added' | 'deleted' | 'modified' | 'moved'>
  elementChanges: PptDiffElementChange[]
  positiveCount: number
  negativeCount: number
  before?: PptDiffFrame
  after?: PptDiffFrame
}

export type PptDiffManifest = {
  version: 4
  operation: 'created' | 'updated'
  positiveCount: number
  negativeCount: number
  slides: PptDiffSlide[]
}
