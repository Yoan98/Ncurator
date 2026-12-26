import { useState, useEffect } from 'react'
import { App, Button, Checkbox, Input, Modal, Tooltip } from 'antd'
import {
  HiChevronDown,
  HiChevronRight,
  HiOutlineQuestionMarkCircle,
  HiXMark
} from 'react-icons/hi2'
import type { WorkspaceListItem, WorkspaceTreeEntry } from '../../../../shared/types'
import FileIcon from '../FileIcon'
import { t } from '../../i18n'

type Props = {
  workspaces: WorkspaceListItem[]
  directories: Record<string, Record<string, WorkspaceTreeEntry[]>>
  expand: (id: string, path: string) => Promise<void>
  onSaved: () => Promise<void>
}

const key = (value: string) => {
  const path = value.replaceAll('\\', '/').replace(/\/+$/, '')
  return /^[a-z]:|^\/\//i.test(path) ? path.toLowerCase() : path
}
const contains = (parent: string, value: string) =>
  key(value) === key(parent) || key(value).startsWith(key(parent) + '/')
const help = () => (
  <Tooltip trigger={['focus', 'hover']} title={t(($) => $.settings.indexExclusionsHelp)}>
    <button
      type="button"
      aria-label={t(($) => $.settings.indexExclusionsHelp)}
      className="cursor-help text-[var(--notion-text-soft)]"
    >
      <HiOutlineQuestionMarkCircle size={16} />
    </button>
  </Tooltip>
)
export function IndexExclusions({ workspaces, directories, expand, onSaved }: Props) {
  const { message } = App.useApp()
  const [saved, setSaved] = useState<string[]>([])
  const [draft, setDraft] = useState<string[] | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [manual, setManual] = useState('')
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    void window.api
      .workspaceExclusions()
      .then((data) => {
        if (active) setSaved(data)
      })
      .catch((err) => void message.error(String(err)))
    return () => {
      active = false
    }
  }, [workspaces, message])
  const add = (value: string): string[] | undefined => {
    const path = value.trim()
    if (
      !path ||
      !workspaces.some((ws) =>
        ws.root_kind === 'file' ? key(ws.root_path) === key(path) : contains(ws.root_path, path)
      ) ||
      key(path).split('/').includes('..')
    ) {
      setError(true)
      return
    }
    setError(false)
    setManual('')
    const current = draft ?? []
    const next = current.some((parent) => contains(parent, path))
      ? current
      : [...current.filter((p) => !contains(path, p)), path]
    setDraft(next)
    return next
  }
  const remove = (path: string) => setDraft((draft ?? []).filter((item) => key(item) !== key(path)))
  const row = (
    id: string,
    path: string,
    label: string,
    relative: string,
    depth: number,
    directory = true
  ): React.ReactNode => {
    const children = directories[id]?.[relative]?.filter((item) => item.kind === 'directory')
    const open = expanded.has(path)
    const inherited = draft?.some((item) => key(item) !== key(path) && contains(item, path))
    const checked = inherited || draft?.some((item) => key(item) === key(path))
    const partial = !checked && draft?.some((item) => contains(path, item))
    return (
      <div key={path}>
        <div
          className="flex min-h-8 items-center gap-1.5 rounded hover:bg-[var(--notion-surface)]"
          style={{ paddingLeft: depth * 18 }}
        >
          <button
            className="grid size-5 place-items-center"
            type="button"
            aria-expanded={open}
            aria-label={label}
            disabled={!directory}
            onClick={() => {
              const next = new Set(expanded)
              if (open) next.delete(path)
              else {
                next.add(path)
                if (!children) void expand(id, relative)
              }
              setExpanded(next)
            }}
          >
            {directory && (open ? <HiChevronDown /> : <HiChevronRight />)}
          </button>
          <Checkbox
            checked={checked}
            indeterminate={partial}
            disabled={inherited}
            onChange={(event) => (event.target.checked ? add(path) : remove(path))}
            className="min-w-0"
          >
            <span className="flex items-center gap-2" title={path}>
              <FileIcon
                kind={directory ? 'directory' : undefined}
                name={label}
                className="size-4 shrink-0"
              />
              <span className="truncate">{label}</span>
            </span>
          </Checkbox>
        </div>
        {open &&
          children?.map((entry) =>
            row(id, entry.absolute_path, entry.name, entry.relative_path, depth + 1)
          )}
      </div>
    )
  }
  const save = async () => {
    if (!draft) return
    const paths = manual.trim() ? add(manual) : draft
    if (!paths) return
    setSaving(true)
    try {
      await window.api.workspaceSetExclusions(paths)
      setSaved(await window.api.workspaceExclusions())
      setDraft(null)
      await onSaved()
    } catch (e) {
      void message.error(String(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <>
      <div className="mt-3 flex items-center gap-1.5 text-[13px]">
        <button
          className="hover:underline"
          type="button"
          disabled={!workspaces.length}
          onClick={() => {
            setDraft(saved)
            setManual('')
            setError(false)
            setExpanded(new Set())
          }}
        >
          {t(($) => $.settings.indexExclusions)} · {saved.length}
        </button>
        {help()}
        <HiChevronRight className="ml-auto text-[var(--notion-text-soft)]" />
      </div>
      <Modal
        centered
        width={540}
        open={draft !== null}
        confirmLoading={saving}
        maskClosable={!saving}
        title={
          <div className="flex items-center gap-1.5">
            {t(($) => $.settings.indexExclusions)} {help()}
          </div>
        }
        okText={t(($) => $.common.save)}
        cancelText={t(($) => $.common.cancel)}
        onOk={() => void save()}
        onCancel={() => {
          if (!saving) setDraft(null)
        }}
      >
        <div className="my-4 max-h-[38vh] min-h-28 overflow-auto rounded-lg border border-[var(--notion-line)] p-2">
          {workspaces.map((ws) =>
            row(ws.id, ws.root_path, ws.root_path, '', 0, ws.root_kind !== 'file')
          )}
        </div>
        <div className="flex gap-2">
          <Input
            value={manual}
            status={error ? 'error' : undefined}
            placeholder={t(($) => $.settings.indexExclusionsPath)}
            onChange={(e) => {
              setManual(e.target.value)
              setError(false)
            }}
            onPressEnter={() => add(manual)}
          />
          <Button disabled={!manual.trim()} onClick={() => add(manual)}>
            {t(($) => $.settings.indexExclusionsManual)}
          </Button>
        </div>
        {error && (
          <div className="mt-1 text-xs text-[var(--notion-red)]">
            {t(($) => $.settings.indexExclusionsPath)}
          </div>
        )}
        <div className="mt-3 max-h-32 overflow-auto">
          {draft?.map((path) => (
            <div className="flex items-center gap-2 py-1 text-[13px]" key={path}>
              <span className="flex-1 truncate" title={path}>
                {path}
              </span>
              <button
                type="button"
                aria-label={t(($) => $.common.delete)}
                onClick={() => remove(path)}
              >
                <HiXMark size={16} />
              </button>
            </div>
          ))}
        </div>
      </Modal>
    </>
  )
}
