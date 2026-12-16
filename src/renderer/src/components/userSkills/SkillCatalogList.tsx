import { useEffect, useState } from 'react'
import { App, Button, Spin, Tooltip } from 'antd'
import { HiCheckBadge } from 'react-icons/hi2'
import {
  LuBookMarked,
  LuBookOpen,
  LuCheck,
  LuChevronDown,
  LuDownload,
  LuFolderOpen,
  LuInfo,
  LuRefreshCw,
  LuSearch,
  LuSquarePen,
  LuTrash2
} from 'react-icons/lu'
import type { UserSkillOption } from '../../../../shared/userSkills'
import type { OfficialSkill, OfficialSkillCatalog } from '../../../../shared/officialSkills'
import { t } from '../../i18n'
import { userSkillsSelectors as selectors } from '../../testing/selectors'
import { skillError } from './skillErrors'

type Props = {
  skills: UserSkillOption[]
  search: string
  revision: number
  busy: boolean
  onEdit: (skill: UserSkillOption) => void
  onRemove: (skill: UserSkillOption) => void
  onChanged: () => void
  onClearSearch: () => void
}

type Entry =
  | { official: OfficialSkill; local?: UserSkillOption }
  | { official?: undefined; local: UserSkillOption }

const details = (entry: Entry) => (entry.official ? entry.official : entry.local)

function SkillIcon({ official, url }: { official: boolean; url?: string | null }) {
  const [failed, setFailed] = useState<string>()
  const Fallback = official ? LuBookOpen : LuBookMarked
  return (
    <div className="nc-skill-icon" aria-hidden>
      {url && url !== failed ? (
        <img src={url} alt="" onError={() => setFailed(url)} />
      ) : (
        <Fallback />
      )}
    </div>
  )
}

function SkillCard({
  entry,
  busy,
  downloading,
  onDownload,
  onEdit,
  onRemove
}: Pick<Props, 'busy' | 'onEdit' | 'onRemove'> & {
  entry: Entry
  downloading: boolean
  onDownload: (skill: OfficialSkill) => void
}) {
  const { official, local } = entry
  const skill = details(entry)
  const name = skill.displayName || skill.name
  const description = local?.error ? skillError(local.error) : skill.description
  const isOfficial = !!(official || local?.officialId)
  const version = local?.version || official?.version
  const update = !!official && !!local && local.version !== official.version
  const reinstall = !!local && !update
  const action =
    official &&
    t(
      ($) =>
        update
          ? $.userSkills.catalog.updateVersion
          : reinstall
            ? $.userSkills.catalog.reinstallVersion
            : $.userSkills.catalog.getVersion,
      { version: official.version }
    )
  return (
    <article
      className="nc-skill-card"
      data-testid={
        isOfficial
          ? `${selectors.officialPrefix}-${official?.id ?? local?.officialId}`
          : `${selectors.itemPrefix}-${skill.name}`
      }
    >
      <SkillIcon official={isOfficial} url={official?.iconUrl} />
      <div className="nc-skill-title">
        <h3 title={name}>{name}</h3>
        {version && <span>v{version}</span>}
        {update && official ? (
          <span className="nc-skill-status">
            {t(($) => $.userSkills.catalog.newVersion, { version: official.version })}
          </span>
        ) : (
          isOfficial &&
          local && (
            <span className="nc-skill-status">
              <LuCheck aria-hidden />
              {t(($) => $.userSkills.catalog.installed)}
            </span>
          )
        )}
      </div>
      <p title={description}>{description}</p>
      <div className="nc-skill-actions">
        {official && (
          <Tooltip title={action}>
            <Button
              type="text"
              className={reinstall ? undefined : 'nc-skill-download'}
              aria-label={action}
              icon={update ? <LuRefreshCw /> : <LuDownload />}
              loading={downloading}
              disabled={busy}
              onClick={() => onDownload(official)}
            >
              {reinstall
                ? null
                : update
                  ? t(($) => $.userSkills.catalog.update)
                  : t(($) => $.userSkills.catalog.download)}
            </Button>
          </Tooltip>
        )}
        {local && (
          <>
            {!isOfficial && (
              <Tooltip title={t(($) => $.userSkills.edit)}>
                <Button
                  type="text"
                  disabled={busy}
                  icon={<LuSquarePen />}
                  aria-label={t(($) => $.userSkills.catalog.edit, { name })}
                  data-testid={`${selectors.editPrefix}-${local.name}`}
                  onClick={() => onEdit(local)}
                />
              </Tooltip>
            )}
            <Tooltip title={t(($) => $.userSkills.openFolder)}>
              <Button
                type="text"
                disabled={busy}
                icon={<LuFolderOpen />}
                aria-label={t(($) => $.userSkills.catalog.folder, { name })}
                onClick={() => void window.api.userSkillsOpenFolder({ name: local.name })}
              />
            </Tooltip>
            <Tooltip title={t(($) => $.userSkills.catalog.removeLocal)}>
              <Button
                type="text"
                disabled={busy}
                icon={<LuTrash2 />}
                data-testid={`${selectors.deletePrefix}-${local.name}`}
                aria-label={t(($) => $.userSkills.catalog.remove, { name })}
                onClick={() => onRemove(local)}
              />
            </Tooltip>
          </>
        )}
      </div>
    </article>
  )
}

export default function SkillCatalogList({
  skills,
  search,
  revision,
  busy,
  onEdit,
  onRemove,
  onChanged,
  onClearSearch
}: Props) {
  const { message, modal } = App.useApp()
  const [catalog, setCatalog] = useState<OfficialSkillCatalog>()
  const [folded, setFolded] = useState({ official: false, thirdParty: false })
  const [downloading, setDownloading] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void window.api
      .officialSkillsList()
      .then((result) => {
        if (active) setCatalog(result)
      })
      .catch(() => {
        if (active) setCatalog((previous) => ({ items: previous?.items ?? [], offline: true }))
      })
    return () => {
      active = false
    }
  }, [revision])

  const download = async (skill: OfficialSkill) => {
    setDownloading(skill.id)
    let token: string | undefined
    try {
      const prepared = await window.api.officialSkillsPrepare(skill.id)
      token = prepared.token
      if (prepared.replacing) {
        const accepted = await new Promise<boolean>((resolve) =>
          modal.confirm({
            title: t(($) => $.userSkills.catalog.replaceTitle, {
              name: prepared.skill.displayName
            }),
            content: prepared.locallyModified
              ? t(($) => $.userSkills.catalog.replaceModified)
              : t(($) => $.userSkills.catalog.replaceDescription),
            okText: t(($) => $.userSkills.catalog.replace),
            cancelText: t(($) => $.common.cancel),
            onOk: () => resolve(true),
            onCancel: () => resolve(false)
          })
        )
        if (!accepted) return
      }
      await window.api.officialSkillsCommit(token)
      token = undefined
      onChanged()
      void message.success(t(($) => $.userSkills.catalog.downloaded))
    } catch (error) {
      void message.error(skillError(error))
    } finally {
      if (token) await window.api.officialSkillsCancel(token).catch(() => {})
      setDownloading(null)
    }
  }

  const installed = new Map<string, UserSkillOption>()
  const thirdParty: Entry[] = []
  for (const local of skills) {
    if (local.officialId) installed.set(local.officialId, local)
    else thirdParty.push({ local })
  }
  const official: Entry[] = (catalog?.items ?? []).map((item) => {
    const local = installed.get(item.id)
    installed.delete(item.id)
    return { official: item, local }
  })
  // An installed skill stays accessible even when it leaves the online catalog.
  for (const local of installed.values()) official.push({ local })

  const query = search.trim().toLowerCase()
  const matches = (entry: Entry) => {
    const { name, displayName, description } = details(entry)
    return (
      !query || [displayName, name, description].some((part) => part?.toLowerCase().includes(query))
    )
  }
  const groups = [
    {
      key: 'official',
      title: t(($) => $.userSkills.catalog.official),
      items: official.filter(matches)
    },
    {
      key: 'thirdParty',
      title: t(($) => $.userSkills.catalog.thirdParty),
      items: thirdParty.filter(matches)
    }
  ] as const
  const empty = groups.every((group) => group.items.length === 0)
  return (
    <div data-testid={selectors.catalog}>
      {catalog?.offline && (
        <p className="nc-skill-offline" role="status">
          <LuInfo aria-hidden />
          {t(($) => $.userSkills.catalog.offline)}
        </p>
      )}
      {groups.map(
        ({ key, title, items }) =>
          items.length > 0 && (
            <section className="nc-skill-group" key={key} data-group={key}>
              <h2>
                <button
                  type="button"
                  aria-expanded={!folded[key]}
                  onClick={() => setFolded((value) => ({ ...value, [key]: !value[key] }))}
                >
                  <LuChevronDown aria-hidden />
                  {title}
                  {key === 'official' && <HiCheckBadge aria-hidden className="nc-skill-verified" />}
                  <span>{items.length}</span>
                </button>
              </h2>
              {!folded[key] && (
                <div className="nc-skill-grid">
                  {items.map((entry) => (
                    <SkillCard
                      key={details(entry).id}
                      entry={entry}
                      busy={busy || !!downloading}
                      downloading={entry.official?.id === downloading}
                      onDownload={download}
                      onEdit={onEdit}
                      onRemove={onRemove}
                    />
                  ))}
                </div>
              )}
            </section>
          )
      )}
      {empty && (
        <div className="nc-skill-empty" role="status">
          {!catalog ? (
            <Spin />
          ) : query ? (
            <>
              <LuSearch aria-hidden />
              {t(($) => $.userSkills.catalog.noResults)}
              <Button type="link" onClick={onClearSearch}>
                {t(($) => $.userSkills.catalog.clear)}
              </Button>
            </>
          ) : (
            <>
              <LuBookOpen aria-hidden />
              {t(($) => $.userSkills.empty)}
            </>
          )}
        </div>
      )}
    </div>
  )
}
