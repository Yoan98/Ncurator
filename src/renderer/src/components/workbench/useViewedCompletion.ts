import { useEffect, type RefObject } from 'react'

// Opening a partner, expanding its panel or focusing another window must not acknowledge a hidden result.
export function useViewedCompletion(
  id: string | undefined,
  unread: boolean,
  container: RefObject<HTMLElement | null>,
  lastId: string | undefined,
  refresh: () => void
) {
  useEffect(() => {
    if (!id || !unread || !lastId) return
    let disposed = false,
      pending = false
    const check = () => {
      if (pending || disposed || document.visibilityState !== 'visible' || !document.hasFocus())
        return
      const last = container.current?.querySelector<HTMLElement>(
        '[data-message-id="' + CSS.escape(lastId) + '"]'
      )
      if (!last) return
      const rect = last.getBoundingClientRect()
      if (!rect.width || rect.height < 1 || rect.bottom > innerHeight + 1) return
      const visible = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.bottom - Math.min(12, rect.height / 2)
      )
      if (!visible || !last.contains(visible)) return
      pending = true
      void window.api
        .partnerMarkViewed(id)
        .then((result) => {
          if (result.success) void refresh()
          else pending = false
        })
        .catch(() => {
          pending = false
        })
    }
    // Recheck when overlays or layout animations finish, even if the user did not scroll.
    const timer = window.setInterval(check, 350)
    window.addEventListener('focus', check)
    return () => {
      disposed = true
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [id, unread, lastId, refresh, container])
}
