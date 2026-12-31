import { normalizeUserFacingError } from '../../utils/userFacingError'
import React, { useEffect, useState } from 'react'
import { Switch, message } from 'antd'
import { useTranslation } from 'react-i18next'
import { appSettingsErrorText } from '../../i18n'
import { LuFolderOpen } from 'react-icons/lu'
import type { AppSettings } from '../../../../shared/types'
import { settingsSelectors } from '../../testing/selectors'
import PartnerCacheCleanupModal from './PartnerCacheCleanupModal'
import SettingsGroup, { SettingsRow } from './SettingsGroup'
import SettingsChoiceCards, { type SettingsChoiceOption } from './SettingsChoiceCards'
import {
  LanguagePreviewChinese,
  LanguagePreviewEnglish,
  LanguagePreviewSystem,
  ThemePreviewDark,
  ThemePreviewLight,
  ThemePreviewSystem
} from './SettingsChoicePreviews'
import { useAppearance } from '../../contexts/AppearanceContext'

/* Restore these imports, getRendererRuntime, and the settings row below to re-enable model image generation.
import type { ImagePriceRange } from '../../../../shared/managedModels'
import { useDesktopAccount } from '../../contexts/DesktopAccountContext'
import { getRendererRuntime } from '../../i18n'

function ImageGenerationPreference({ enabled, disabled, onChange }: {
  enabled: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  const { t } = useTranslation()
  const { snapshot } = useDesktopAccount()
  const userNo = snapshot.status === 'signed_in' ? snapshot.userNo : undefined
  const [quote, setQuote] = useState<{ userNo: string; range: ImagePriceRange | null }>()
  useEffect(() => {
    setQuote(undefined)
    if (!userNo) return
    let active = true
    void window.api.imagePriceRangeGet().catch(() => null).then(range => {
      if (active) setQuote({ userNo, range })
    })
    return () => { active = false }
  }, [userNo])

  let description: string = t(($) => $.settings.imagePriceUnavailable)
  if (userNo && quote?.userNo === userNo && quote.range) {
    const { min, max } = quote.range
    description = t(($) => $.settings.imageOutputPrice, { price: min === max ? `¥${min}` : `¥${min}–¥${max}` })
  } else if (snapshot.status === 'restoring' || (userNo && quote?.userNo !== userNo)) {
    description = t(($) => $.common.loading)
  } else if (['signed_out', 'expired', 'authorizing'].includes(snapshot.status)) {
    description = t(($) => $.settings.imagePriceSignIn)
  }
  const title = t(($) => $.settings.allowImageGeneration)
  return (
    <SettingsRow title={title} description={description}>
      <Switch checked={enabled} disabled={disabled} onChange={onChange}
        data-testid={settingsSelectors.imageGenerationSwitch} aria-label={title} />
    </SettingsRow>
  )
}

*/

const GeneralSettingsPanel: React.FC = () => {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [openingLogDirectory, setOpeningLogDirectory] = useState(false)
  const [cacheCleanupOpen, setCacheCleanupOpen] = useState(false)
  const appearance = useAppearance()

  useEffect(() => {
    void window.api
      .appSettingsGet()
      .then(setSettings)
      .catch(() => message.error(t(($) => $.settings.couldNotLoadNotificationSettings)))
  }, [t])

  const updateNotifications = async (enabled: boolean): Promise<void> => {
    if (!settings || saving) return
    const previous = settings
    const next = { ...settings, systemNotificationsEnabled: enabled }
    setSettings(next)
    setSaving(true)
    try {
      const response = await window.api.appSettingsSave({ systemNotificationsEnabled: enabled })
      if (!response.success)
        throw new Error(
          normalizeUserFacingError(response.error, '') || t(($) => $.common.couldNotSave)
        )
      setSettings(response.settings || next)
    } catch (error) {
      setSettings(previous)
      message.error(
        error instanceof Error
          ? normalizeUserFacingError(error.message)
          : t(($) => $.settings.couldNotSaveNotificationSettings)
      )
    } finally {
      setSaving(false)
    }
  }

  const updatePreference = async (patch: Partial<AppSettings>): Promise<void> => {
    if (!settings || saving) return
    setSaving(true)
    try {
      const response = await window.api.appSettingsSave(patch)
      if (!response.success || !response.settings)
        throw new Error(
          response.errorCode
            ? appSettingsErrorText(response.errorCode)
            : normalizeUserFacingError(response.error, '') || t(($) => $.preferences.saveFailed)
        )
      setSettings(response.settings)
      if (patch.language) message.info(t(($) => $.preferences.restartRequired))
    } catch (error) {
      message.error(
        error instanceof Error
          ? normalizeUserFacingError(error.message)
          : t(($) => $.preferences.saveFailed)
      )
    } finally {
      setSaving(false)
    }
  }

  const openErrorLogDirectory = async (): Promise<void> => {
    if (openingLogDirectory) return
    setOpeningLogDirectory(true)
    try {
      const response = await window.api.errorLogOpenDirectory()
      if (!response.success)
        throw new Error(
          normalizeUserFacingError(response.error, '') ||
            t(($) => $.settings.couldNotOpenTheLogDirectory)
        )
    } catch (error) {
      message.error(
        error instanceof Error
          ? normalizeUserFacingError(error.message)
          : t(($) => $.settings.couldNotOpenTheLogDirectory)
      )
    } finally {
      setOpeningLogDirectory(false)
    }
  }

  const themeOptions: SettingsChoiceOption<AppSettings['theme']>[] = [
    {
      value: 'system',
      label: t(($) => $.preferences.system),
      preview: <ThemePreviewSystem />
    },
    {
      value: 'light',
      label: t(($) => $.preferences.themeLight),
      preview: <ThemePreviewLight />
    },
    {
      value: 'dark',
      label: t(($) => $.preferences.themeDark),
      preview: <ThemePreviewDark />
    }
  ]

  // 说明文案跟着选中项走：用户不必再从三句里猜「现在这句是在说哪个选项」。
  const themeDescription =
    (settings?.theme ?? 'system') === 'light'
      ? t(($) => $.preferences.themeDescriptionLight)
      : (settings?.theme ?? 'system') === 'dark'
        ? t(($) => $.preferences.themeDescriptionDark)
        : t(($) => $.preferences.themeDescriptionSystem)

  const languageOptions: SettingsChoiceOption<AppSettings['language']>[] = [
    {
      value: 'system',
      label: t(($) => $.preferences.system),
      preview: <LanguagePreviewSystem />
    },
    {
      value: 'zh-CN',
      label: t(($) => $.preferences.simplifiedChinese),
      preview: <LanguagePreviewChinese />
    },
    {
      value: 'en',
      label: t(($) => $.preferences.english),
      preview: <LanguagePreviewEnglish />
    }
  ]

  return (
    <section
      className="nc-settings-general nc-settings-scroll h-full overflow-y-auto"
      data-testid={settingsSelectors.generalPanel}
      aria-label={t(($) => $.settings.generalSettings)}
    >
      <SettingsGroup title={t(($) => $.settings.visualStyle)}>
        <SettingsRow title={t(($) => $.preferences.theme)} description={themeDescription}>
          <SettingsChoiceCards
            label={t(($) => $.preferences.theme)}
            value={settings?.theme ?? 'system'}
            disabled={!settings || saving}
            testIdPrefix="settings-theme"
            options={themeOptions}
            onChange={(theme) => {
              appearance.setPreference(theme)
              void updatePreference({ theme })
            }}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t(($) => $.settings.applicationPreferences)}>
        <SettingsRow
          title={t(($) => $.preferences.language)}
          description={t(($) => $.preferences.languageDescription)}
        >
          <SettingsChoiceCards
            label={t(($) => $.preferences.language)}
            value={settings?.language ?? 'system'}
            disabled={!settings || saving}
            testIdPrefix="settings-language"
            options={languageOptions}
            onChange={(language) => void updatePreference({ language })}
          />
        </SettingsRow>
        <SettingsRow
          title={t(($) => $.settings.aiTaskNotifications)}
          description={t(($) => $.settings.sendDesktopNotificationsWhenAiTasksSucceedFailOr)}
        >
          <Switch
            checked={settings?.systemNotificationsEnabled ?? true}
            loading={!settings || saving}
            onChange={(enabled) => void updateNotifications(enabled)}
            data-testid={settingsSelectors.systemNotificationsSwitch}
            aria-label={t(($) => $.settings.aiTaskNotifications)}
          />
        </SettingsRow>
        <SettingsRow
          title={t(($) => $.settings.keepScreenOnDuringTasks)}
          description={t(($) => $.settings.keepScreenOnDescription)}
        >
          <Switch
            checked={settings?.keepScreenOnDuringTasks ?? false}
            disabled={!settings || saving}
            onChange={(enabled) => void updatePreference({ keepScreenOnDuringTasks: enabled })}
            data-testid={settingsSelectors.keepScreenOnSwitch}
            aria-label={t(($) => $.settings.keepScreenOnDuringTasks)}
          />
        </SettingsRow>
        <SettingsRow
          title={t(($) => $.settings.limitAiTaskSteps)}
          description={t(($) => $.settings.limitAiTaskStepsDescription)}
        >
          <Switch
            checked={settings?.limitAiTaskSteps ?? false}
            disabled={!settings || saving}
            onChange={(enabled) => void updatePreference({ limitAiTaskSteps: enabled })}
            data-testid={settingsSelectors.limitAiTaskStepsSwitch}
            aria-label={t(($) => $.settings.limitAiTaskSteps)}
          />
        </SettingsRow>
        <SettingsRow
          title={t(($) => $.settings.allowAiComputerUse)}
          description={t(($) => $.settings.computerUseDescription)}
        >
          <Switch
            checked={settings?.allowAiComputerUse ?? false}
            disabled={!settings || saving}
            onChange={(enabled) => void updatePreference({ allowAiComputerUse: enabled })}
            data-testid={settingsSelectors.computerUseSwitch}
            aria-label={t(($) => $.settings.allowAiComputerUse)}
          />
        </SettingsRow>
        <SettingsRow
          title={t(($) => $.editors.officeDiffWps)}
          description={t(($) => $.editors.officeDiffWpsDescription)}
        >
          <Switch
            checked={settings?.openOfficeDiffInWps ?? false}
            disabled={!settings || saving}
            data-testid="settings-office-diff-wps"
            aria-label={t(($) => $.editors.officeDiffWps)}
            onChange={(enabled) => void updatePreference({ openOfficeDiffInWps: enabled })}
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t(($) => $.settings.dataAndDiagnostics)}>
        <SettingsRow
          title={t(($) => $.settings.errorLog)}
          description={t(($) => $.settings.runtimeAndIndexingErrorsAreLoggedLocallyShareApp)}
        >
          <button
            type="button"
            className="nc-no-drag nc-settings-action"
            onClick={() => void openErrorLogDirectory()}
            disabled={openingLogDirectory}
            data-testid={settingsSelectors.errorLogOpenDirectoryButton}
            aria-label={t(($) => $.settings.openErrorLogDirectory)}
            title={t(($) => $.settings.openErrorLogDirectory)}
          >
            <LuFolderOpen aria-hidden className="h-4 w-4" />
            <span>{t(($) => $.settings.open)}</span>
          </button>
        </SettingsRow>
        <SettingsRow
          title={t(($) => $.settings.partnerCache)}
          description={t(($) => $.settings.freeDiskSpaceByPartnerContentTypeAndDate)}
        >
          <button
            type="button"
            data-testid={settingsSelectors.cacheCleanupOpen}
            onClick={() => setCacheCleanupOpen(true)}
            className="nc-no-drag nc-settings-action"
          >
            {t(($) => $.settings.manageCache)}
          </button>
        </SettingsRow>
      </SettingsGroup>
      <PartnerCacheCleanupModal
        open={cacheCleanupOpen}
        onClose={() => setCacheCleanupOpen(false)}
      />
    </section>
  )
}

export default GeneralSettingsPanel
