import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Popconfirm, QRCode, Switch } from 'antd'
import { HiOutlineComputerDesktop, HiOutlineDevicePhoneMobile } from 'react-icons/hi2'
import { OFFICIAL_ORIGINS } from '../../../../shared/appPreferences'
import type { RemoteCommand, RemoteStatus } from '../../../../shared/remoteControl'
import { getRendererRuntime, t } from '../../i18n'
import { useDesktopAccount } from '../../contexts/DesktopAccountContext'

export default function RemoteSettingsPanel() {
  const { snapshot, run } = useDesktopAccount()
  const user = snapshot.status === 'signed_in' ? snapshot.userNo : undefined
  const [status, setStatus] = useState<RemoteStatus>()
  const [failed, setFailed] = useState(false)
  const serial = useRef(0)
  const update = useCallback(async (command: RemoteCommand) => {
    const current = ++serial.current
    try {
      const value = await window.api.remoteControl(command)
      if (current === serial.current) {
        setStatus(value)
        setFailed(false)
      }
    } catch {
      if (current === serial.current) setFailed(true)
    }
  }, [])
  useEffect(() => {
    setStatus(undefined)
    if (!user) return
    const read = () => void update({ action: 'status' })
    read()
    const timer = setInterval(read, 1500)
    return () => {
      clearInterval(timer)
      serial.current++
    }
  }, [update, user])
  if (!user)
    return (
      <Button type="primary" onClick={() => void run('begin')}>
        {t(($) => $.remote.login)}
      </Button>
    )
  const url = (getRendererRuntime().accountWebOrigin ?? OFFICIAL_ORIGINS.domestic) + '/remote'
  return (
    <div className="h-full overflow-y-auto pb-8 text-sm">
      {failed && <Alert type="error" message={t(($) => $.remote.failed)} />}
      <div className="flex items-center gap-3 py-4">
        <HiOutlineComputerDesktop size={22} />
        <b>{status?.label}</b>
        <span
          className={`size-2 rounded-full ${status?.online ? 'bg-green-600' : 'bg-neutral-400'}`}
        />
        <span>{status?.online ? t(($) => $.remote.online) : t(($) => $.remote.offline)}</span>
        <Switch
          className="ml-auto"
          aria-label={t(($) => $.remote.title)}
          disabled={!status}
          checked={status?.enabled}
          onChange={(enabled) => void update({ action: enabled ? 'enable' : 'disable' })}
        />
      </div>
      <p className="text-[var(--notion-text-soft)]">{t(($) => $.remote.managed)}</p>
      {status?.enabled && (
        <>
          {status.pending.map((device) => (
            <div
              key={device.peer}
              className="my-4 rounded-xl border border-[var(--notion-border)] p-5"
            >
              <b>{t(($) => $.remote.request, { value1: device.label })}</b>
              <div className="my-2 font-mono text-xl">{device.peer.slice(0, 6)}</div>
              <p>{t(($) => $.remote.scope)}</p>
              <div className="mt-4 flex gap-2">
                <Button
                  type="primary"
                  onClick={() => void update({ action: 'allow', peer: device.peer })}
                >
                  {t(($) => $.remote.allow)}
                </Button>
                <Button onClick={() => void update({ action: 'deny', peer: device.peer })}>
                  {t(($) => $.remote.deny)}
                </Button>
              </div>
            </div>
          ))}
          <div className="my-4 flex flex-wrap items-center gap-6 rounded-xl bg-[var(--notion-hover)] p-5">
            <QRCode value={url} size={140} bgColor="#fff" color="#222" />
            <div>
              <b>{t(($) => $.remote.scan)}</b>
              <p className="my-2">{t(($) => $.remote.same)}</p>
              <button className="underline" onClick={() => void window.api.openExternal(url)}>
                {url}
              </button>
            </div>
          </div>
          {status.peers.map((device) => (
            <div className="flex items-center gap-2 py-3" key={device.peer}>
              <HiOutlineDevicePhoneMobile size={18} />
              {device.label} · {device.peer.slice(0, 6)}
              <Popconfirm
                title={t(($) => $.remote.revokeTitle)}
                onConfirm={() => update({ action: 'revoke', peer: device.peer })}
              >
                <Button className="ml-auto" size="small">
                  {t(($) => $.remote.revoke)}
                </Button>
              </Popconfirm>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
