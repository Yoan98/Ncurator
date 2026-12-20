import { useEffect, useRef, useState } from 'react'
import {
  PARTNER_MEMORY_LIMITS,
  type PartnerMemory,
  type MemoryScope,
  type PartnerMemorySnapshot
} from '../../../../shared/partnerMemory'
import { t } from '../../i18n'
import { mergeMemoryEdits } from './memoryEdits'

const workingText = (memory: PartnerMemory): string => memory.draft ?? memory.confirmed
export interface MemoryEditorState {
  scope: MemoryScope
  memory: PartnerMemory
  saved: boolean
  text: string
  saving: boolean
  dirty: boolean
  error: string
}

export function usePartnerMemory(partnerId: string) {
  const [entries, setEntries] = useState<MemoryEditorState[]>([])
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState('')
  const controller = useRef<{
    edit: (scope: MemoryScope, text: string, previous: string) => void
    review: (action: 'accept' | 'reject', revision: number) => Promise<void>
    flush: () => void
    retry: () => void
  } | null>(null)

  useEffect(() => {
    let active = true
    const states = new Map<MemoryScope, MemoryEditorState>()
    const timers = new Map<MemoryScope, ReturnType<typeof setTimeout>>()
    const publish = (): void => {
      const partner = states.get('partner')
      const global = states.get('global')
      if (active && partner && global) setEntries([{ ...partner }, { ...global }])
    }
    const schedule = (scope: MemoryScope): void => {
      clearTimeout(timers.get(scope))
      timers.set(
        scope,
        setTimeout(() => {
          void save(scope)
        }, 300)
      )
    }
    const receive = (snapshot: PartnerMemorySnapshot): void => {
      const own = snapshot.partnerId === partnerId
      if (
        own &&
        active &&
        snapshot.partner.revision >= (states.get('partner')?.memory.revision ?? 0)
      )
        setEnabled(snapshot.enabled)
      // A global write can originate in another partner's window.
      for (const scope of ['partner', 'global'] as const) {
        if (scope === 'partner' && !own) continue
        const memory = scope === 'partner' ? snapshot.partner : { ...snapshot.global, draft: null }
        const state = states.get(scope)
        if (!state) {
          states.set(scope, {
            scope,
            saved: false,
            memory,
            text: workingText(memory),
            saving: false,
            dirty: false,
            error: ''
          })
        } else if (memory.revision > state.memory.revision) {
          state.text = mergeMemoryEdits(workingText(state.memory), state.text, workingText(memory))
          state.memory = memory
          state.saved = false
          state.dirty = state.text !== workingText(memory)
          if (state.dirty && !state.saving && active) schedule(scope)
        }
      }
      if (active && own) setError('')
      publish()
    }
    const load = (): void => {
      void window.api
        .partnerMemoryGet(partnerId)
        .then(receive)
        .catch(() => {
          if (active) setError(t(($) => $.partnerMemory.loadError))
        })
    }
    const save = async (scope: MemoryScope): Promise<void> => {
      clearTimeout(timers.get(scope))
      const state = states.get(scope)
      if (!state || !state.dirty || state.saving) return
      if ([...state.text].length > PARTNER_MEMORY_LIMITS[scope]) {
        state.error = t(($) => $.partnerMemory.tooLong, { limit: PARTNER_MEMORY_LIMITS[scope] })
        publish()
        return
      }
      state.saving = true
      state.error = ''
      publish()
      try {
        const result = await window.api.partnerMemoryUpdate({
          partnerId,
          scope,
          action: 'write',
          revision: state.memory.revision,
          content: state.text
        })
        receive(result.snapshot)
        state.dirty = state.text !== workingText(state.memory)
        state.saved = result.status === 'saved' && !state.dirty
      } catch {
        state.error = t(($) => $.partnerMemory.saveError)
      } finally {
        state.saving = false
        publish()
        if (state.dirty && !state.error) {
          if (active) schedule(scope)
          else void save(scope)
        }
      }
    }
    controller.current = {
      edit: (scope, text, previous) => {
        const state = states.get(scope)
        if (!state) return
        state.text = mergeMemoryEdits(previous, text, state.text)
        state.dirty = state.text !== workingText(state.memory)
        state.error = ''
        publish()
        schedule(scope)
      },
      review: async (action, revision) => {
        const scope = 'partner'
        const state = states.get(scope)
        if (!state || state.dirty || state.saving) return
        if (revision !== state.memory.revision) {
          state.error = t(($) => $.partnerMemory.reviewChanged)
          publish()
          return
        }
        state.saving = true
        state.error = ''
        publish()
        try {
          const result = await window.api.partnerMemoryUpdate({
            partnerId,
            scope,
            action,
            revision
          })
          receive(result.snapshot)
          if (result.status === 'conflict') state.error = t(($) => $.partnerMemory.reviewChanged)
        } catch {
          state.error = t(($) => $.partnerMemory.saveError)
        } finally {
          state.saving = false
          publish()
          if (state.dirty && !state.error) {
            if (active) schedule(scope)
            else void save(scope)
          }
        }
      },
      flush: () => {
        states.forEach((_state, scope) => {
          void save(scope)
        })
      },
      retry: () => {
        load()
        states.forEach((state, scope) => {
          state.error = ''
          void save(scope)
        })
      }
    }
    const unsubscribe = window.api.onPartnerMemoryChanged(receive)
    load()
    return () => {
      active = false
      unsubscribe()
      timers.forEach(clearTimeout)
      states.forEach((_state, scope) => {
        void save(scope)
      })
    }
  }, [partnerId])

  return {
    entries,
    enabled,
    error,
    edit: (scope: MemoryScope, text: string, previous: string) =>
      controller.current?.edit(scope, text, previous),
    review: (action: 'accept' | 'reject', revision: number) =>
      controller.current?.review(action, revision),
    flush: () => controller.current?.flush(),
    retry: () => controller.current?.retry()
  }
}
