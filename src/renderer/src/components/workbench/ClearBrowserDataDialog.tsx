import { useState } from 'react'
import { Modal } from 'antd'
import { t } from '../../i18n'

export default function ClearBrowserDataDialog({ onClose }: { onClose: () => void }) {
  const text = t(($) => $.workbench.browserData, { returnObjects: true })
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const clear = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      await window.api.browserClearData()
      onClose()
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      centered
      title={text.clearTitle}
      onOk={clear}
      onCancel={onClose}
      okText={text.clear}
      cancelText={text.cancel}
      okButtonProps={{ danger: true }}
      cancelButtonProps={{ disabled: busy }}
      confirmLoading={busy}
      closable={!busy}
      keyboard={!busy}
      maskClosable={!busy}
    >
      <p>{text.clearBody}</p>
      {failed && (
        <p role="alert" className="text-[var(--notion-red)]">
          {text.clearFailed}
        </p>
      )}
    </Modal>
  )
}
