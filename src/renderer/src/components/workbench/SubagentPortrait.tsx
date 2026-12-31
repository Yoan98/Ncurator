import { partnerColors } from './partnerColors'
import { profiles, type AvatarAppearance } from './partnerProfiles'

type Pose = 'idle' | 'waiting' | 'dispatch' | 'inspect' | 'success' | 'failure'

function Eye({ pose, small }: { pose: Pose; small: boolean }) {
  if (pose === 'success' || pose === 'failure')
    return (
      <path
        className={pose === 'failure' ? 'nc-subagent-down' : undefined}
        d={pose === 'success' ? 'M-8 3Q0-11 9 3' : 'M-8 1Q-2 7 7 4'}
        stroke="#151735"
        strokeWidth="5.6"
        strokeLinecap="round"
        fill="none"
      />
    )
  const y = pose === 'inspect' ? -2 : pose === 'waiting' || pose === 'dispatch' ? -4 : 0
  return <circle className="nc-subagent-pupil" cx="4.6" cy={y} r={small ? 8 : 6.5} fill="#151735" />
}

export function SubagentPortrait({
  shape,
  color,
  small = true,
  pose = 'idle'
}: AvatarAppearance & { small?: boolean; pose?: Pose }) {
  const { body, farEar, arm, lens } = profiles[shape]
  const [x, y, scale] = lens
  const fill = partnerColors[color]
  return (
    <g transform={pose === 'waiting' ? 'rotate(-9 50 50)' : undefined}>
      {farEar && (
        <>
          <path d={farEar} fill={fill} />
          <path d={farEar} fill="#151735" opacity=".14" />
        </>
      )}
      <path d={body} fill={fill} />
      <g className="nc-partner-avatar-orbit">
        <path
          d={arm}
          stroke="#2345D0"
          strokeWidth={small ? 9.7 : 7.5}
          strokeLinecap="round"
          fill="none"
        />
        <g transform={`translate(${x} ${y}) scale(${scale * (small ? 0.94 : 0.89)} ${scale})`}>
          <path
            fill="#2345D0"
            d="M-24 0C-24-14-14-25-1-25C9-25 14-20 21-27 C25-31 30-25 26-21 C21-16 20-15 22-10 C28 8 17 25 1 25 C-14 25-24 14-24 0Z"
          />
          <ellipse cx=".8" rx="15.7" ry="17.1" fill="#FFFEFC" />
          <Eye pose={pose} small={small} />
        </g>
      </g>
    </g>
  )
}
