import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import { LuExternalLink, LuLink2, LuPanelTopOpen } from 'react-icons/lu'
import { t } from '../../i18n'

type Props = {
  viewport: RefObject<HTMLDivElement | null>
  onNewTab: (url: string) => Promise<void>
  onSuccess: (message: string) => void
  onError: (message: string) => void
}

export default function ChatLinkMenu({ viewport, onNewTab, onSuccess, onError }: Props) {
  const menuRef = useRef<HTMLDivElement>(null)
  const targetRef = useRef<{ link: HTMLAnchorElement; url: string } | null>(null)

  useEffect(() => {
    const chat = viewport.current
    const menu = menuRef.current
    if (!chat || !menu) return

    const close = () => {
      if (targetRef.current) menu.hidePopover()
    }
    const closeOutside = (event: PointerEvent) => {
      if (targetRef.current && event.target instanceof Node && !menu.contains(event.target)) close()
    }
    const open = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>(
        'a.markdown-reference-link[data-ref-resource-type="web"]'
      )
      const url = link?.dataset.refPath
      if (!link || !url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return
      event.preventDefault()
      close()
      targetRef.current = { link, url }
      link.setAttribute('aria-expanded', 'true')
      menu.showPopover()

      // The native browser view sits above the renderer, even above its popovers.
      const right = Math.min(chat.getBoundingClientRect().right, window.innerWidth)
      const pointer = event.clientX !== 0 || event.clientY !== 0
      const rect = link.getBoundingClientRect()
      const x = pointer ? event.clientX : rect.left
      const y = pointer ? event.clientY : rect.bottom
      const left = x + menu.offsetWidth + 8 <= right ? x : x - menu.offsetWidth
      const top = y + menu.offsetHeight + 8 <= window.innerHeight ? y : y - menu.offsetHeight
      menu.style.left = `${Math.max(8, Math.min(left, right - menu.offsetWidth - 8))}px`
      menu.style.top = `${Math.max(8, top)}px`
      menu.querySelector('button')?.focus({ preventScroll: true })
    }

    chat.addEventListener('contextmenu', open)
    chat.addEventListener('scroll', close, true)
    // macOS can fire contextmenu before pointerup. Dismiss on the next press only.
    document.addEventListener('pointerdown', closeOutside, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      targetRef.current?.link.removeAttribute('aria-expanded')
      chat.removeEventListener('contextmenu', open)
      chat.removeEventListener('scroll', close, true)
      document.removeEventListener('pointerdown', closeOutside, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [viewport])

  const select = async (action: 'tab' | 'external' | 'copy') => {
    const target = targetRef.current
    menuRef.current?.hidePopover()
    if (!target || !target.link.isConnected || target.link.dataset.refPath !== target.url) return
    const { url } = target
    try {
      if (action === 'tab') {
        await onNewTab(url)
      } else if (action === 'external') {
        const result = await window.api.openExternal(url)
        if (!result.success)
          onError(result.error || t(($) => $.workbench.couldNotOpenTheExternalBrowser))
      } else {
        await navigator.clipboard.writeText(url)
        onSuccess(t(($) => $.common.copied))
      }
    } catch {
      onError(
        action === 'copy'
          ? t(($) => $.workbench.couldNotCopy)
          : t(($) => $.common.couldNotOpenTheLink2)
      )
    }
  }

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      const link = targetRef.current?.link
      event.currentTarget.hidePopover()
      link?.focus({ preventScroll: true })
      event.stopPropagation()
      return
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const items = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = items.findIndex((item) => item === document.activeElement)
    const direction = event.key === 'ArrowUp' ? -1 : 1
    items[(index + direction + items.length) % items.length]?.focus()
  }

  return (
    <div
      ref={menuRef}
      popover="manual"
      role="menu"
      aria-label={t(($) => $.workbench.linkActions)}
      className="nc-chat-link-menu"
      onKeyDown={handleKey}
      onBeforeToggle={(event) => {
        if (event.newState !== 'closed') return
        targetRef.current?.link.removeAttribute('aria-expanded')
        targetRef.current = null
      }}
    >
      <button type="button" role="menuitem" onClick={() => void select('tab')}>
        <LuPanelTopOpen aria-hidden />
        {t(($) => $.workbench.openLinkInNewTab)}
      </button>
      <button type="button" role="menuitem" onClick={() => void select('external')}>
        <LuExternalLink aria-hidden />
        {t(($) => $.workbench.openLinkInDefaultBrowser)}
      </button>
      <div role="separator" />
      <button type="button" role="menuitem" onClick={() => void select('copy')}>
        <LuLink2 aria-hidden />
        {t(($) => $.workbench.copyLink)}
      </button>
    </div>
  )
}
