import { Tooltip } from 'antd'
import {
  HiMiniPause,
  HiMiniPlay,
  HiOutlineArrowUpRight,
  HiOutlineChatBubbleLeftEllipsis,
  HiOutlineChevronDown
} from 'react-icons/hi2'
import { LuBrackets, LuSquare, LuStepBack, LuStepForward } from 'react-icons/lu'
import { t } from '../../i18n'
import { VIDEO_RATES, clock, type Mark } from './videoNotes'

export type VideoTool = Mark['kind'] | 'text' | 'range'
type Props = {
  time: number
  duration: number
  paused: boolean
  rate: number
  tool: VideoTool | null
  ranging: boolean
  hasText: boolean
  locked: boolean
  onTool: (tool: VideoTool) => void
  onRate: (rate: number) => void
  onStep: (direction: number) => void
  onPlay: () => void
}

export default function VideoControls({
  time,
  duration,
  paused,
  rate,
  tool,
  ranging,
  hasText,
  locked,
  onTool,
  onRate,
  onStep,
  onPlay
}: Props) {
  const play = paused ? t(($) => $.editors.videoNotes.play) : t(($) => $.editors.videoNotes.pause)
  const back = t(($) => $.editors.videoNotes.back)
  const next = t(($) => $.editors.videoNotes.next)
  return (
    <div className="nc-video-controls">
      <div className="nc-video-clock">
        <span>{clock(time)}</span> / {clock(duration)}
      </div>
      <label className="nc-video-rate">
        {rate}×<HiOutlineChevronDown />
        <select
          aria-label={t(($) => $.editors.videoNotes.rate)}
          value={rate}
          onChange={(event) => onRate(Number(event.target.value))}
        >
          {VIDEO_RATES.map((value) => (
            <option key={value} value={value}>
              {value}×
            </option>
          ))}
        </select>
      </label>
      <div className="nc-video-transport">
        <Tooltip title={back}>
          <button type="button" aria-label={back} onClick={() => onStep(-1)}>
            <LuStepBack />
          </button>
        </Tooltip>
        <button type="button" aria-label={play} className="nc-video-play" onClick={onPlay}>
          {paused ? <HiMiniPlay /> : <HiMiniPause />}
        </button>
        <Tooltip title={next}>
          <button type="button" aria-label={next} onClick={() => onStep(1)}>
            <LuStepForward />
          </button>
        </Tooltip>
      </div>
      <div
        className="nc-video-annotation-tools"
        role="toolbar"
        aria-label={t(($) => $.editors.videoNotes.tools)}
      >
        {(
          [
            ['text', t(($) => $.editors.videoNotes.text), HiOutlineChatBubbleLeftEllipsis],
            ['rectangle', t(($) => $.editors.videoNotes.rectangle), LuSquare],
            ['arrow', t(($) => $.editors.videoNotes.arrow), HiOutlineArrowUpRight],
            ['range', t(($) => $.editors.videoNotes.range), LuBrackets]
          ] as const
        ).map(([name, label, Icon]) => (
          <Tooltip title={label} key={name} mouseEnterDelay={0.55}>
            <button
              type="button"
              aria-label={label}
              data-tool={name}
              aria-pressed={name === 'range' ? ranging : paused && tool === name}
              disabled={locked}
              onClick={() => onTool(name)}
            >
              <Icon />
              <span>{label}</span>
              {name === 'text' && hasText && !ranging && <i />}
            </button>
          </Tooltip>
        ))}
      </div>
    </div>
  )
}
