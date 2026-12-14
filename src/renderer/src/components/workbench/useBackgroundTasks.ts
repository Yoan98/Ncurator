import { useEffect, useState } from 'react'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'

export const useBackgroundTasks = (partnerId: string | null) => {
  const [snapshot, setSnapshot] = useState<{ partnerId: string; tasks: BackgroundTask[] }>()
  useEffect(() => {
    if (!partnerId) return
    let disposed = false
    const received = new Set<string>()
    const streams = new Map<string, BackgroundTask['stream']>()
    const withStream = (task: BackgroundTask): BackgroundTask =>
      task.status === 'running' && streams.has(task.id)
        ? { ...task, stream: streams.get(task.id) }
        : task
    const unsubscribe = window.api.onAiRunEvent((event) => {
      if (event.type === 'background_task_stream' && event.partnerId === partnerId) {
        streams.set(event.taskId, event.stream)
        setSnapshot((previous) =>
          previous?.partnerId === partnerId
            ? {
                partnerId,
                tasks: previous.tasks.map((task) =>
                  task.id === event.taskId ? withStream(task) : task
                )
              }
            : previous
        )
        return
      }
      if (event.type !== 'background_task_updated' || event.task.partnerId !== partnerId) return
      streams.delete(event.task.id)
      received.add(event.task.id)
      setSnapshot((previous) => ({
        partnerId,
        tasks: [
          ...(previous?.partnerId === partnerId
            ? previous.tasks.filter((task) => task.id !== event.task.id)
            : []),
          event.task
        ]
      }))
    })
    void window.api
      .backgroundTaskList(partnerId)
      .then((tasks) => {
        if (disposed) return
        setSnapshot((previous) => ({
          partnerId,
          tasks: [
            ...tasks.filter((task) => !received.has(task.id)).map(withStream),
            ...(previous?.partnerId === partnerId
              ? previous.tasks.filter((task) => received.has(task.id))
              : [])
          ]
        }))
      })
      .catch((error) => console.error('[BACKGROUND-TASKS]', error))
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [partnerId])
  return snapshot?.partnerId === partnerId ? snapshot?.tasks || [] : []
}
