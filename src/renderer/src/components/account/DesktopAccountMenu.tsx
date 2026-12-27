import { Dropdown, type MenuProps, App } from 'antd'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  HiOutlineArrowLeftOnRectangle,
  HiOutlineArrowUpRight,
  HiOutlineChartBar,
  HiOutlineGift,
  HiOutlineChevronUp,
  HiOutlineCog6Tooth,
  HiOutlinePlusCircle,
  HiOutlineQuestionMarkCircle,
  HiOutlineUserPlus,
  HiOutlineWallet
} from 'react-icons/hi2'
import { useDesktopAccount } from '../../contexts/DesktopAccountContext'
import { getContactUrl, t } from '../../i18n'
import { exactWalletAmount, walletAmount } from './walletAmount'
import { useAppUpdate } from '../../contexts/AppUpdateContext'
import { workbenchSelectors } from '../../testing/selectors'
import { DesktopAccountAvatar } from './DesktopAccountAvatar'

export function DesktopAccountMenu({ onSettings }: { onSettings?: () => void }) {
  const { snapshot, run, openAccountPage } = useDesktopAccount()
  const { snapshot: update } = useAppUpdate()
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [open, setOpen] = useState(false)
  const [startingLogin, setStartingLogin] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (snapshot.status === 'unsupported') return null

  const signedIn = snapshot.status === 'signed_in'
  const waiting = snapshot.status === 'authorizing'
  const restoring = snapshot.status === 'restoring'
  const offline = snapshot.status === 'unavailable' && !!snapshot.userNo
  const logoutIncomplete = snapshot.status === 'logout_incomplete'
  const identity = signedIn ? snapshot.maskedPhone || snapshot.maskedEmail || snapshot.userNo : t(($) => $.account.title)
  const wallet = signedIn ? snapshot.wallet : undefined
  const balanceStatus = !signedIn
    ? undefined
    : snapshot.walletStale
      ? t(($) => $.account.balanceStale)
      : wallet?.settlementPending
        ? t(($) => $.account.settlementPending)
        : undefined
  const balanceTitle = wallet && [
    exactWalletAmount(wallet.available) + ' CNY',
    wallet.usageFrozenByType && wallet.usageFrozenByType.chat !== '0' &&
      t(($) => $.account.chatReserved) + ' ' + exactWalletAmount(wallet.usageFrozenByType.chat) + ' CNY',
    wallet.usageFrozenByType && wallet.usageFrozenByType.image !== '0' &&
      t(($) => $.account.imageReserved) + ' ' + exactWalletAmount(wallet.usageFrozenByType.image) + ' CNY'
  ].filter(Boolean).join('\n')
  const logOut = () =>
    void run('logout')
      .then((value) => {
        if (value.status === 'logout_incomplete') message.error(t(($) => $.account.logoutRetry))
      })
      .catch(() => message.error(t(($) => $.account.logoutRetry)))
  async function startLogin() {
    if (startingLogin) return
    setStartingLogin(true)
    trigger.current?.focus()
    try {
      const result = await run(offline ? 'restore' : 'begin')
      if (result.status === 'unavailable') message.error(t(($) => $.account.error))
      if (result.status === 'storage_unavailable') message.error(t(($) => $.account.storage))
    } catch {
      message.error(t(($) => $.account.error))
    } finally {
      setStartingLogin(false)
    }
  }
  const showOpenWebsiteError = () => message.error(t(($) => $.account.openWebsiteError))
  const openPage = (page: 'overview' | 'recharge' | 'billing' | 'invite') =>
    void openAccountPage(page).catch(showOpenWebsiteError)
  const externalLabel = (label: string) => (
    <span className="nc-account-menu-label">
      {label}
      <HiOutlineArrowUpRight aria-hidden="true" />
    </span>
  )
  const avatar = (
    <DesktopAccountAvatar
      signedIn={signedIn}
      maskedEmail={signedIn && !snapshot.maskedPhone ? snapshot.maskedEmail : undefined}
    />
  )
  const loginLabel = restoring
    ? t(($) => $.account.restore)
    : waiting
      ? t(($) => $.account.wait)
      : t(($) => $.account.login)
  const loginOffer =
    snapshot.status === 'signed_out' || snapshot.status === 'expired'
      ? t(($) => $.account.loginOffer)
      : undefined
  const items: MenuProps['items'] = [
    ...(signedIn
      ? [
          {
            type: 'group' as const,
            label: (
              <div className="flex min-w-0 items-center gap-2 px-1 py-1">
                {avatar}
                <div className="min-w-0">
                  <div className="break-all text-[var(--notion-text)]">{identity}</div>
                  <div className="text-xs text-[var(--notion-blue)]">{t(($) => $.account.signedIn)}</div>
                </div>
              </div>
            )
          },
          { type: 'divider' as const },
          {
            key: 'balance',
            icon: <HiOutlineWallet />,
            label: (
              <span className="flex justify-between gap-3">
                {t(($) => $.account.balance)}
                <span className="ml-auto flex items-center gap-2 tabular-nums">
                  <span
                    data-testid="desktop-account-available"
                    title={balanceTitle}
                  >
                    {wallet ? walletAmount(wallet.available) : '—'}
                  </span>
                  <HiOutlineArrowUpRight aria-hidden="true" className="text-[var(--notion-text-faint)]" />
                </span>
              </span>
            ),
            onClick: () => openPage('overview')
          },
          {
            key: 'invite',
            icon: <HiOutlineUserPlus />,
            label: (
              <span className="nc-account-menu-label">
                {t(($) => $.account.invite)}
                <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--notion-blue-bg)] px-2 py-0.5 text-[11px] leading-4 font-medium text-[var(--notion-blue)]">
                  <HiOutlineGift size={13} aria-hidden />
                  {t(($) => $.account.inviteReward)}
                </span>
                <HiOutlineArrowUpRight aria-hidden />
              </span>
            ),
            onClick: () => openPage('invite')
          },
          {
            key: 'recharge',
            icon: <HiOutlinePlusCircle />,
            label: externalLabel(t(($) => $.account.recharge)),
            onClick: () => openPage('recharge')
          },
          {
            key: 'billing',
            icon: <HiOutlineChartBar />,
            label: externalLabel(t(($) => $.account.billing)),
            onClick: () => openPage('billing')
          }
        ]
      : [
          {
            key: 'login',
            disabled: restoring || startingLogin,
            ...(loginOffer && { 'aria-label': loginLabel, 'aria-description': loginOffer }),
            label: (
              <span className="nc-account-menu-label">
                <span
                  className={`flex min-w-0 gap-2 font-medium ${loginOffer ? 'items-start' : 'items-center'}`}
                >
                  {avatar}
                  <span className="flex min-w-0 flex-col items-start gap-0.5 leading-[18px]">
                    <span>
                      {logoutIncomplete
                        ? t(($) => $.account.logout)
                        : offline
                          ? t(($) => $.account.retry)
                          : loginLabel}
                    </span>
                    {waiting && <span className="sr-only">{t(($) => $.account.reopen)}</span>}
                    {loginOffer && (
                      <span className="inline-flex max-w-full gap-1 rounded-[5px] bg-[var(--notion-yellow-bg)] px-1.5 py-px text-[11px] font-medium leading-4 text-[var(--model-offer-text)]">
                        <span aria-hidden="true" className="shrink-0">
                          🎁
                        </span>
                        <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
                          {loginOffer}
                        </span>
                      </span>
                    )}
                  </span>
                </span>
                {!restoring && !offline && !logoutIncomplete && (
                  <HiOutlineArrowUpRight aria-hidden="true" />
                )}
              </span>
            ),
            onClick: logoutIncomplete ? logOut : () => void startLogin()
          }
        ]),
    ...(waiting
      ? [
          {
            key: 'cancel-login',
            label: t(($) => $.account.cancel),
            onClick: () => {
              void run('cancel').catch(() => message.error(t(($) => $.account.error)))
            }
          }
        ]
      : []),
    { type: 'divider' },
    {
      key: 'settings',
      className: 'nc-account-menu-compact',
      icon: <HiOutlineCog6Tooth />,
      label: t(($) => $.common.settings),
      onClick: onSettings ?? (() => navigate('/settings/general'))
    },
    {
      key: 'help',
      className: 'nc-account-menu-compact',
      icon: <HiOutlineQuestionMarkCircle />,
      label: externalLabel(t(($) => $.common.userHelp)),
      onClick: () => {
        void window.api
          .openExternal(getContactUrl())
          .then((result) => {
            if (!result.success) showOpenWebsiteError()
          })
          .catch(showOpenWebsiteError)
      }
    },
    ...(signedIn
      ? [
          { type: 'divider' as const },
          {
            key: 'logout',
            icon: <HiOutlineArrowLeftOnRectangle />,
            label: t(($) => $.account.logout),
            onClick: logOut
          }
        ]
      : [])
  ]
  return (
    <Dropdown
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (value && signedIn) {
          void run('wallet').catch(() => {})
          if (snapshot.maskedEmail === undefined) void run('profile').catch(() => {})
        }
      }}
      trigger={['click']}
      placement="topLeft"
      autoFocus
      overlayStyle={{
        width: loginOffer ? 'max-content' : 260,
        minWidth: 0,
        maxWidth: 'calc(100dvw - 24px)'
      }}
      overlayClassName="nc-account-dropdown"
      dropdownRender={(menu) => (
        <div
          className="nc-account-popup"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setOpen(false)
              trigger.current?.focus()
            }
          }}
        >
          {menu}
          {balanceStatus && (
            <div className="px-3 py-1 text-xs text-[var(--notion-text-soft)]" role="status">
              {balanceStatus}
            </div>
          )}
          <div className="nc-account-version">
            <span>{t(($) => $.account.currentVersion)}</span>
            <span className="tabular-nums" data-testid={workbenchSelectors.appVersion}>
              {update ? `v${update.currentVersion}` : '—'}
            </span>
          </div>
        </div>
      )}
      menu={{ items, onClick: () => setOpen(false) }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={t(($) => $.account.title)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="desktop-account-menu"
        data-signed-in={signedIn}
        className="nc-sidebar-nav-row nc-account-trigger flex min-w-0 flex-1 gap-2"
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false)
        }}
      >
        {avatar}
        <span className="min-w-0 flex-1 truncate text-left">{identity}</span>
        <HiOutlineChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--notion-text-soft)]" />
      </button>
    </Dropdown>
  )
}
