import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { App, ConfigProvider } from 'antd'

// Native WebContentsView sits above the workbench DOM. Keep React state and event
// handlers in this renderer, and host only the overlay DOM in a transparent child.
export function NativeOverlay({ active, children }: { active: boolean; children: ReactNode }) {
  const [host, setHost] = useState<Window | null | undefined>(undefined)
  useLayoutEffect(() => {
    if (!active) return
    const target = window.open('about:blank', 'ncurator-overlay', 'popup')
    if (!target) {
      setHost(null)
      return () => setHost(undefined)
    }
    const doc = target.document
    const sync = () => {
      if (target.closed) return
      for (const attr of document.documentElement.attributes)
        doc.documentElement.setAttribute(attr.name, attr.value)
      doc.body.className = document.body.className
      const styles = Array.from(
        document.head.querySelectorAll('style,link[rel="stylesheet"]'),
        (node) => doc.importNode(node, true)
      )
      const base = doc.createElement('base')
      base.href = document.baseURI
      const style = doc.createElement('style')
      style.textContent =
        'html,body,body>.ant-app { background:transparent!important; margin:0; width:100%; height:100%; overflow:hidden }'
      doc.head.replaceChildren(base, ...styles, style)
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    observer.observe(document.documentElement, { attributes: true })
    setHost(target)
    return () => {
      observer.disconnect()
      setHost(undefined)
      target.close()
    }
  }, [active])
  if (!active || host === null) return children
  if (!host) return null
  return createPortal(
    <ConfigProvider getPopupContainer={() => host.document.body}>
      <App>{children}</App>
    </ConfigProvider>,
    host.document.body
  )
}
