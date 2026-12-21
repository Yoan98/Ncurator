export const isElementNode = (value: Node | null): value is Element => {
  return value !== null && value.nodeType === 1
}

export const childElements = (node: Element, localName?: string): Element[] => {
  const out: Element[] = []
  const children = node.childNodes
  for (let index = 0; index < children.length; index += 1) {
    const child = children.item(index)
    if (!isElementNode(child)) continue
    if (!localName || child.localName === localName) out.push(child)
  }
  return out
}

export const firstChildElement = (node: Element, localName: string): Element | null => {
  const children = node.childNodes
  for (let index = 0; index < children.length; index += 1) {
    const child = children.item(index)
    if (!isElementNode(child)) continue
    if (child.localName === localName) return child
  }
  return null
}

export const getAttr = (node: Element, localName: string): string => {
  const names = [localName, `w:${localName}`, `cp:${localName}`, `dc:${localName}`]
  for (const name of names) {
    const value = node.getAttribute(name)
    if (value) return value
  }
  return ''
}
