import { t, getProductName } from '../../i18n'
import React from 'react'
import { Tooltip } from 'antd'
import { HiOutlineArrowDownTray, HiOutlineArrowPath } from 'react-icons/hi2'

import { useAppUpdate } from '../../contexts/AppUpdateContext'
import { workbenchSelectors } from '../../testing/selectors'

const SidebarUpdateControl: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { snapshot, actionPending, downloadUpdate, retryUpdate, confirmRestart } = useAppUpdate()
  if (!snapshot) {
    if (compact) return null
    return (
      <span className="nc-sidebar-version" data-testid={workbenchSelectors.appVersion}>
        v...
      </span>
    )
  }

  const rawProgress = snapshot.progressPercent
  const progressPercent =
    typeof rawProgress === 'number' &&
    Number.isFinite(rawProgress) &&
    rawProgress >= 0 &&
    rawProgress <= 100
      ? Math.round(rawProgress)
      : undefined
  const retryable = snapshot.status === 'error' && Boolean(snapshot.availableVersion)
  const updateVisible =
    snapshot.updateSupported &&
    (['available', 'downloading', 'downloaded'].includes(snapshot.status) || retryable)

  if (!updateVisible) {
    if (compact) return null
    const version = `v${snapshot.currentVersion}`
    return (
      <Tooltip title={t(($) => $.common.currentVersion, { value1: version })} placement="top">
        <span className="nc-sidebar-version" data-testid={workbenchSelectors.appVersion}>
          {version}
        </span>
      </Tooltip>
    )
  }

  if (compact) {
    if (snapshot.status === 'downloaded') {
      return (
        <Tooltip
          title={t(($) => $.common.updateDownloadedClickToRestartAndInstall)}
          placement="top"
          trigger={['hover', 'focus']}
        >
          <button
            type="button"
            className="nc-account-update is-ready"
            onClick={confirmRestart}
            disabled={actionPending}
            aria-label={t(($) => $.common.restartToUpdate)}
            data-testid={workbenchSelectors.updateButton}
          >
            <span>{t(($) => $.common.installUpdateLabel)}</span>
          </button>
        </Tooltip>
      )
    }

    const downloading = snapshot.status === 'downloading' || actionPending
    const percent = snapshot.status === 'downloading' ? progressPercent : undefined
    const label = downloading
      ? percent === undefined
        ? t(($) => $.account.updateDownloading)
        : t(($) => $.common.downloading4, { value1: percent })
      : retryable
        ? t(($) => $.common.retry)
        : t(($) => $.common.downloadLatestVersion)
    const tooltip = downloading
      ? label
      : retryable
        ? t(($) => $.common.downloadFailedClickToRetry)
        : t(($) => $.common.versionAvailable, { value1: snapshot.availableVersion || '' })

    return (
      <Tooltip title={tooltip} placement="top" trigger={['hover', 'focus']}>
        <button
          type="button"
          className={`nc-account-update${retryable && !downloading ? ' is-error' : ''}`}
          role={downloading ? 'progressbar' : undefined}
          aria-label={label}
          aria-disabled={downloading || undefined}
          aria-valuenow={downloading ? percent : undefined}
          onClick={() => {
            if (!downloading) void (retryable ? retryUpdate() : downloadUpdate())
          }}
          data-testid={workbenchSelectors.updateButton}
        >
          {downloading ? (
            <svg
              className={`nc-account-update-ring${percent === undefined ? ' is-unknown' : ''}`}
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <circle className="nc-account-update-track" cx="12" cy="12" r="9.5" />
              <circle
                className="nc-account-update-value"
                cx="12"
                cy="12"
                r="9.5"
                pathLength="100"
                strokeDasharray={`${percent ?? 27} 100`}
                visibility={percent === 0 ? 'hidden' : undefined}
              />
            </svg>
          ) : retryable ? (
            <HiOutlineArrowPath aria-hidden="true" />
          ) : (
            <HiOutlineArrowDownTray aria-hidden="true" />
          )}
        </button>
      </Tooltip>
    )
  }

  const label =
    snapshot.status === 'downloading'
      ? progressPercent === undefined
        ? t(($) => $.account.updateDownloading)
        : t(($) => $.common.updating, { value1: progressPercent })
      : snapshot.status === 'downloaded'
        ? t(($) => $.common.restartToUpdate)
        : retryable
          ? t(($) => $.common.retry)
          : t(($) => $.common.update)
  const tooltip =
    snapshot.status === 'downloading'
      ? t(($) => $.common.downloading3, {
          value1: getProductName(),
          value2: snapshot.availableVersion || ''
        })
      : snapshot.status === 'downloaded'
        ? t(($) => $.common.updateDownloadedClickToRestartAndInstall)
        : retryable
          ? snapshot.error || t(($) => $.common.downloadFailedClickToRetry)
          : t(($) => $.common.versionAvailable, { value1: snapshot.availableVersion || '' })
  const handleClick = (): void => {
    if (snapshot.status === 'downloaded') {
      confirmRestart()
    } else if (retryable) {
      void retryUpdate()
    } else if (snapshot.status === 'available') {
      void downloadUpdate()
    }
  }

  return (
    <Tooltip title={tooltip} placement="top">
      <button
        type="button"
        className={`nc-sidebar-update-button ${
          snapshot.status === 'downloaded' ? 'nc-sidebar-update-button-ready' : ''
        } ${retryable ? 'nc-sidebar-update-button-error' : ''}`}
        onClick={handleClick}
        disabled={actionPending || snapshot.status === 'downloading'}
        aria-label={label}
        data-testid={workbenchSelectors.updateButton}
      >
        {snapshot.status === 'downloading' && progressPercent !== undefined ? (
          <span
            className="nc-sidebar-update-progress"
            style={{ width: `${String(progressPercent)}%` }}
            aria-hidden="true"
          />
        ) : null}
        <span className="relative z-[1]" data-testid={workbenchSelectors.updateButtonLabel}>
          {label}
        </span>
      </button>
    </Tooltip>
  )
}

export default SidebarUpdateControl
