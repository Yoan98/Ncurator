export interface TextEdit {
  oldText: string
  newText: string
}

/** All matches refer to the same input; a failed edit never partially applies. */
export function applyUniqueTextEdits(
  content: string,
  edits: readonly TextEdit[],
  label = 'text'
): string {
  if (!edits.length) throw new Error('edits 不能为空')
  const replacements = edits
    .map((edit, index) => {
      const oldText = edit.oldText.replace(/\r\n?/g, '\n')
      const newText = edit.newText.replace(/\r\n?/g, '\n')
      if (!oldText) throw new Error(`edits[${index}].oldText 不能为空`)
      const start = content.indexOf(oldText)
      if (start < 0) throw new Error(`edits[${index}].oldText 在 ${label} 中未找到`)
      let matches = 1
      let offset = start + 1
      while ((offset = content.indexOf(oldText, offset)) >= 0) {
        matches++
        offset++
      }
      if (matches > 1)
        throw new Error(
          `edits[${index}].oldText 在 ${label} 中匹配了 ${matches} 处。请补充更多上下文，确保只匹配一处。`
        )
      return { start, end: start + oldText.length, newText }
    })
    .sort((a, b) => a.start - b.start)
  for (let i = 1; i < replacements.length; i++) {
    if (replacements[i].start < replacements[i - 1].end) throw new Error('edits 的编辑范围不能重叠')
  }
  let next = content
  for (const edit of replacements.reverse())
    next = next.slice(0, edit.start) + edit.newText + next.slice(edit.end)
  if (next === content) throw new Error('编辑未产生任何更改')
  return next
}
