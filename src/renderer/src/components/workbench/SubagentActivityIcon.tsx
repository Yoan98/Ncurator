import { PartnerPortrait } from './PartnerPortrait'
import { SubagentPortrait } from './SubagentPortrait'
import type { AvatarAppearance } from './partnerProfiles'
import { getSubagentAvatar } from './utils'
import './subagentActivity.css'

const marks = {
  dispatch: 'M83 4l-1 8M97 11l-6 5',
  success: 'M77 11l6 6L96 4',
  failure: 'M81 5l12 12M93 5L81 17'
}

export type SubagentAction = keyof typeof marks | 'checkProgress'

export function SubagentActivityIcon({
  action,
  active,
  parent,
  seed
}: {
  action: SubagentAction
  active: boolean
  parent?: AvatarAppearance | null
  seed?: string
}) {
  const child = seed ? getSubagentAvatar(seed) : undefined
  return (
    <span
      className="nc-activity-icon nc-subagent-icon"
      data-process-icon-kind={action}
      data-active={active || undefined}
      aria-hidden
    >
      <svg viewBox="0 0 100 100">
        {action === 'checkProgress' ? (
          <>
            {parent && (
              <g transform={child ? 'translate(-4 4) scale(.67)' : undefined}>
                <g className="nc-subagent-parent">
                  <PartnerPortrait {...parent} small watching />
                </g>
              </g>
            )}
            {child && (
              <g transform={parent ? 'translate(104 43) scale(-.5 .5)' : undefined}>
                <SubagentPortrait {...child} pose="inspect" />
              </g>
            )}
          </>
        ) : (
          <>
            <g transform="translate(-1 7) scale(.92)">
              <g className="nc-subagent-pose">
                {child && <SubagentPortrait {...child} pose={action} />}
              </g>
            </g>
            <path
              className="nc-subagent-mark"
              fill="none"
              stroke={action === 'failure' ? 'var(--notion-red)' : 'var(--notion-blue)'}
              strokeWidth="7"
              strokeLinecap="round"
              strokeLinejoin="round"
              d={marks[action]}
            />
          </>
        )}
      </svg>
    </span>
  )
}
