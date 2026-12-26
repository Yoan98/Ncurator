import { t } from '../../i18n'
import { Tooltip } from 'antd'
import { HiQuestionMarkCircle } from 'react-icons/hi2'
import type { WorkbenchAiPreference, WorkbenchExecutionPermission, WorkbenchSelectOption } from './types'

function SettingIcon({ value }: { value: WorkbenchAiPreference | WorkbenchExecutionPermission }) {
  const warning = value === 'full_access'
  return (
    <svg
      viewBox="0 0 24 24"
      fill={warning ? 'var(--notion-warning-bg)' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={warning ? 'h-4 w-4 shrink-0 text-[var(--notion-warning)]' : 'h-4 w-4 shrink-0'}
      aria-hidden="true"
    >
      {value === 'default' ? (
        <path d="M10.2 4.6c.65 5.55 2.3 7.2 7.85 7.85-5.55.65-7.2 2.3-7.85 7.85-.65-5.55-2.3-7.2-7.85-7.85 5.55-.65 7.2-2.3 7.85-7.85ZM18.6 2.2v5.6m-2.8-2.8h5.6" />
      ) : value === 'local_sources_relaxed' || value === 'local_sources_strict' ? (
        <>
          <path d="M11.1 2.9a2 2 0 0 1 1.8 0l8 4a.65.65 0 0 1 0 1.2l-8 4a2 2 0 0 1-1.8 0l-8-4a.65.65 0 0 1 0-1.2Z" />
          <path d="m3 12.3 8.1 4.05a2 2 0 0 0 1.8 0l8.1-4.05" />
          <path opacity={value === 'local_sources_strict' ? 1 : 0.23} d="m3 16.7 8.1 4.05a2 2 0 0 0 1.8 0l8.1-4.05" />
        </>
      ) : (
        <>
          <path d="M12 2.7c2.85 1.8 5 2.55 8 3.15v5.35c0 5.15-3.7 8.25-8 10.1-4.3-1.85-8-4.95-8-10.1V5.85c3-.6 5.15-1.35 8-3.15Z" />
          {warning ? <path d="M12 7.8v4.65M12 15.8h.01" /> : <path d="m8.95 11.9 2.12 2.16 4.3-4.44" />}
        </>
      )}
    </svg>
  )
}

export const AI_PREFERENCE_OPTIONS: WorkbenchSelectOption[] = [
  {
    value: 'default',
    label: t(($) => $.workbench.default),
    icon: <SettingIcon value="default" />,
    description: t(($) => $.workbench.aiDecidesHowToProceed),
    trailing: (
      <Tooltip title={t(($) => $.workbench.aiDecidesHowToProceed)}>
        <span
          className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--notion-text-faint)] transition hover:bg-[var(--notion-surface-hover)] hover:text-[var(--notion-text)]"
          aria-label={t(($) => $.workbench.aboutDefaultPreferences)}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <HiQuestionMarkCircle className="h-3.5 w-3.5" />
        </span>
      </Tooltip>
    )
  },
  {
    value: 'local_sources',
    label: t(($) => $.workbench.localSources),
    icon: <SettingIcon value="local_sources_relaxed" />,
    description: t(($) => $.workbench.theSystemManagesTheKnowledgeBaseAndLocalSources),
    children: [
      {
        value: 'local_sources_relaxed',
        label: t(($) => $.workbench.flexible),
        triggerLabel: t(($) => $.workbench.localSources),
        icon: <SettingIcon value="local_sources_relaxed" />,
        description: t(($) => $.workbench.prioritizeLocalSources),
        trailing: (
          <Tooltip title={t(($) => $.workbench.prioritizeContentFromLocalSources)}>
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--notion-text-faint)] transition hover:bg-[var(--notion-surface-hover)] hover:text-[var(--notion-text)]"
              aria-label={t(($) => $.workbench.aboutFlexibleLocalSourceMode)}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <HiQuestionMarkCircle className="h-3.5 w-3.5" />
            </span>
          </Tooltip>
        )
      },
      {
        value: 'local_sources_strict',
        label: t(($) => $.workbench.strict),
        triggerLabel: t(($) => $.workbench.localSources),
        icon: <SettingIcon value="local_sources_strict" />,
        description: t(($) => $.workbench.aiCanOnlyUseLocalSources),
        trailing: (
          <Tooltip title={t(($) => $.workbench.useOnlyTheContentOfLocalSourcesToPerform)}>
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--notion-text-faint)] transition hover:bg-[var(--notion-surface-hover)] hover:text-[var(--notion-text)]"
              aria-label={t(($) => $.workbench.aboutStrictLocalSourceMode)}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <HiQuestionMarkCircle className="h-3.5 w-3.5" />
            </span>
          </Tooltip>
        )
      }
    ]
  }
]

export const EXECUTION_PERMISSION_OPTIONS: WorkbenchSelectOption[] = [
  {
    value: 'review',
    label: t(($) => $.workbench.review),
    icon: <SettingIcon value="review" />,
    description: t(($) => $.workbench.potentiallyRiskyOperationsRequireYourApproval)
  },
  {
    value: 'full_access',
    label: t(($) => $.workbench.fullAccess),
    icon: <SettingIcon value="full_access" />,
    description: t(($) => $.workbench.operateYourComputerWithoutRestrictions),
    labelClassName: '!text-[var(--notion-warning)]',
    descriptionClassName: '!text-[var(--notion-warning)]'
  }
]
