import type { AiRunContext, BrowserStagehandAction } from '../../ai/types'

type Candidate = { tabId: string; pageVersion: string; action: BrowserStagehandAction }
type Scope = { candidates: Map<string, Candidate>; controller: AbortController }

// Shells can outlive a run. Never mint a fresh scope for a retired context.
const scopes = new WeakMap<AiRunContext, Scope>()
export function browserScope(ctx: AiRunContext): Scope {
  let scope = scopes.get(ctx)
  if (!scope) {
    scope = { candidates: new Map(), controller: new AbortController() }
    scopes.set(ctx, scope)
  }
  return scope
}
export function releaseBrowserScope(ctx: AiRunContext) {
  const scope = browserScope(ctx)
  scope.controller.abort()
  scope.candidates.clear()
}
