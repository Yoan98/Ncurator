import { useState } from 'react'
import { App, Input } from 'antd'
import {
  PARTNER_AVATAR_SHAPES,
  PARTNER_AVATAR_COLORS,
  type Partner,
  type PartnerListItem,
  type PartnerAvatarColor,
  type PartnerAvatarShape
} from '../../../../shared/types'
import { t } from '../../i18n'
import { workbenchSelectors } from '../../testing/selectors'
import PartnerAvatar from './PartnerAvatar'
import { profiles } from './partnerProfiles'
import PartnerSkillPicker from '../userSkills/PartnerSkillPicker'
import PartnerMemoryConfig from '../partnerMemory/PartnerMemoryConfig'
import { usePartnerMemoryConfig } from '../partnerMemory/usePartnerMemoryConfig'
import { usePartnerSkillDraft } from '../userSkills/usePartnerSkillDraft'
import { skillError } from '../userSkills/skillErrors'
import ConfigurationDrawer from './ConfigurationDrawer'
import ConfigurationFieldLabel from './ConfigurationFieldLabel'
import { partnerColors } from './partnerColors'

export default function PartnerEditor({
  partner,
  onClose,
  onError,
  onSaved
}: {
  partner?: PartnerListItem
  onClose: () => void
  onError: (message: string) => void
  onSaved: (value: Partner) => Promise<void>
}) {
  const { message } = App.useApp()
  const [name, setName] = useState(partner?.name ?? '')
  const [selectedShape, setShape] = useState<PartnerAvatarShape>(partner?.avatar_shape ?? 'circle')
  const [selectedColor, setColor] = useState<PartnerAvatarColor>(partner?.avatar_color ?? 'blue')
  const [busy, setBusy] = useState(false)
  const skills = usePartnerSkillDraft(true, partner?.id ?? null)
  const memory = usePartnerMemoryConfig(true, partner?.id ?? null)
  const unavailable = skills.loading || !!skills.error || memory.loading || !!memory.error

  async function save() {
    if (!name.trim()) {
      message.warning(t(($) => $.workbench.enterAPartnerName))
      return
    }
    if (busy || unavailable) return
    const values = {
      name: name.trim(),
      avatar_shape: selectedShape,
      avatar_color: selectedColor,
      skillNames: skills.names,
      memoryEnabled: memory.enabled
    }
    const fallback = partner
      ? t(($) => $.workbench.couldNotSaveThePartner)
      : t(($) => $.workbench.couldNotCreateThePartner)
    setBusy(true)
    try {
      const response = partner
        ? await window.api.partnerUpdate({ ...values, id: partner.id })
        : await window.api.partnerCreate(values)
      if (!response.success || !response.partner) {
        onError(skillError(response.error || fallback))
        return
      }
      await onSaved(response.partner)
    } catch (error) {
      onError(error instanceof Error ? error.message : fallback)
    } finally {
      setBusy(false)
    }
  }

  return (
    <ConfigurationDrawer
      open
      title={partner ? t(($) => $.workbench.editPartner) : t(($) => $.workbench.createPartner)}
      saveText={partner ? t(($) => $.common.save) : t(($) => $.workbench.create)}
      busy={busy}
      disabled={unavailable || !name.trim()}
      dirty={
        memory.dirty ||
        skills.dirty ||
        name !== (partner?.name ?? '') ||
        selectedShape !== (partner?.avatar_shape ?? 'circle') ||
        selectedColor !== (partner?.avatar_color ?? 'blue')
      }
      onSave={() => void save()}
      onClose={onClose}
      testId={workbenchSelectors.createPartnerModal}
    >
      <div className="space-y-5">
        <label className="flex flex-col gap-1.5">
          <ConfigurationFieldLabel required>{t(($) => $.workbench.name2)}</ConfigurationFieldLabel>
          <Input
            className="nc-document-title"
            aria-label={t(($) => $.workbench.name2)}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t(($) => $.workbench.giveThisPartnerAName)}
            maxLength={40}
            onPressEnter={() => void save()}
            data-testid={workbenchSelectors.createPartnerNameInput}
          />
        </label>
        <div className="flex items-center gap-3">
          <PartnerAvatar
            shape={selectedShape}
            color={selectedColor}
            size={48}
            title={name || t(($) => $.workbench.partnerPreview)}
            animationSeed={`preview-${selectedShape}-${selectedColor}`}
            animated
          />
          <div className="text-[13px] text-[var(--notion-text-soft)]">
            {t(($) => $.workbench.avatarPreview)}
          </div>
        </div>
        <div>
          <div className="mb-1.5">
            <ConfigurationFieldLabel>{t(($) => $.workbench.shape)}</ConfigurationFieldLabel>
          </div>
          <div className="flex flex-wrap gap-2">
            {PARTNER_AVATAR_SHAPES.map((shape) => (
              <button
                key={shape}
                type="button"
                className={`overflow-visible rounded-full p-0.5 ${
                  selectedShape === shape ? 'ring-2 ring-[var(--notion-accent)]' : ''
                }`}
                onClick={() => setShape(shape)}
                aria-label={profiles[shape].name}
                title={profiles[shape].name}
              >
                <PartnerAvatar
                  shape={shape}
                  color={selectedColor}
                  size={28}
                  animationSeed={`picker-${shape}`}
                  animated
                />
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1.5">
            <ConfigurationFieldLabel>{t(($) => $.workbench.color)}</ConfigurationFieldLabel>
          </div>
          <div className="flex flex-wrap gap-2">
            {PARTNER_AVATAR_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`h-6 w-6 rounded-full ${
                  selectedColor === color ? 'ring-2 ring-[var(--notion-accent)] ring-offset-2' : ''
                }`}
                style={{ backgroundColor: partnerColors[color] }}
                onClick={() => setColor(color)}
                aria-label={color}
              />
            ))}
          </div>
        </div>
        <PartnerMemoryConfig draft={memory} disabled={busy} />
        <PartnerSkillPicker draft={skills} disabled={busy} />
      </div>
    </ConfigurationDrawer>
  )
}
