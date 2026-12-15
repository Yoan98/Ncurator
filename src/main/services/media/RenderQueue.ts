type Waiting = { start: () => void; cancel: () => void }
let active = false
const waiting: Waiting[] = []
const listeners = new Set<(active: boolean) => void>()

export function subscribeMediaRenderActivity(listener: (active: boolean) => void): () => void {
  listeners.add(listener)
  listener(active)
  return () => listeners.delete(listener)
}

function setActive(value: boolean): void {
  if (active === value) return
  active = value
  for (const listener of listeners) listener(active)
}

/** One rendering target at a time, including AI-authored drawing tasks. */
export const acquireMediaRender = (signal?: AbortSignal): Promise<() => void> =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const entry: Waiting = {
      start: () => {
        signal?.removeEventListener('abort', entry.cancel)
        setActive(true)
        let released = false
        resolve(() => {
          if (released) return
          released = true
          const next = waiting.shift()
          if (next) next.start()
          else setActive(false)
        })
      },
      cancel: () => {
        const index = waiting.indexOf(entry)
        if (index >= 0) waiting.splice(index, 1)
        signal?.removeEventListener('abort', entry.cancel)
        reject(new Error('Media operation cancelled'))
      }
    }
    if (active) {
      waiting.push(entry)
      signal?.addEventListener('abort', entry.cancel, { once: true })
    } else entry.start()
  })
