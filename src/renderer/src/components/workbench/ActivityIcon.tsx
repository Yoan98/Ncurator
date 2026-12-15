import type { IconType } from 'react-icons'
import { FaBook, FaSpider } from 'react-icons/fa'
import { HiArrowPath, HiOutlineMagnifyingGlass, HiOutlineWrench } from 'react-icons/hi2'
import {
  LuArchive,
  LuArrowUpDown,
  LuBookOpen,
  LuBrainCircuit,
  LuCamera,
  LuClock,
  LuEye,
  LuGlobe,
  LuImage,
  LuListChecks,
  LuMonitor,
  LuMousePointer2,
  LuMousePointerClick,
  LuSettings2,
  LuShieldQuestion,
  LuSparkles,
  LuSquarePen,
  LuUsersRound
} from 'react-icons/lu'
import { PiEyes } from 'react-icons/pi'
import { TbBrowser, TbDots, TbFileText, TbMoodConfuzed, TbTerminal2 } from 'react-icons/tb'
import type { AssistantProcessIconKind } from './types'
import './activity.css'

const icons: Record<AssistantProcessIconKind, IconType> = {
  terminal: TbTerminal2,
  computer: LuMonitor,
  document: TbFileText,
  edit: LuSquarePen,
  search: HiOutlineMagnifyingGlass,
  knowledge: LuBookOpen,
  image: LuImage,
  generate: LuSparkles,
  web: LuGlobe,
  eye: LuEye,
  browser: LuMousePointerClick,
  extract: PiEyes,
  camera: LuCamera,
  scroll: LuArrowUpDown,
  window: TbBrowser,
  fetch: FaSpider,
  toolset_loading: HiOutlineWrench,
  skill_loading: FaBook,
  plan: LuListChecks,
  agent: LuUsersRound,
  memory: LuBrainCircuit,
  schedule: LuClock,
  config: LuSettings2,
  question: TbMoodConfuzed,
  waiting: LuShieldQuestion,
  retry: HiArrowPath,
  compaction: LuArchive,
  default: TbDots
}

export default function ActivityIcon({
  iconKind,
  active = false
}: {
  iconKind: AssistantProcessIconKind
  active?: boolean
}) {
  const Icon = icons[iconKind]
  return (
    <span
      aria-hidden
      className="nc-activity-icon"
      data-process-icon-kind={iconKind}
      data-active={active || undefined}
    >
      <Icon />
      {iconKind === 'computer' && <LuMousePointer2 fill="currentColor" />}
      {iconKind === 'window' && <TbBrowser />}
      {iconKind === 'knowledge' && active && <LuBookOpen />}
    </span>
  )
}
