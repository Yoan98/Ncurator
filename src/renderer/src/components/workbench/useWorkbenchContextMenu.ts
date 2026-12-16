import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

type MenuTarget<T> = {
  value: T
  trigger: HTMLElement
  x: number
  y: number
  keyboard?: boolean
  // Electron 的原生网页会盖住 renderer 的浮层，菜单需留在可见区域内。
  right?: number
  bottom?: number
}

export function useWorkbenchContextMenu<T>() {
  const [target, open] = useState<MenuTarget<T> | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const close = useCallback(() => open(null), [])

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu || !target) return
    const { trigger, x, y } = target
    trigger.setAttribute('aria-expanded', 'true')
    menu.showPopover()
    const right = Math.min(target.right ?? Infinity, window.innerWidth) - 8
    const bottom = Math.min(target.bottom ?? Infinity, window.innerHeight) - 8
    const left = x + menu.offsetWidth <= right ? x : x - menu.offsetWidth
    const top =
      y + menu.offsetHeight <= bottom || y < menu.offsetHeight + 8 ? y : y - menu.offsetHeight
    menu.style.left = Math.max(8, Math.min(left, right - menu.offsetWidth)) + 'px'
    menu.style.top = Math.max(8, Math.min(top, bottom - menu.offsetHeight)) + 'px'
    // 右键打开时只接管键盘，不继承文本框的焦点高亮。
    const focusTarget = target.keyboard ? menu.querySelector('button:enabled') : menu
    if (focusTarget instanceof HTMLElement) focusTarget.focus({ preventScroll: true })

    // macOS 右键按下时就可能触发 contextmenu，只在下一次按下时收起。
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target)) close()
    }
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(trigger)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      trigger.removeAttribute('aria-expanded')
      if (menu.matches(':popover-open')) menu.hidePopover()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
    }
  }, [target, close])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault()
      event.stopPropagation()
      close()
      target?.trigger.focus({ preventScroll: true })
      return
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
    )
    const index = items.findIndex((item) => item === document.activeElement)
    const next = event.key === 'ArrowUp' ? Math.max(0, index) - 1 : (index + 1) % items.length
    items.at(next)?.focus()
  }

  return {
    open,
    close,
    target: target?.value,
    menuProps: { ref, role: 'menu', popover: 'manual', tabIndex: -1, onKeyDown } as const
  }
}
