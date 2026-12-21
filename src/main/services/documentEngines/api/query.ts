import { DocumentError } from '../runtime/file'

type Member = { signatures: string[]; description?: string; note?: string }
export type ApiIndex = {
  root: string
  objects: Record<string, Record<string, Member>>
  types: Record<string, string>
  fields: Record<string, string[]>
  access: Record<string, string[]>
  bases: Record<string, string>
}
type Example = { members: string[]; code: string }

function catalog(index: ApiIndex) {
  const names = Object.keys(index.objects)
  const entries = new Map<string, Set<string>>()
  const collections = new Map<string, Set<string>>()
  const add = (key: string, value: string) => {
    if (!entries.has(key)) entries.set(key, new Set())
    entries.get(key)!.add(value)
  }
  for (const name of [...names, ...Object.keys(index.types)]) add(name, name)
  for (const name of names) {
    const paths = (index.access[name] ?? [])
      .filter((key) => key.startsWith(index.root + '.'))
      .map((key) => key.slice(index.root.length + 1))
    for (const path of paths) add(path, name)
    for (const member of Object.keys(index.objects[name])) {
      const full = name + '.' + member
      // A singular search for an array element (e.g. Run) can find the
      // actual collection getter. Do not invent a class or a runtime alias.
      if (
        member.endsWith('s') &&
        index.objects[name][member].signatures.some((s) => s.startsWith('get ') && s.endsWith('[]'))
      ) {
        const term = member.slice(0, -1).toLowerCase()
        if (!collections.has(term)) collections.set(term, new Set())
        collections.get(term)!.add(full)
      }
      add(full, full)
      add(member, full)
      for (const path of paths) {
        add(path + '.' + member, full)
        add(index.root + '.' + path + '.' + member, full)
      }
    }
  }
  // Resolve parameter fields only as a fallback. A real object/member always
  // takes precedence, and field queries return the containing declaration.
  const fields = new Map<string, Set<string>>()
  for (const [type, keys] of Object.entries(index.fields)) {
    for (const key of keys) {
      const folded = key.toLowerCase()
      if (!fields.has(folded)) fields.set(folded, new Set())
      fields.get(folded)!.add(type)
      fields.set(type.toLowerCase() + '.' + folded, new Set([type]))
    }
  }
  return (input: string) => {
    const target = input.replace(/\(\)$/u, '')
    const exact = entries.get(target)
    if (exact) {
      const object = [...exact].find((key) => Object.hasOwn(index.objects, key))
      return object ? [object] : [...exact]
    }
    const folded = target.toLowerCase()
    const matches = [
      ...new Set(
        [...entries].flatMap(([key, values]) => (key.toLowerCase() === folded ? [...values] : []))
      )
    ]
    return matches.length ? matches : [...(fields.get(folded) ?? collections.get(folded) ?? [])]
  }
}

function suggestions(index: ApiIndex, target: string) {
  const term = target.split('.').pop()!.toLowerCase().replace(/s$/, '')
  const choices = Object.entries(index.objects).flatMap(([name, members]) => [
    name,
    ...Object.keys(members).map((m) => name + '.' + m)
  ])
  return [...choices, ...Object.keys(index.types)]
    .filter(
      (key) =>
        term &&
        (key.split('.').pop()!.toLowerCase().includes(term) ||
          index.fields[key]?.some((field) => field.toLowerCase().includes(term)))
    )
    .sort((a, b) => a.length - b.length)
    .slice(0, 6)
}

function title(index: ApiIndex, name: string) {
  const paths = index.access[name]
  const type = index.bases[name] ? name + ' extends ' + index.bases[name] : name
  return paths?.length ? type + ' ← ' + paths.join(', ') : type
}

function overview(index: ApiIndex) {
  const root = index.objects[index.root]
  const lines = [index.root, ...Object.values(root).flatMap((m) => m.signatures)]
  for (const [name, members] of Object.entries(index.objects)) {
    if (name === index.root) continue
    const base = index.bases[name]
    const own = Object.keys(members).filter(
      (key) => !base || !Object.hasOwn(index.objects[base], key)
    )
    lines.push(title(index, name) + '  ' + own.join(' '))
  }
  lines.push(Object.keys(index.types).join(' '))
  return lines.join('\n')
}

export function query(index: ApiIndex, targets: string[], examples: Example[] = []) {
  if (!targets.length) return overview(index)
  const resolve = catalog(index)
  const selected = new Set<string>()
  const misses: { target: string; candidates: string[] }[] = []
  for (const target of new Set(targets)) {
    const matches = resolve(target)
    if (!matches.length) misses.push({ target, candidates: suggestions(index, target) })
    for (const match of matches) selected.add(match)
  }
  if (!selected.size)
    throw new DocumentError('UNKNOWN_API', misses.length === 1 ? misses[0] : { targets: misses })

  const output: string[] = []
  const seen = new Set<string>()
  const owners = new Set<string>()
  const notes = new Set<string>()
  const addType = (name: string) => {
    if (seen.has(name) || !Object.hasOwn(index.types, name)) return
    seen.add(name)
    const declaration = index.types[name]
    output.push(declaration)
    for (const type of declaration.match(/\b[A-Za-z_]\w*/g) ?? []) addType(type)
  }
  for (const target of selected) {
    if (Object.hasOwn(index.types, target)) {
      addType(target)
      continue
    }
    const dot = target.indexOf('.')
    const name = dot < 0 ? target : target.slice(0, dot)
    if (dot >= 0 && selected.has(name)) continue
    const members = index.objects[name]
    const entries = dot < 0 ? Object.values(members) : [members[target.slice(dot + 1)]]
    if (!owners.has(name) && (dot < 0 || index.access[name]?.length)) {
      output.push(title(index, name))
      owners.add(name)
    }
    if (dot >= 0) output.push(target)
    const types = new Set<string>()
    for (const entry of entries) {
      for (const signature of entry.signatures) {
        output.push('  ' + signature)
        for (const key of signature.match(/\b[A-Za-z_]\w*/g) ?? []) types.add(key)
      }
      if (entry.description) output.push(entry.description)
      if (entry.note) notes.add(entry.note)
    }
    for (const type of types) addType(type)
  }
  output.push(...notes)
  for (const { members, code } of examples)
    if (members.some((key) => selected.has(key) || selected.has(key.split('.')[0])))
      output.push('', code)
  for (const miss of misses) output.push(JSON.stringify({ code: 'UNKNOWN_API', ...miss }))
  return output.join('\n')
}
