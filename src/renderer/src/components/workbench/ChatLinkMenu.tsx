import { useEffect, type RefObject } from 'react'
import { LuExternalLink, LuLink2, LuPanelTopOpen } from 'react-icons/lu'
import { t } from '../../i18n'
import { useWorkbenchContextMenu } from './useWorkbenchContextMenu'

type Props = {
  viewport: RefObject<HTMLDivElement | null>
  onNewTab: (url: string) => Promise<void>
  onSuccess: (message: string) => void
  onError: (message: string) => void
}

export default function ChatLinkMenu({ viewport, onNewTab, onSuccess, onError }: Props) {
  const { target, open, close, menuProps } = useWorkbenchContextMenu<{
    link: HTMLAnchorElement
    url: string
  }>()

  useEffect(() => {
    const chat = viewport.current
    if (!chat) return
    const show = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const link = event.target.closest<HTMLAnchorElement>(
        'a.markdown-reference-link[data-ref-resource-type="web"]'
      )
      const url = link?.dataset.refPath
      if (!link || !url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return
      event.preventDefault()
      const pointer = event.clientX !== 0 || event.clientY !== 0
      const rect = link.getBoundingClientRect()
      open({
        value: { link, url },
        trigger: link,
        keyboard: !pointer,
        x: pointer ? event.clientX : rect.left,
        y: pointer ? event.clientY : rect.bottom,
        right: chat.getBoundingClientRect().right
      })
    }
    chat.addEventListener('contextmenu', show)
    return () => chat.removeEventListener('contextmenu', show)
  }, [viewport, open])

  const select = async (action: 'tab' | 'external' | 'copy') => {
    close()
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

  if (!target) return null
  return (
    <div
      {...menuProps}
      aria-label={t(($) => $.workbench.linkActions)}
      className="nc-context-menu min-w-[198px]"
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
