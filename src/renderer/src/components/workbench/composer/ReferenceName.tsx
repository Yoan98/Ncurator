/** Keep the extension visible when the stem is ellipsized. */
export default function ReferenceName({
  name,
  file = true,
  compact = true
}: {
  name: string
  file?: boolean
  compact?: boolean
}) {
  const dot = file ? name.lastIndexOf('.') : -1
  const split = dot > 0 && name.length - dot <= 10
  return (
    <span className={`inline-flex min-w-0 whitespace-nowrap ${compact ? 'max-w-[180px]' : ''}`}>
      <span className="truncate">{split ? name.slice(0, dot) : name}</span>
      {split && <span className="shrink-0">{name.slice(dot)}</span>}
    </span>
  )
}
