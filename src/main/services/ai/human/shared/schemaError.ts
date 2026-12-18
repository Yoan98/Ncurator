export type ZodIssueLike = {
  code?: string
  keys?: readonly string[]
  expected?: string
  path?: PropertyKey[]
  message?: string
  errors?: ZodIssueLike[][]
  issues?: ZodIssueLike[]
}

export type ZodErrorLike = { issues: ZodIssueLike[] }

const toDotPath = (path: PropertyKey[]): string =>
  path.reduce<string>((result, segment) => {
    if (typeof segment === 'number') return `${result}[${segment}]`
    const key = String(segment)
    return /^[a-zA-Z_$][\w$]*$/u.test(key)
      ? `${result}${result ? '.' : ''}${key}`
      : `${result}[${JSON.stringify(key)}]`
  }, '')

const renderLeafMessage = (issue: ZodIssueLike): string => {
  if (issue.message?.trim()) return issue.message
  return issue.code ? `无效值（${issue.code}）` : '无效值'
}

export const formatZodError = (error: ZodErrorLike, maxIssues = 3): string => {
  const leaves: Array<{ path: string; message: string }> = []

  const walk = (issues: ZodIssueLike[], basePath: PropertyKey[]): void => {
    for (const issue of issues) {
      const path = [...basePath, ...(issue.path ?? [])]
      if (
        issue.code === 'invalid_union' &&
        Array.isArray(issue.errors) &&
        issue.errors.length > 0
      ) {
        issue.errors.forEach((branch) => walk(branch, path))
        continue
      }
      if (issue.code === 'invalid_key' && Array.isArray(issue.issues)) {
        walk(issue.issues, path)
        continue
      }
      if (issue.code === 'invalid_element' && Array.isArray(issue.issues)) {
        walk(issue.issues, path)
        continue
      }
      const message = renderLeafMessage(issue)
      if (issue.code === 'unrecognized_keys' && issue.keys?.length) {
        for (const key of issue.keys) leaves.push({ path: toDotPath([...path, key]), message })
      } else {
        leaves.push({ path: toDotPath(path), message })
      }
    }
  }

  walk(error.issues, [])
  const details = [...new Set(leaves.map((leaf) => `${leaf.path || '<root>'}: ${leaf.message}`))]
  if (details.length === 0) return '- <root>: 参数无效'
  return [
    ...details.slice(0, maxIssues).map((detail) => `- ${detail}`),
    ...(details.length > maxIssues
      ? [`- 另有 ${details.length - maxIssues} 个校验错误。`]
      : [])
  ].join('\n')
}

export const formatZodErrorForTool = (toolName: string, error: ZodErrorLike): string =>
  `工具 ${toolName} 的参数无效。\n${formatZodError(error)}`
