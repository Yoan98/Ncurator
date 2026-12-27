import type { CSSProperties } from 'react'
import type { PartnerAvatarColor, PartnerAvatarShape } from '../../../../shared/types'
import { PartnerPortrait, partnerColors } from './PartnerPortrait'

export const PARTNER_AVATAR_COLOR_HEX = partnerColors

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

type RunnerProps = {
  color: PartnerAvatarColor
  size: number
  running?: boolean
  waiting?: boolean
  completed?: boolean
}

export function SubagentAvatar({ color, size, running, waiting, completed }: RunnerProps) {
  const fill = partnerColors[color]
  const small = size <= 20
  return (
    <span
      className={`nc-partner-avatar-stage nc-partner-runner${running ? ' nc-partner-avatar-animated' : ''}`}
      aria-hidden="true"
      style={{ width: size, height: size }}
    >
      <svg className="nc-partner-avatar-hop" viewBox="0 0 100 100">
        <g transform={waiting ? 'rotate(-9 50 50)' : undefined}>
          <path
            fill={fill}
            d="M20 51C14 44 2 43 5 35C7 28 20 33 30 33C25 29 14 23 20 17C25 12 39 21 54 20C80 17 91 35 91 56C91 76 74 87 52 87C26 87 17 72 20 51Z"
          />
          <g className="nc-partner-avatar-orbit">
            <path
              d="M24 55Q37 52 53 53M73 31Q86 33 93 25"
              stroke="#2345D0"
              strokeWidth={small ? 10 : 8}
              fill="none"
              strokeLinecap="round"
            />
            <circle cx="71" cy="51" r={small ? 27 : 25} fill="#2345D0" />
            <circle cx="71" cy="51" r={small ? 18 : 17} fill="white" />
            {completed ? (
              <path
                d="M65 54q7-12 14 0"
                fill="none"
                stroke="#151735"
                strokeLinecap="round"
                strokeWidth="5"
              />
            ) : (
              <circle
                cx={running ? 76 : 71}
                cy={waiting ? 46 : 51}
                r={small ? 8 : 6.4}
                fill="#151735"
              />
            )}
          </g>
        </g>
      </svg>
    </span>
  )
}
