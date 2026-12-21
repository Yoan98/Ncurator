export type PageIdentity = { key: string; text: string; object: number; page: number }

// The order of the longest increasing subsequence is unchanged. An insertion or
// deletion must not turn every subsequent page into a move.
function stationary(order: number[]) {
  const tails: number[] = []
  const previous: number[] = []
  for (const [i, value] of order.entries()) {
    let lo = 0,
      hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (order[tails[mid]] < value) lo = mid + 1
      else hi = mid
    }
    previous[i] = tails[lo - 1] ?? -1
    tails[lo] = i
  }
  const result = new Set<number>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) result.add(order[i])
  return result
}

export function alignPages<T extends PageIdentity>(before: T[], after: T[]) {
  const unused = new Set(before)
  const pairs = new Map<T, T>()
  // Reserve exact matches first. PDF indirect numbers are local to a file and
  // often reused for unrelated pages on whole-document regeneration.
  function match(key: (p: T) => string | number | undefined) {
    const buckets = new Map<string | number, T[]>()
    for (const p of unused) {
      const k = key(p)
      if (!k) continue
      if (!buckets.has(k)) buckets.set(k, [])
      buckets.get(k)!.push(p)
    }
    for (const p of after) {
      if (pairs.has(p)) continue
      const k = key(p)
      if (!k) continue
      const old = buckets.get(k)?.shift()
      if (old) {
        pairs.set(p, old)
        unused.delete(old)
      }
    }
  }
  match((p) => p.key)
  match((p) => p.text)
  // After a full rebuild the object numbers can simply follow the new order.
  // Use distinctive unchanged lines before falling back to those numbers.
  const owners = new Map<string, T | null>()
  const lines = (p: T) =>
    new Set(
      p.text
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length >= 6)
    )
  for (const old of unused) {
    for (const line of lines(old)) owners.set(line, owners.has(line) ? null : old)
  }
  const candidates = new Map<T, T | null>()
  for (const page of after) {
    if (pairs.has(page)) continue
    const votes = new Map<T, number>()
    for (const line of lines(page)) {
      const owner = owners.get(line)
      if (owner) votes.set(owner, (votes.get(owner) ?? 0) + 1)
    }
    const [first, second] = [...votes].sort((a, b) => b[1] - a[1])
    if (!first || first[1] === (second?.[1] ?? 0)) continue
    const old = first[0]
    candidates.set(old, candidates.has(old) ? null : page)
  }
  for (const [old, page] of candidates) {
    if (!page) continue
    pairs.set(page, old)
    unused.delete(old)
  }
  match((p) => p.object)
  // For a regenerated page with no surviving identity, pair the remaining
  // positions in reading order rather than claiming a precise object match.
  const rest = [...unused]
  for (const p of after) {
    if (pairs.has(p)) continue
    const old = rest.shift()
    if (!old) break
    pairs.set(p, old)
    unused.delete(old)
  }
  const fixed = stationary(after.flatMap((p) => pairs.get(p)?.page ?? []))
  const result: { before?: T; after?: T; moved: boolean }[] = after.map((p) => {
    const old = pairs.get(p)
    return { before: old, after: p, moved: !!old && !fixed.has(old.page) }
  })
  for (const p of unused) result.splice(p.page - 1, 0, { before: p, moved: false })
  return result
}
