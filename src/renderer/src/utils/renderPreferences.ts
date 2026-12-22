export const prefersReducedMotion = (): boolean => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Scroll animations follow the same opt-outs as streaming text. */
export const shouldAnimateScroll = (): boolean => {
  if (prefersReducedMotion()) return false
  try {
    return !window.api.isE2EMode()
  } catch {
    return true
  }
}
