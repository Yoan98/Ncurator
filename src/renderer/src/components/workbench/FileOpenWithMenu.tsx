import { t } from '../../i18n'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Menu, Popover, type MenuProps } from 'antd'
import {
  HiArrowLeft,
  HiArrowTopRightOnSquare,
  HiCheck,
  HiChevronRight,
  HiComputerDesktop
} from 'react-icons/hi2'
import type { OpenWithApplication } from '../../../../shared/types'
import { workbenchSelectors } from '../../testing/selectors'

type Props = {
  children: ReactElement
  applications: OpenWithApplication[]
  preferredApplicationId?: string
  loading: boolean
  error: string | null
  onLoad: () => void
  onOpen: (application: OpenWithApplication) => void
  /** Opens the file through the operating system without a named application. */
  onOpenSystemDefault: () => void
  onSetPreferred: (id: string | null) => Promise<boolean>
  onReveal: () => void
}

export default function FileOpenWithMenu({
  children,
  applications,
  preferredApplicationId,
  loading,
  error,
  onLoad,
  onOpen,
  onOpenSystemDefault,
  onSetPreferred,
  onReveal
}: Props): ReactElement {
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  const [saving, setSaving] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) popup.current?.querySelector<HTMLElement>('[role="menu"]')?.focus()
  }, [open, settings])
  const applicationItems: MenuProps['items'] = applications.map((application) => ({
    key: application.id,
    disabled: saving,
    icon: application.iconDataUrl ? (
      <img src={application.iconDataUrl} alt="" className="h-4 w-4 shrink-0 object-contain" />
    ) : (
      <HiArrowTopRightOnSquare className="h-4 w-4" />
    ),
    label: (
      <span
        className="flex min-w-0 items-center gap-3"
        data-testid={`${workbenchSelectors.openWithApplicationPrefix}-${application.id}`}
      >
        <span className="min-w-0 flex-1 truncate">{application.name}</span>
        {settings
          ? preferredApplicationId === application.id && (
              <HiCheck
                aria-label={t(($) => $.workbench.selected)}
                className="h-4 w-4 shrink-0 text-[var(--notion-text-soft)]"
              />
            )
          : application.isDefault && (
              <span className="shrink-0 text-[11px] text-[var(--notion-text-faint)]">
                {t(($) => $.workbench.default)}
              </span>
            )}
      </span>
    )
  }))
  const applicationGroup: MenuProps['items'] = [
    {
      type: 'group',
      className: 'open-with-applications',
      children: applications.length
        ? applicationItems
        : [
            {
              key: 'empty',
              disabled: true,
              label: loading
                ? t(($) => $.workbench.loadingAvailableApps)
                : error
                  ? t(($) => $.workbench.couldNotLoadAvailableApplications)
                  : t(($) => $.workbench.noAvailableApps)
            }
          ]
    }
  ]
  const items: MenuProps['items'] = settings
    ? [
        {
          key: 'system',
          disabled: saving,
          icon: <HiComputerDesktop className="h-4 w-4" />,
          label: (
            <span className="flex items-center justify-between gap-3">
              {t(($) => $.workbench.useSystemDefault)}
              {!preferredApplicationId && (
                <HiCheck
                  aria-label={t(($) => $.workbench.selected)}
                  className="h-4 w-4 text-[var(--notion-text-soft)]"
                />
              )}
            </span>
          )
        },
        { type: 'divider' },
        ...applicationGroup
      ]
    : [
        ...applicationGroup,
        ...(applications.length || loading || settings
          ? []
          : [
              {
                key: 'open-system-default',
                icon: <HiArrowTopRightOnSquare className="h-4 w-4" />,
                label: t(($) => $.workbench.openWithSystemDefaultAction)
              }
            ]),
        { type: 'divider' },
        {
          key: 'settings',
          disabled: !applications.length,
          label: (
            <span className="flex items-center justify-between gap-3">
              {t(($) => $.workbench.defaultApp)}
              <HiChevronRight className="h-3.5 w-3.5 text-[var(--notion-text-faint)]" />
            </span>
          )
        },
        { key: 'reveal', label: t(($) => $.workbench.showInFolder) }
      ]
  const choose: MenuProps['onClick'] = async ({ key }) => {
    if (saving) return
    if (settings) {
      setSaving(true)
      try {
        if (await onSetPreferred(key === 'system' ? null : key)) setSettings(false)
      } finally {
        setSaving(false)
      }
    } else if (key === 'settings') setSettings(true)
    else {
      setOpen(false)
      if (key === 'reveal') onReveal()
      else if (key === 'open-system-default') onOpenSystemDefault()
      else {
        const application = applications.find((item) => item.id === key)
        if (application) onOpen(application)
      }
    }
  }
  return (
    <Popover
      open={open}
      trigger={['click']}
      placement="bottomRight"
      rootClassName="workbench-open-with-menu"
      arrow={false}
      overlayInnerStyle={{ padding: 0, boxShadow: 'none', background: 'transparent' }}
      afterOpenChange={(visible) => {
        if (visible) popup.current?.querySelector<HTMLElement>('[role="menu"]')?.focus()
      }}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setSettings(false)
          if (!applications.length && !loading) onLoad()
        }
      }}
      content={
        <div
          ref={popup}
          className="open-with-popup"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              event.preventDefault()
              if (settings) setSettings(false)
              else setOpen(false)
            }
          }}
        >
          {settings && (
            <button
              type="button"
              className="open-with-back"
              onClick={() => setSettings(false)}
              aria-label={t(($) => $.workbench.backToAppList)}
            >
              <HiArrowLeft className="h-4 w-4" />
              {t(($) => $.workbench.defaultApplication)}
            </button>
          )}
          <Menu
            key={settings ? 'settings' : 'open'}
            mode="vertical"
            selectable={false}
            defaultActiveFirst
            items={items}
            onClick={choose}
          />
        </div>
      }
    >
      {children}
    </Popover>
  )
}
