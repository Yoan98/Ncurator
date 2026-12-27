export const partnerColors = {
  black: '#373A53',
  brown: '#C29477',
  red: '#FF977C',
  orange: '#FFB94F',
  yellow: '#FFDB65',
  green: '#ADDA79',
  teal: '#82DBD4',
  blue: '#98A6FF',
  purple: '#C6ABFC',
  pink: '#F6A4CA',
  light_grey: '#CED6DF',
  dark_grey: '#838EA6'
} as const

// Stable storage keys keep each partner's chosen silhouette across devices.
const portraits = {
  circle: {
    body: 'M14 49 C9 35 17 24 33 23 C14 8 35 2 45 18 C39 -1 64 0 60 20 C76 9 94 26 86 44 C104 58 95 83 75 81 C63 97 37 97 25 83 C3 88 -6 59 14 49Z',
    lens: 'translate(6 8) scale(0.86)',
    x: 3.04,
    y: -3.41
  },
  rounded_square: {
    body: 'M5 59 C5 39 19 28 37 29 C48 29 50 23 57 17 C76 1 96 20 88 40 C108 68 79 91 45 91 C23 91 5 82 5 59Z',
    lens: 'translate(11 10) scale(0.85)',
    x: 4.62,
    y: 0.26
  },
  pill: {
    body: 'M5 56 C5 43 12 33 24 30 C17 8 46 4 50 24 C54 3 84 8 77 30 C89 34 95 44 95 58 C95 83 74 91 50 91 C26 91 5 83 5 56Z',
    lens: 'translate(4 10) scale(0.87)',
    x: -3.31,
    y: 3.47
  },
  hexagon: {
    body: 'M9 45 C11 32 10 11 20 10 C29 9 37 22 45 21 C48 20.6 53 20.6 56 21 C62 22 71 8 79 8 C88 8 87 29 90 44 C103 81 81 91 50 91 C21 91 -3 82 9 45Z',
    lens: 'translate(7 10) scale(0.86)',
    x: 0.32,
    y: -4.41
  },
  cloud: {
    body: 'M9 59 C9 40 21 28 42 27 C41 23 36 20 30 19 C15 17 25 3 38 10 C46 14 47 20 49 24 C55 9 66 3 74 6 C83 10 76 17 67 18 C61 19 57 22 56 27 C78 28 92 38 92 57 C92 81 78 93 51 93 C24 93 9 81 9 59Z',
    lens: 'translate(6 13) scale(0.86)',
    x: -4.51,
    y: -0.68
  },
  teardrop: {
    body: 'M4 59 C4 39 15 31 25 30 C23 10 50 1 64 17 C84 12 95 30 90 46 C108 66 91 90 71 83 C62 98 38 96 30 85 C14 91 4 80 4 59Z',
    lens: 'translate(7 7) scale(0.86)',
    x: 2.1,
    y: 3.57
  }
} as const

export function PartnerPortrait({
  shape,
  color,
  smiling = false,
  small = false
}: {
  shape: keyof typeof portraits
  color: keyof typeof partnerColors
  smiling?: boolean
  small?: boolean
}) {
  const face = portraits[shape]
  const fill = partnerColors[color]
  return (
    <svg width="100%" height="100%" viewBox="0 0 100 100" aria-hidden="true">
      <path fill={fill} d={face.body} />
      <g transform={face.lens}>
        <path
          fill="#2345D0"
          d="M4.5 55.5 C4.5 43.6 14.1 34 26 34 C32.4 34 35.7 37.4 39.1 37.4 C45.2 37.4 48.3 22.5 66.5 22.5 C77.5 22.5 79.5 28.2 89 21.8 C95.1 17.7 100 25.2 94 30.1 C91 32.55 88.1 32.9 90.4 37.7 C92.2 41.4 93 44.7 93 48.5 C93 62.86 81.36 74.5 67 74.5 C56.2 74.5 52.4 68 47.3 68 C42.2 68 38.4 77 26 77 C14.1 77 4.5 67.4 4.5 55.5Z"
        />
        <path
          fill="#FFFEFC"
          d="M12.8 55.5a13.2 13.2 0 1 0 26.4 0a13.2 13.2 0 1 0 -26.4 0ZM49.3 48.5a17.7 17.7 0 1 0 35.4 0a17.7 17.7 0 1 0 -35.4 0Z"
        />
        <g fill="#151735" className="partner-pupils" style={{ opacity: smiling ? 0 : undefined }}>
          <circle cx={26 + face.x} cy={55.5 + face.y} r={small ? 7.2 : 5.85} />
          <circle cx={67 + face.x * 1.42} cy={48.5 + face.y * 1.42} r={small ? 7.2 : 5.85} />
        </g>
        <path
          className="partner-smile"
          opacity={smiling ? 1 : 0}
          d="M20 57q6-8 12 0M61 50q6-8 12 0"
          stroke="#151735"
          strokeWidth="4"
          strokeLinecap="round"
          fill="none"
        />
      </g>
    </svg>
  )
}
