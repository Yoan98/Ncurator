import { t } from '../../i18n'
import React from 'react'
import { Button, Tooltip } from 'antd'
import { HiOutlineQuestionMarkCircle } from 'react-icons/hi2'
import { LuRabbit, LuTurtle } from 'react-icons/lu'
import type { KnowledgeIndexSpeed } from '../../../../shared/types'
import { importSelectors } from '../../testing/selectors'

const SPEED_HELP = (
  <div className="w-[260px] text-[12px] leading-5 text-[var(--notion-text-soft)]">
    <div>
      <span className="font-medium text-[var(--notion-text)]">{t(($) => $.settings.slow)}</span>
      {t(($) => $.settings.usesFewerComputerResourcesToIndexFilesTakingMore)}
    </div>
    <div className="mt-2">
      <span className="font-medium text-[var(--notion-text)]">{t(($) => $.settings.fast)}</span>
      {t(($) => $.settings.usesMoreComputerResourcesToFinishIndexingFaster)}
    </div>
  </div>
)

export type IndexSpeedSettings = {
  current?: KnowledgeIndexSpeed
  saving: boolean
  update: (speed: KnowledgeIndexSpeed) => Promise<void>
}

export const KnowledgeIndexSpeedControl: React.FC<{
  speed: IndexSpeedSettings
  prepareRunning: boolean
}> = ({ speed, prepareRunning }) => {
  const locked = !speed.current || speed.saving || prepareRunning
  const current = speed.current || 'slow'

  return (
    <div className="mt-3">
      <div className="nc-workspace-heading">
        {t(($) => $.settings.indexingSpeed)}
        <Tooltip title={SPEED_HELP}>
          <button
            type="button"
            className="inline-flex items-center text-[var(--notion-text-faint)] transition-colors hover:text-[var(--notion-text)]"
            aria-label={t(($) => $.settings.aboutIndexingSpeed)}
            data-testid={importSelectors.workspaceIndexSpeedHelp}
          >
            <HiOutlineQuestionMarkCircle className="h-4 w-4 cursor-help" />
          </button>
        </Tooltip>
      </div>
      <div className="mt-3 flex overflow-hidden rounded-[6px] border border-[var(--notion-line)]">
        <Button
          size="small"
          type={current === 'slow' ? 'primary' : 'text'}
          icon={<LuTurtle className="h-3.5 w-3.5" />}
          onClick={() => void speed.update('slow')}
          disabled={locked}
          className="!h-7 flex-1 !rounded-none"
          data-testid={importSelectors.workspaceIndexSpeedSlow}
        >
          {t(($) => $.settings.slow2)}
        </Button>
        <Button
          size="small"
          type={current === 'fast' ? 'primary' : 'text'}
          icon={<LuRabbit className="h-3.5 w-3.5" />}
          onClick={() => void speed.update('fast')}
          disabled={locked}
          className="!h-7 flex-1 !rounded-none"
          data-testid={importSelectors.workspaceIndexSpeedFast}
        >
          {t(($) => $.settings.fast2)}
        </Button>
      </div>
    </div>
  )
}
