import { LuArchive } from 'react-icons/lu'
import type { AssistantProcessIconKind } from './types'
import './activity.css'

// Keep the 16px frame still. Each stroke owns its motion, independent of SVG child order.
const pad = 'M5 2.5h9l5 5V21H5zM14 3v5h5'
const paper = 'M18 9V5q0-2-2-2H6Q4 3 4 5v14q0 2 2 2h4'
const pen = 'M12.5 18.1l6.8-6.8a1.8 1.8 0 0 1 2.5 2.5L15 20.6l-3 .4z'
const screen = 'M5 4h14q3 0 3 3v10q0 3-3 3H5q-3 0-3-3V7q0-3 3-3Z'
const glass = 'M18.7 14.3a4.1 4.1 0 1 1-8.2 0 4.1 4.1 0 0 1 8.2 0ZM17.5 17.2l4 4'
const search = 'M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM14.5 14.5l5.5 5.5'
const slide = 'M2 4h20M4 4v12h16V4m-8 12v5m-4 0 4-3 4 3'
const bubble = 'M6 3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3Z'
const eye = 'M2 12q10-15 20 0-10 15-20 0z'
const shapes = {
  terminal: [screen + 'M6 9l3.5 3L6 15', ['keyblink', 'M12 15h5']],
  file: [pad, ['glow', 'M8.5 10h3'], ['glow', 'M8.5 13.7h7', 0.22], ['glow', 'M8.5 17.4h5', 0.44]],
  books: ['M3 5h4v15H3zM15 6l3-1 4 14-3 1z', ['buddy', 'M10 5h3v15h-3z']],
  web: ['M9 19A8.5 8.5 0 1 1 19 9M2.6 10.5H8m3-8Q4 9 10 19M11 2.5q3 3 3.4 5', ['scan', glass]],
  browser: [
    'M10 20H5q-2 0-2-2V6q0-2 2-2h14q2 0 2 2v4M3 8h18M6 6h.1m2.9 0h.1',
    ['clickAim', 'M13 13l8 3-3 1.2 2.5 3-1.9 1.4-2.4-3-1.7 2.2z']
  ],
  monitor: [
    'M3.5 4H20q1.5 0 1.5 2v9q0 2-1.5 2H4q-1.5 0-1.5-2V6Q2.5 4 3.5 4ZM9 21h6m-3-4v4',
    ['clickAim', 'M11 9l6 2-2.4 1.2 1.3 2-1.3.8-1.3-2-1.4 1.4Z']
  ],
  word: [pad, ['trace', 'M8 11l1.7 6 2.2-4.8 2 4.8 1.9-6']],
  wordEdit: [paper + 'M7 7l1.5 6 2.2-4 1.6 4 2-6', ['write', pen]],
  pdf: [
    'M6 3h9l5 5v11q0 2-2 2H6q-2 0-2-2V5q0-2 2-2M15 3v5h5',
    ['trace', 'M7 17Q14 7 11 7t5 9Q6 12 7 17Z']
  ],
  slides: [slide, ['trace', 'M7 13l3-4 3 2 4-4']],
  slidesEdit: ['M2 4h20M4 4v12h6m-2 0-3 5M20 4v4M8 8v4m3-2v2m3-5v4', ['write', pen]],
  sheet: [
    screen + 'M3 9h18M9 9v11M15 9v11M3 14.5h18',
    ['glow', 'M10.7 10.7h2.6v2.1h-2.6Z'],
    ['glow', 'M16.6 16h3.6v2.1h-3.6Z', 0.5]
  ],
  sheetEdit: ['M10 20H4q-1 0-1-1V5q0-1 1-1h15q1 0 1 1v3M3 9h14M9 4v16M3 14h9', ['write', pen]],
  people: [
    '',
    ['buddy', 'M12 9a3.4 3.4 0 1 1-6.8 0 3.4 3.4 0 1 1 6.8 0ZM2.5 20v-1.2q0-4 6-4t6 4V20'],
    ['buddy', 'M16 6a3.4 3.4 0 0 1 0 6.6M17 15q4.5.5 4.5 4.5', 0.27]
  ],
  progress: [
    'M10.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM2 19v-1q0-4 5-4t5 4v1',
    ['glow', 'M14 7h7'],
    ['glow', 'M14 12h5', 0.22],
    ['glow', 'M15 17h6', 0.44]
  ],
  photo: [
    screen + 'M3 16l5-5 8 9m-3-4 4-3 4 4',
    ['glide', 'M17 9a1.65 1.65 0 1 1-3.3 0 1.65 1.65 0 1 1 3.3 0Z']
  ],
  box: [
    'M3 7.5v10l9 4.5 9-4.5v-10M3 7.5l9 5 9-5m-9 5V22',
    ['inBox', 'M3 7.5l9-4.5 9 4.5M7.5 5.2l9 4.8']
  ],
  puzzle: [
    'M9 5H4v5a2.5 2.5 0 1 1 0 5v5h5a2.5 2.5 0 1 1 5 0h5v-5a2.5 2.5 0 1 0 0-5V5h-5',
    ['inBox', 'M9 5a2.5 2.5 0 1 1 5 0']
  ],
  list: [
    'M11 6h10M11 12h10M11 18h10',
    ['trace', 'M3 5l1.5 2L8 3.5'],
    ['trace', 'M3 11.5l1.5 2L8 10', 0.24],
    ['trace', 'M3 18l1.5 2L8 16.5', 0.48]
  ],
  brain: [
    'M12 4C9 1 5 3 5 7 1 8 2 14 4 15 3 20 10 23 12 19 15 23 21 20 20 15 23 12 22 8 19 7 19 3 15 1 12 4v15',
    ['glow', 'M5 7q0 3 3 3m12 5q-4 0-4-2'],
    ['glow', 'M4 15q4 0 4-2m11-6q0 3-3 3', 0.68]
  ],
  question: [bubble, ['buddy', 'M9.8 9a2.35 2.35 0 1 1 3.7 1.7L12 12m0 3v.1']],
  sliders: ['M3 7h18M3 17h18', ['tune', 'M9 4v6m1.1-6v6'], ['tune', 'M14 14v6m1.1-6v6', 0.9]],
  clock: ['M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 12l4 2', ['turnHand', 'M12 12V6']],
  shield: ['M12 2 4 5v6q0 7 8 11 8-4 8-11V5z', ['glow', 'M12 7v5m0 3v.5']],
  approval: ['M8 5H5v16h14V5h-3M9 3h6v4H9zM8 11h8', ['keyblink', 'M8 15h5']],
  inspect: ['M12 2 4 5v6q0 7 8 11 8-4 8-11V5z', ['glide', 'M7 11h10']],

  lens: ['', ['scan', search]],
  pen: ['M4 20h16', ['write', 'M4 17l1-4L16 2l4 4L9 17zM14 4l4 4']],
  fetch: [pad, ['glide', 'M12 10v7m-3-3 3 3 3-3']],
  navigate: ['M3 11a9 9 0 1 0 10-9', ['scan', 'M18 6l-4 8-8 4 4-8z']],
  tabs: ['M3 9v10q0 2 2 2h11', ['buddy', 'M7 4h14v13H7zM7 8h14']],
  look: [eye, ['tune', 'M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z']],
  extract: ['M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4', ['glide', 'M7 10h10m-10 4h7']],
  click: [
    'M4 10H2m8-6V2M4 4l2 2m9 0 2-2M5 15l-2 2',
    ['clickAim', 'M9 9l12 4-5 2 4 5-2 2-4-5-2 4z']
  ],
  camera: ['M3 7h4l2-3h6l2 3h4v13H3z', ['glow', 'M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z']],
  scroll: ['M6 10a6 6 0 0 1 12 0v5a6 6 0 0 1-12 0Z', ['glide', 'M12 8v4']],
  readout: [screen, ['glow', 'M6 9h12m-12 5h7']],
  stop: [screen, ['glow', 'M9 9h6v6H9z']],

  retry: ['', ['turnHand', 'M20 10a8 8 0 1 0 0 5M20 4v6h-6']],
  generate: ['M11 3 14 10 21 13 14 16 11 23 8 16 1 13 8 10Z', ['glow', 'M19 2v6m-3-3h6']],
  default: ['', ['glow', 'M5 12h.2'], ['glow', 'M12 12h.2', 0.2], ['glow', 'M19 12h.2', 0.4]]
} as const

const aliases = {
  computer: 'monitor',
  document: 'file',
  search: 'lens',
  knowledge: 'books',
  image: 'photo',
  edit: 'pen',
  eye: 'look',
  window: 'tabs',
  toolset_loading: 'box',
  skill_loading: 'puzzle',
  agent: 'people',
  memory: 'brain',
  plan: 'list',
  schedule: 'clock',
  config: 'sliders',
  waiting: 'shield'
} as const satisfies Record<
  Exclude<AssistantProcessIconKind, keyof typeof shapes | 'compaction'>,
  keyof typeof shapes
>
export type ActivityGlyph = keyof typeof shapes
type Stroke = readonly [effect: string, path: string, delay?: number]
type Glyph = readonly [outline: string, ...Stroke[]]

export default function ActivityIcon({
  iconKind,
  active = false
}: {
  iconKind: ActivityGlyph | AssistantProcessIconKind
  active?: boolean
}) {
  if (iconKind === 'compaction') {
    return (
      <span
        aria-hidden
        className="nc-activity-icon"
        data-process-icon-kind="compaction"
        data-active={active || undefined}
      >
        <LuArchive />
      </span>
    )
  }
  const name =
    iconKind in aliases ? aliases[iconKind as keyof typeof aliases] : (iconKind as ActivityGlyph)
  const [outline, ...parts]: Glyph = shapes[name]
  return (
    <span
      aria-hidden
      className="nc-activity-icon"
      data-process-icon-kind={iconKind}
      data-active={active || undefined}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {outline && <path d={outline} />}
        {parts.map(([effect, path, delay]) => (
          <path
            key={path}
            d={path}
            data-motion={effect}
            style={delay ? { animationDelay: '-' + delay + 's' } : undefined}
          />
        ))}
      </svg>
    </span>
  )
}
