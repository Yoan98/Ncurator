import type { CSSProperties } from 'react'
import type { PartnerAvatarColor, PartnerAvatarShape } from '../../../../shared/types'
import { PartnerPortrait } from './PartnerPortrait'
import { SubagentPortrait } from './SubagentPortrait'
import type { AvatarAppearance } from './partnerProfiles'

type PartnerAvatarProps = {
  shape: PartnerAvatarShape
  color: PartnerAvatarColor
  size?: number
  className?: string
  title?: string
  animationSeed?: string
  animated?: boolean
  unread?: boolean
  mood?: 'idle' | 'tickled'
}

export default function PartnerAvatar({
  shape,
  color,
  size = 28,
  title,
  className = '',
  animationSeed = shape + color,
  animated,
  unread,
  mood
}: PartnerAvatarProps) {
  const state = mood === 'tickled' ? 'tickled' : unread ? 'unread' : animated ? 'animated' : 'idle'
  const delay = Array.from(animationSeed).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 4300, 0)
  return (
    <div
      className={`nc-partner-avatar-stage nc-partner-avatar-${state} ${className}`}
      role="img"
      aria-hidden={title ? undefined : true}
      aria-label={title}
      style={{ width: size, height: size, '--nc-gaze-delay': `-${delay}ms` } as CSSProperties}
    >
      <div className="nc-partner-avatar-hop">
        <PartnerPortrait
          shape={shape}
          color={color}
          small={size <= 20}
          smiling={state === 'tickled'}
        />
      </div>
    </div>
  )
}

type RunnerProps = AvatarAppearance & {
  size: number
  running?: boolean
  waiting?: boolean
  completed?: boolean
}

export function SubagentAvatar({ shape, color, size, running, waiting, completed }: RunnerProps) {
  return (
    <span
      className={`nc-partner-avatar-stage nc-partner-runner${running ? ' nc-partner-avatar-animated' : ''}`}
      aria-hidden="true"
      style={{ width: size, height: size }}
    >
      <svg className="nc-partner-avatar-hop" viewBox="0 0 100 100">
        <SubagentPortrait
          shape={shape}
          color={color}
          small={size <= 20}
          pose={waiting ? 'waiting' : completed ? 'success' : 'idle'}
        />
      </svg>
    </span>
  )
}
