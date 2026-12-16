import { useEffect, useRef, useState } from 'react'
import { App, Button, Input, Modal, Spin } from 'antd'
import { HiOutlineFolderPlus, HiOutlineMagnifyingGlass, HiOutlinePlus } from 'react-icons/hi2'
import type {
  UserSkillOption,
  UserSkillDraft,
  UserSkillImportPreview
} from '../../../../shared/userSkills'
import { t } from '../../i18n'
import { userSkillsSelectors as selectors } from '../../testing/selectors'
import ConfigurationDrawer from '../workbench/ConfigurationDrawer'
import ConfigurationFieldLabel from '../workbench/ConfigurationFieldLabel'
import MarkdownInput from '../fileRenders/MarkdownInput'
import { skillError } from './skillErrors'
import SkillCatalogList from './SkillCatalogList'
import SkillResources from './SkillResources'
import './skill-catalog.css'

const emptyDraft = (): UserSkillDraft => ({ name: '', description: '', body: '' })

export default function UserSkillsView() {
  const { message, modal } = App.useApp()
  const [skills, setSkills] = useState<UserSkillOption[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [externalChanged, setExternalChanged] = useState(false)
  const [editingName, setEditingName] = useState<string>()
  const editorState = useRef({ open, editingName })
  useEffect(() => {
    editorState.current = { open, editingName }
  }, [open, editingName])
  useEffect(
    () =>
      window.api.onUserSkillsChanged(() => {
        setRevision((value) => value + 1)
        if (editorState.current.open && editorState.current.editingName) setExternalChanged(true)
      }),
    []
  )
  const [draft, setDraft] = useState<UserSkillDraft>(emptyDraft)
  const original = useRef<UserSkillDraft>(emptyDraft())
  const [preview, setPreview] = useState<UserSkillImportPreview | null>(null)
  const token = useRef<string | null>(null)
  const [replacing, setReplacing] = useState<UserSkillOption | null>(null)
  const [resources, setResources] = useState<string[]>([])
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (token.current) void window.api.userSkillsCancelImport(token.current)
    }
  }, [])
  useEffect(() => {
    let cancelled = false
    void window.api
      .userSkillsList()
      .then((items) => {
        if (cancelled) return
        setSkills(items)
        setLoadFailed(false)
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadFailed(true)
          void message.error(skillError(error))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [message, revision])
  const mutate = async (operation: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await operation()
    } catch (error) {
      void message.error(skillError(error))
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const cancelPending = async (): Promise<void> => {
    if (token.current) await window.api.userSkillsCancelImport(token.current)
    token.current = null
    setPreview(null)
    setReplacing(null)
  }
  const close = (): void => {
    void mutate(async () => {
      await cancelPending()
      setOpen(false)
    })
  }
  const edit = (skill?: UserSkillOption): void => {
    void mutate(async () => {
      const value = skill
        ? await window.api.userSkillsGet(skill.name)
        : { ...emptyDraft(), resources: [] }
      const next = { name: value.name, description: value.description, body: value.body }
      original.current = next
      setDraft(next)
      setEditingName(skill?.name)
      setExternalChanged(false)
      setResources(value.resources)
      setOpen(true)
    })
  }
  const selectFolder = (): void => {
    void mutate(async () => {
      const pending = await window.api.userSkillsImport()
      if (!pending) return
      if (!mounted.current) {
        await window.api.userSkillsCancelImport(pending.token)
        return
      }
      await cancelPending()
      token.current = pending.token
      setPreview(pending)
      setDraft({ name: pending.name, description: pending.description, body: pending.body })
      setResources(pending.resources)
    })
  }
  const dirty = Boolean(preview) || JSON.stringify(draft) !== JSON.stringify(original.current)
  const importFolder = (): void => {
    if (!dirty) {
      selectFolder()
      return
    }
    modal.confirm({
      title: t(($) => $.userSkills.importDraftTitle),
      content: t(($) => $.userSkills.importDraftDescription),
      okText: t(($) => $.userSkills.importConfirm),
      cancelText: t(($) => $.common.cancel),
      onOk: selectFolder
    })
  }
  const publish = async (replaceName: string | null): Promise<void> => {
    if (preview)
      await window.api.userSkillsCommitImport({ token: preview.token, replaceName, ...draft })
    else if (editingName) await window.api.userSkillsUpdate({ originalName: editingName, ...draft })
    else await window.api.userSkillsCreate(draft)
    await cancelPending()
    setOpen(false)
    setRevision((value) => value + 1)
  }
  const save = (): void => {
    void mutate(async () => {
      if (preview && !editingName) {
        const conflict = (await window.api.userSkillsList()).find(
          (skill) => skill.name === draft.name.trim()
        )
        if (conflict) {
          setReplacing(conflict)
          return
        }
      }
      await publish(editingName ?? null)
    })
  }
  const remove = (skill: UserSkillOption): void => {
    modal.confirm({
      title: t(($) => $.userSkills.deleteTitle, { name: skill.name }),
      content: t(($) => $.userSkills.deleteDescription),
      okText: t(($) => $.userSkills.delete),
      okButtonProps: { danger: true },
      cancelText: t(($) => $.common.cancel),
      onOk: async () => {
        try {
          await window.api.userSkillsDelete(skill.name)
          setRevision((value) => value + 1)
        } catch (error) {
          void message.error(skillError(error))
          throw error
        }
      }
    })
  }
  return (
    <div className="nc-skill-page" data-testid={selectors.view}>
      <header className="nc-skill-header">
        <div className="nc-skill-width">
          <div className="nc-view-toolbar nc-skill-toolbar" data-testid={selectors.topbar}>
            <h1>{t(($) => $.userSkills.catalog.title)}</h1>
            <Input
              className="nc-skill-search workbench-no-drag"
              prefix={<HiOutlineMagnifyingGlass aria-hidden />}
              allowClear
              aria-label={t(($) => $.userSkills.catalog.search)}
              placeholder={t(($) => $.userSkills.catalog.search)}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              data-testid={selectors.search}
            />
            <Button
              type="primary"
              icon={<HiOutlinePlus />}
              onClick={() => edit()}
              disabled={busy || loading || loadFailed}
              data-testid={selectors.create}
            >
              {t(($) => $.userSkills.catalog.create)}
            </Button>
          </div>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="nc-skill-width pb-8">
          {loading ? (
            <div className="py-12 text-center">
              <Spin />
            </div>
          ) : loadFailed ? (
            <Button
              className="mt-5"
              onClick={() => {
                setLoading(true)
                setRevision((value) => value + 1)
              }}
            >
              {t(($) => $.userSkills.refresh)}
            </Button>
          ) : (
            <SkillCatalogList
              skills={skills}
              search={search}
              onClearSearch={() => setSearch('')}
              revision={revision}
              busy={busy}
              onEdit={edit}
              onRemove={remove}
              onChanged={() => setRevision((value) => value + 1)}
            />
          )}
        </div>
      </div>
      <ConfigurationDrawer
        open={open}
        title={editingName ? t(($) => $.userSkills.edit) : t(($) => $.userSkills.create)}
        width={720}
        busy={busy}
        dirty={dirty}
        extra={
          <Button
            type="text"
            size="small"
            icon={<HiOutlineFolderPlus />}
            onClick={importFolder}
            disabled={busy}
            data-testid={selectors.import}
          >
            {t(($) => $.userSkills.importConfirm)}
          </Button>
        }
        onClose={close}
        onSave={save}
        disabled={!draft.name.trim() || !draft.description.trim() || !draft.body.trim()}
        saveText={editingName ? t(($) => $.common.save) : t(($) => $.workbench.create)}
        testId={selectors.editor}
        saveTestId={selectors.save}
        cancelTestId={selectors.cancel}
      >
        <div>
          {externalChanged && (
            <p role="status" className="mb-4 text-xs text-[var(--notion-text-soft)]">
              {t(($) => $.userSkills.contentChanged)}
            </p>
          )}
          <div className="mb-4 space-y-4">
            <label className="flex flex-col gap-1.5">
              <ConfigurationFieldLabel required>
                {t(($) => $.userSkills.name)}
              </ConfigurationFieldLabel>
              <Input
                className="nc-document-title"
                aria-label={t(($) => $.userSkills.name)}
                value={draft.name}
                onChange={(event) => {
                  setDraft((draft) => ({ ...draft, name: event.target.value }))
                }}
                placeholder={t(($) => $.userSkills.namePlaceholder)}
                maxLength={64}
                disabled={busy}
                data-testid={selectors.name}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <ConfigurationFieldLabel required>
                {t(($) => $.userSkills.descriptionLabel)}
              </ConfigurationFieldLabel>
              <Input.TextArea
                className="nc-document-description"
                aria-label={t(($) => $.userSkills.descriptionLabel)}
                placeholder={t(($) => $.userSkills.descriptionPlaceholder)}
                value={draft.description}
                onChange={(event) => {
                  setDraft((draft) => ({ ...draft, description: event.target.value }))
                }}
                autoSize={{ minRows: 2, maxRows: 5 }}
                maxLength={1024}
                disabled={busy}
                data-testid={selectors.description}
              />
            </label>
          </div>
          <SkillResources
            key={preview?.token ?? editingName ?? 'new'}
            resources={resources}
            source={preview ? { token: preview.token } : editingName ? { name: editingName } : null}
            disabled={busy}
          />
          <div>
            <div className="mb-1.5">
              <ConfigurationFieldLabel required>
                {t(($) => $.userSkills.body)}
              </ConfigurationFieldLabel>
            </div>
            <div className="nc-skill-authoring h-[min(52vh,480px)] min-h-[280px]">
              <MarkdownInput
                value={draft.body}
                onChange={(body) => {
                  setDraft((draft) => ({ ...draft, body }))
                }}
                readOnly={busy}
                authoring
                placeholder={t(($) => $.userSkills.contentPlaceholder)}
                testId={selectors.content}
              />
            </div>
          </div>
        </div>
      </ConfigurationDrawer>
      <Modal
        title={t(($) => $.userSkills.replaceTitle, { name: replacing?.name ?? '' })}
        open={Boolean(replacing)}
        onCancel={() => {
          if (!busy) setReplacing(null)
        }}
        onOk={() => {
          if (replacing) void mutate(() => publish(replacing.name))
        }}
        okText={t(($) => $.userSkills.replace)}
        cancelText={t(($) => $.common.cancel)}
        confirmLoading={busy}
        closable={!busy}
        keyboard={!busy}
        cancelButtonProps={{ disabled: busy }}
        data-testid={selectors.replace}
      >
        <p className="text-[13px] leading-6">{t(($) => $.userSkills.replaceDescription)}</p>
      </Modal>
    </div>
  )
}
