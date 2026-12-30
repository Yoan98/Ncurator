import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, App, Button, Popconfirm, QRCode, Switch } from 'antd'
import {
  HiOutlineArrowUpRight,
  HiOutlineComputerDesktop,
  HiOutlineDevicePhoneMobile,
  HiOutlineDeviceTablet,
  HiOutlineSquare2Stack,
  HiOutlineWindow
} from 'react-icons/hi2'
import { OFFICIAL_ORIGIN } from '../../../../shared/appPreferences'
import type { RemoteCommand, RemoteStatus } from '../../../../shared/remoteControl'
import { getManualUrl, getRendererRuntime, t } from '../../i18n'
import { useDesktopAccount } from '../../contexts/DesktopAccountContext'
import devices from '../../assets/img/remote-devices.svg'

const linkStyle =
  'inline-flex items-center gap-1 text-[13px] text-[var(--notion-text-soft)]! underline! underline-offset-4 hover:text-[var(--notion-text)]!'

function RemoteDeviceIcon({ label, size }: { label: string; size: number }) {
  const platform = label.split('·', 1)[0].trim()
  if (platform === 'iPad' || platform === 'Android Tablet')
    return <HiOutlineDeviceTablet size={size} aria-hidden />
  if (platform === 'iPhone' || platform === 'Android')
    return <HiOutlineDevicePhoneMobile size={size} aria-hidden />
  if (['Windows', 'Macintosh', 'macOS', 'Linux', 'ChromeOS'].includes(platform))
    return <HiOutlineComputerDesktop size={size} aria-hidden />
  return <HiOutlineWindow size={size} aria-hidden />
}

export function RemoteHelpLink() {
  const url = getManualUrl('#remote-control')
  return (
    <a
      href={url}
      className={`ml-3 ${linkStyle}`}
      onClick={(event) => {
        event.preventDefault()
        void window.api.openExternal(url)
      }}
    >
      {t(($) => $.remote.help)}
      <HiOutlineArrowUpRight aria-hidden />
    </a>
  )
}

export default function RemoteSettingsPanel() {
  const { snapshot, run } = useDesktopAccount()
  const { message, modal } = App.useApp()
  const user = snapshot.status === 'signed_in' ? snapshot.userNo : undefined
  const [status, setStatus] = useState<RemoteStatus>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const active = useRef<RemoteCommand | null>(null)
  const update = useCallback(
    async (command: RemoteCommand) => {
      if (active.current && (command.action === 'status' || active.current.action !== 'status'))
        return
      active.current = command
      if (command.action !== 'status') setBusy(true)
      try {
        const value = await window.api.remoteControl(command)
        if (active.current === command) {
          setStatus(value)
          setFailed(false)
        }
      } catch {
        if (active.current !== command) return
        if (command.action === 'status') setFailed(true)
        else void message.error(t(($) => $.remote.updateFailed))
      } finally {
        if (active.current === command) {
          active.current = null
          if (command.action !== 'status') setBusy(false)
        }
      }
    },
    [message]
  )
  useEffect(() => {
    setStatus(undefined)
    setFailed(false)
    setBusy(false)
    if (!user) return
    const read = () => void update({ action: 'status' })
    read()
    const timer = setInterval(read, 1500)
    return () => {
      clearInterval(timer)
      active.current = null
    }
  }, [update, user])
  const url =
    (getRendererRuntime().accountWebOrigin ?? OFFICIAL_ORIGIN) +
    '/remote' +
    (status?.id ? '#computer=' + status.id : '')
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url)
      void message.success(t(($) => $.remote.copied))
    } catch {
      void message.error(t(($) => $.remote.copyFailed))
    }
  }
  function toggle(enabled: boolean) {
    if (!enabled && status?.peers.length) {
      modal.confirm({
        title: t(($) => $.remote.disable),
        content: t(($) => $.remote.disableHint),
        okText: t(($) => $.remote.confirmDisable),
        okButtonProps: { danger: true },
        onOk: () => update({ action: 'disable' })
      })
    } else void update({ action: enabled ? 'enable' : 'disable' })
  }
  const online = !!status?.enabled && status.online
  const light = online ? 'bg-[var(--notion-green)]' : 'bg-[var(--notion-text-faint)]'
  const icon = 'grid size-11 shrink-0 place-items-center rounded-xl bg-[var(--notion-surface)]'
  return (
    <div className="nc-settings-scroll h-full overflow-y-auto pb-8 text-sm">
      {status?.unsaved && (
        <Alert
          type="warning"
          message={t(($) => $.remote.unsaved)}
          action={
            <Button disabled={busy} onClick={() => void update({ action: 'retry' })}>
              {t(($) => $.common.retry)}
            </Button>
          }
        />
      )}
      {failed && <Alert type="error" message={t(($) => $.remote.failed)} />}
      <div className="flex items-center gap-3.5 border-y border-[var(--notion-line)] py-5">
        <span className={icon}>
          <HiOutlineComputerDesktop size={23} />
        </span>
        <div className="min-w-0 flex-1">
          <strong className="text-[15px] font-semibold wrap-anywhere">
            {status?.label || t(($) => $.remote.computer)}
          </strong>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--notion-text-soft)]">
            <span className={`size-2 rounded-full ${light}`} />
            {!status?.enabled
              ? t(($) => $.remote.off)
              : online
                ? t(($) => $.remote.online)
                : t(($) => $.remote.offline)}
          </div>
        </div>
        {user ? (
          <Switch
            aria-label={t(($) => $.remote.title)}
            disabled={!status || busy}
            checked={!!status?.enabled}
            onChange={toggle}
          />
        ) : (
          <Button type="primary" onClick={() => void run('begin')}>
            {t(($) => $.remote.login)}
          </Button>
        )}
      </div>
      {!online && (
        <div className="my-7 flex flex-wrap items-center justify-center gap-5 text-[13px] text-[var(--notion-text-soft)]">
          <img src={devices} width={156} height={91} alt="" />
          {!user
            ? t(($) => $.remote.loginHint)
            : status?.enabled
              ? t(($) => $.remote.connecting)
              : t(($) => $.remote.offHint)}
        </div>
      )}
      {online &&
        status.pending.map((device) => (
          <div
            key={device.peer}
            className="mt-5 rounded-2xl border border-[var(--notion-line-strong)] p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{t(($) => $.remote.request)}</h2>
              <RemoteDeviceIcon label={device.label} size={20} />
            </div>
            <p className="text-[var(--notion-text-soft)]">{device.label}</p>
            <div className="my-4 flex gap-1.5 font-mono text-xl font-semibold">
              {[...device.peer.slice(0, 6)].map((char, i) => (
                <span
                  key={i}
                  className="grid h-11 w-9 place-items-center rounded-lg bg-[var(--notion-surface)] [&:nth-child(3)]:mr-1"
                >
                  {char}
                </span>
              ))}
            </div>
            <p className="text-[13px] text-[var(--notion-text-soft)]">{t(($) => $.remote.scope)}</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                disabled={busy}
                onClick={() => void update({ action: 'deny', peer: device.peer })}
              >
                {t(($) => $.remote.deny)}
              </Button>
              <Button
                disabled={busy}
                type="primary"
                onClick={() => void update({ action: 'allow', peer: device.peer })}
              >
                {t(($) => $.remote.allow)}
              </Button>
            </div>
          </div>
        ))}
      {online && !status.pending.length && (
        <div className="mt-6 flex flex-wrap items-center gap-6 rounded-2xl border border-[var(--notion-line)] bg-[var(--notion-sidebar)] p-6">
          <QRCode value={url} size={128} bgColor="#fff" color="#222" />
          <div className="min-w-44 flex-1">
            <h2 className="text-[17px] font-semibold">{t(($) => $.remote.scan)}</h2>
            <p className="my-1.5 text-[13px] text-[var(--notion-text-soft)]">
              {t(($) => $.remote.same)}
            </p>
            <button
              type="button"
              className={`${linkStyle} min-h-8`}
              onClick={() => void copyLink()}
            >
              <HiOutlineSquare2Stack size={15} />
              {t(($) => $.remote.copy)}
            </button>
          </div>
        </div>
      )}
      {!!status?.peers.length && (
        <section className="mt-7">
          <h2 className="mb-2 font-semibold">{t(($) => $.remote.devices)}</h2>
          {status.peers.map((device) => (
            <div
              className="flex items-center gap-3 border-b border-[var(--notion-line)] py-3 last:border-0"
              key={device.peer}
            >
              <span className={icon}>
                <RemoteDeviceIcon label={device.label} size={21} />
              </span>
              <div className="min-w-0 flex-1 wrap-anywhere">
                {device.label}{' '}
                <span className="text-xs font-mono text-[var(--notion-text-soft)]">
                  {device.peer.slice(0, 6)}
                </span>
                <div className="text-xs text-[var(--notion-text-soft)]">
                  {device.lastUsedAt ? t(($) => $.remote.lastUsed) : t(($) => $.remote.granted)}{' '}
                  {new Date(device.lastUsedAt ?? device.at).toLocaleString()}
                </div>
              </div>
              <Popconfirm
                title={t(($) => $.remote.revokeTitle)}
                description={device.label + ' · ' + device.peer.slice(0, 6)}
                okText={t(($) => $.remote.revoke)}
                okButtonProps={{ danger: true }}
                onConfirm={() => update({ action: 'revoke', peer: device.peer })}
              >
                <Button disabled={busy}>{t(($) => $.remote.revoke)}</Button>
              </Popconfirm>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
