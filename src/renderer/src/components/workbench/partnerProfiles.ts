import type { PartnerAvatarColor, PartnerAvatarShape } from '../../../../shared/types'

export type AvatarAppearance = { shape: PartnerAvatarShape; color: PartnerAvatarColor }

type Profile = {
  name: string
  body: string
  farEar?: string
  arm: string
  lens: [x: number, y: number, scale: number]
}

// The storage keys predate the character designs.
export const profiles: Record<PartnerAvatarShape, Profile> = {
  circle: {
    name: 'Tuft',
    body: 'M15 48 C9 33 19 25 33 25 C23 21 11 15 17 9 C23 4 38 12 43 20 C36 5 45 1 54 8 Q61 14 59 21 C76 19 87 31 88 44 C90 60 94 71 80 80 Q74 85 65 85 C56 96 37 96 26 84 C6 87 0 62 15 48Z',
    arm: 'M22 59 C27 53 43 52 60 51',
    lens: [75, 49, 0.98]
  },
  rounded_square: {
    name: 'Bean',
    body: 'M6 61 C6 43 18 34 32 32 C43 30 47 25 53 18 C66 3 88 10 88 31 Q88 37 86 42 C94 52 93 67 83 76 C72 87 54 91 39 91 C17 91 6 80 6 61Z',
    arm: 'M24 62 Q36 54 60 53',
    lens: [76, 51, 0.97]
  },
  pill: {
    name: 'Mochi',
    farEar: 'M39 35 C35 13 51 4 62 11 C71 16 71 26 67 35Z',
    body: 'M10 59 Q10 40 29 31 C23 17 32 8 44 11 C53 13 57 22 55 28 Q82 26 88 46 C97 68 81 91 50 91 C25 91 10 80 10 59Z',
    arm: 'M24 59 Q35 54 58 55',
    lens: [74, 54, 0.97]
  },
  hexagon: {
    name: 'Kit',
    farEar: 'M38 30 C44 18 52 6 57 8 C62 9 64 22 68 32Z',
    body: 'M12 46 C17 35 19 32 20 23 C21 12 22 6 27 7 C35 8 44 22 49 24 Q68 23 80 35 C88 42 87 54 92 61 Q98 71 84 80 C71 90 58 92 43 91 Q17 90 11 71 Q7 60 12 46Z',
    arm: 'M24 56 Q40 50 60 51',
    lens: [76, 50, 0.98]
  },
  cloud: {
    name: 'Sprout',
    body: 'M10 59 Q10 33 40 28 Q36 23 25 22 C8 22 9 9 21 10 C32 11 41 17 45 24 C44 10 48 4 56 3 C64 2 68 11 59 16 Q52 20 52 27 C77 27 91 40 91 58 C91 81 71 93 49 93 C25 93 10 80 10 59Z',
    arm: 'M23 62 Q36 55 60 56',
    lens: [75, 55, 0.98]
  },
  teardrop: {
    name: 'Puff',
    body: 'M5 58 Q4 33 26 30 C25 12 46 4 60 17 C80 12 91 31 88 46 C95 56 95 68 88 77 Q83 84 70 83 C61 97 40 97 31 85 Q6 85 5 58Z',
    arm: 'M20 57 Q35 49 59 50',
    lens: [75, 49, 1]
  }
}
