export type ScheduledTaskListItemOutput = {
  id: string
  name: string
  description: string
  scheduleType: 'daily' | 'weekly'
  timeOfDay: string
  weekday: number | null
  enabled: boolean
}
