import { AppSettingsError } from '../../../../shared/appErrors'
import type { AppSettings, KnowledgeIndexSpeed } from '../../../../shared/types'
import {
  isAppLanguage,
  isAppTheme,
  type AppTheme
} from '../../../../shared/appPreferences'
import type { SqliteCore } from '../sqlite/SqliteCore'

const SETTINGS_ROW_ID = 'singleton'
type AppSettingsRow = {
  image_generation_enabled: number
  open_office_diff_in_wps: number
  system_notifications_enabled: number
  keep_screen_on_during_tasks: number
  limit_ai_task_steps: number
  allow_ai_computer_use: number
  knowledge_index_speed: string
  language: string
  theme: string
}
const normalizeIndexSpeed = (value: string | undefined): KnowledgeIndexSpeed =>
  value === 'fast' ? 'fast' : 'slow'

export class AppSettingsStore {
  public constructor(private readonly sqlite: SqliteCore) {}

  public getToolPreferences(): Pick<AppSettings, 'allowAiComputerUse' | 'imageGenerationEnabled'> {
    const row = this.sqlite
      .prepare('SELECT allow_ai_computer_use, image_generation_enabled FROM app_settings WHERE id = ?')
      .get(SETTINGS_ROW_ID) as
      | Pick<AppSettingsRow, 'allow_ai_computer_use' | 'image_generation_enabled'>
      | undefined
    return {
      allowAiComputerUse: row?.allow_ai_computer_use === 1,
      imageGenerationEnabled: row?.image_generation_enabled === 1
    }
  }

  public async get(): Promise<AppSettings> {
    this.sqlite.prepare('INSERT OR IGNORE INTO app_settings (id) VALUES (?)').run(SETTINGS_ROW_ID)
    const row = this.sqlite
      .prepare('SELECT * FROM app_settings WHERE id = ?')
      .get(SETTINGS_ROW_ID) as AppSettingsRow
    const language = isAppLanguage(row.language) ? row.language : 'system'
    if (row.language !== language) {
      this.sqlite
        .prepare('UPDATE app_settings SET language = ? WHERE id = ?')
        .run(language, SETTINGS_ROW_ID)
    }
    const theme: AppTheme = isAppTheme(row.theme) ? row.theme : 'system'
    if (row.theme !== theme) {
      this.sqlite
        .prepare('UPDATE app_settings SET theme = ? WHERE id = ?')
        .run(theme, SETTINGS_ROW_ID)
    }
    return {
      imageGenerationEnabled: row.image_generation_enabled === 1,
      openOfficeDiffInWps: row.open_office_diff_in_wps !== 0,
      systemNotificationsEnabled: row.system_notifications_enabled !== 0,
      keepScreenOnDuringTasks: row.keep_screen_on_during_tasks === 1,
      limitAiTaskSteps: row.limit_ai_task_steps === 1,
      allowAiComputerUse: row.allow_ai_computer_use === 1,
      knowledgeIndexSpeed: normalizeIndexSpeed(row.knowledge_index_speed),
      language,
      theme
    }
  }

  public async save(patch: Partial<AppSettings>): Promise<AppSettings> {
    if (patch.language !== undefined && !isAppLanguage(patch.language))
      throw new AppSettingsError('invalid_language')
    if (patch.theme !== undefined && !isAppTheme(patch.theme))
      throw new AppSettingsError('invalid_theme')
    if (
      patch.knowledgeIndexSpeed !== undefined &&
      !['slow', 'fast'].includes(patch.knowledgeIndexSpeed)
    ) {
      throw new AppSettingsError('invalid_index_speed')
    }
    if (
      patch.systemNotificationsEnabled !== undefined &&
      typeof patch.systemNotificationsEnabled !== 'boolean'
    ) {
      throw new AppSettingsError('invalid_notification_setting')
    }
    if (patch.imageGenerationEnabled !== undefined && typeof patch.imageGenerationEnabled !== 'boolean')
      throw new Error('Invalid image generation preference')
    if (patch.openOfficeDiffInWps !== undefined && typeof patch.openOfficeDiffInWps !== 'boolean')
      throw new Error('Invalid Office diff preference')
    if (patch.keepScreenOnDuringTasks !== undefined && typeof patch.keepScreenOnDuringTasks !== 'boolean')
      throw new Error('Invalid keep-screen-on preference')
    if (patch.limitAiTaskSteps !== undefined && typeof patch.limitAiTaskSteps !== 'boolean')
      throw new Error('Invalid AI task step limit preference')
    if (patch.allowAiComputerUse !== undefined && typeof patch.allowAiComputerUse !== 'boolean')
      throw new Error('Invalid computer use preference')
    await this.get()
    this.sqlite
      .prepare(
        `
      UPDATE app_settings SET
        image_generation_enabled = COALESCE(@imageGeneration, image_generation_enabled),
        open_office_diff_in_wps = COALESCE(@officeDiff, open_office_diff_in_wps),
        system_notifications_enabled = COALESCE(@notifications, system_notifications_enabled),
        keep_screen_on_during_tasks = COALESCE(@keepScreenOn, keep_screen_on_during_tasks),
        limit_ai_task_steps = COALESCE(@limitAiTaskSteps, limit_ai_task_steps),
        allow_ai_computer_use = COALESCE(@computerUse, allow_ai_computer_use),
        knowledge_index_speed = COALESCE(@speed, knowledge_index_speed),
        language = COALESCE(@language, language),
        theme = COALESCE(@theme, theme)
      WHERE id = @id
    `
      )
      .run({
        id: SETTINGS_ROW_ID,
        imageGeneration: patch.imageGenerationEnabled === undefined ? null : Number(patch.imageGenerationEnabled),
        officeDiff:
          patch.openOfficeDiffInWps === undefined ? null : Number(patch.openOfficeDiffInWps),
        notifications:
          patch.systemNotificationsEnabled === undefined
            ? null
            : patch.systemNotificationsEnabled
              ? 1
              : 0,
        keepScreenOn:
          patch.keepScreenOnDuringTasks === undefined ? null : Number(patch.keepScreenOnDuringTasks),
        limitAiTaskSteps:
          patch.limitAiTaskSteps === undefined ? null : Number(patch.limitAiTaskSteps),
        computerUse: patch.allowAiComputerUse === undefined ? null : Number(patch.allowAiComputerUse),
        speed: patch.knowledgeIndexSpeed ?? null,
        language: patch.language ?? null,
        theme: patch.theme ?? null
      })
    return this.get()
  }
}
