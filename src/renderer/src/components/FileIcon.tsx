import type { ReactNode } from 'react'
import { LuGlobe } from 'react-icons/lu'
import { getFileIconKind, type FileIconKind } from '../../../shared/fileIconKind'

type FileIconProps = {
  name?: string
  extension?: string
  kind?: FileIconKind
  expanded?: boolean
  className?: string
}

const paper = (
  <>
    <path d="M3 2.9A1.65 1.65 0 0 1 4.65 1.25h5.8l4.55 4.5V15a1.75 1.75 0 0 1-1.75 1.75h-8.5A1.75 1.75 0 0 1 3 15Z" />
    <path
      d="M10.25 1.4v3.2c0 .78.63 1.4 1.4 1.4h3.2Z"
      fill="var(--notion-page)"
      opacity=".46"
      stroke="none"
    />
  </>
)
const media = <rect x="1.45" y="2.85" width="15.1" height="12.3" rx="1.9" />

// Draw the marks as paths so the 16px tabs never depend on small-font rendering.
const glyph = (shape: ReactNode, mark: ReactNode) => (
  <>
    {shape}
    <g color="var(--notion-page)" fill="currentColor" stroke="none">
      {mark}
    </g>
  </>
)
const icons = {
  pdf: glyph(
    paper,
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="1.23"
      d="M5.44 13.37c-.97-1.25 3.24-3.01 5.95-2.89 2.54.11 1.31 2.59-.66.79C8.9 9.6 7.49 5.67 8.63 5.54c1.75-.18-.37 5.49-1.72 7.16-.57.71-1.14 1.09-1.47.67Z"
    />
  ),
  docx: glyph(
    paper,
    <path d="M4.51 7.95h1.77l1 4.34L8.3 8.15h1.42l1.03 4.14.98-4.34h1.76l-1.71 6.15H9.96L9 10.42 8.04 14.1H6.23Z" />
  ),
  xlsx: glyph(
    paper,
    <path d="M5.6 7.95h2.16L9 10.02l1.22-2.07h2.15l-2.23 3.02 2.34 3.21h-2.19L9 11.96l-1.31 2.22H5.52l2.33-3.2Z" />
  ),
  ppt: glyph(
    paper,
    <path
      fillRule="evenodd"
      d="M6.55 7.8h3.05c3.35 0 3.35 4.47.01 4.47H8.34v2H6.55Zm1.79 1.41v1.66h1.03c1.19 0 1.19-1.66 0-1.66Z"
    />
  ),
  txt: glyph(paper, <path stroke="currentColor" d="M6 8.25h6M6 10.85h6M6 13.45h3.7" />),
  csv: glyph(
    paper,
    <path
      stroke="currentColor"
      strokeWidth="1.5"
      d="M6.1 8.3h.7m2.6 0h2.35M6.1 11h.7m2.6 0h2.35m-5.65 2.7h.7m2.6 0h2.35"
    />
  ),
  code: glyph(
    paper,
    <path
      stroke="currentColor"
      fill="none"
      d="m7 8.96-2 1.87 2 1.86m4-3.73 2 1.87-2 1.86m-1.26-4.9-1.45 6"
    />
  ),
  archive: glyph(
    paper,
    <>
      <path d="M6.65 1.93h1.6v1.56h-1.6zm1.6 1.56h1.6v1.56h-1.6zm-1.6 1.56h1.6v1.56h-1.6zm1.6 1.56h1.6v1.56h-1.6zm-1.6 1.56h1.6v1.56h-1.6z" />
      <path stroke="currentColor" fill="none" d="M7.2 10.75h2.1l.37 2.85H6.83Z" />
    </>
  ),
  file: paper,
  markdown: glyph(
    <rect x="1.03" y="3.38" width="15.94" height="11.24" rx="1.8" />,
    <path
      stroke="currentColor"
      fill="none"
      strokeWidth="1.48"
      d="M4 11.35v-4.7l2.45 3.07L8.9 6.65v4.7M12.84 6.65v4.7m-1.68-1.67 1.68 1.67 1.68-1.67"
    />
  ),
  image: glyph(
    media,
    <>
      <path d="M1.8 13.5 6.5 8.3q.63-.69 1.3.05l3.19 3.41 1.77-1.94q.63-.68 1.28.06l2.3 2.63v.53q0 2.13-2.13 2.13H3.9q-2.1 0-2.1-1.67Z" />
      <circle cx="12.45" cy="6.55" r="1.57" />
    </>
  ),
  video: glyph(
    media,
    <path d="M7.05 6.33a.52.52 0 0 1 .79-.45l4.52 2.64q.82.49 0 .96l-4.52 2.64a.52.52 0 0 1-.79-.45Z" />
  ),
  audio: glyph(
    <rect x="1.75" y="1.75" width="14.5" height="14.5" rx="3.75" />,
    <>
      <path
        stroke="currentColor"
        strokeWidth="1.45"
        fill="none"
        d="M7.2 12.75V6.2L13 5v6.5M7.2 8.25l5.8-1.2"
      />
      <ellipse cx="5.85" cy="12.65" rx="2" ry="1.63" />
      <ellipse cx="11.65" cy="11.45" rx="2" ry="1.63" />
    </>
  ),
  html: glyph(
    <rect x="1.45" y="2.5" width="15.1" height="13" rx="1.85" />,
    <path
      stroke="currentColor"
      fill="none"
      d="M1.8 6h14.4M4.1 4.25h.1m2.17 0h.1M7.4 8.7l-2.2 2.1 2.2 2.1m3.2-4.2 2.2 2.1-2.2 2.1"
    />
  )
} satisfies Record<Exclude<FileIconKind, 'directory' | 'web'>, ReactNode>

function Folder({ expanded }: { expanded: boolean }) {
  return (
    <>
      <path
        transform={expanded ? 'translate(.15 0) scale(.89 1)' : undefined}
        fill="color-mix(in srgb,currentColor 68%,var(--notion-page))"
        strokeWidth="1.15"
        d="M1.3 13.5V4.25c0-.96.72-1.78 1.78-1.78h3.27q.8 0 1.44.72l1.14 1.27h5.83c1.08 0 1.94.78 1.94 1.9v7.14a1.9 1.9 0 0 1-1.9 1.9H3.2a1.9 1.9 0 0 1-1.9-1.9Z"
      />
      <path
        fill="var(--nc-folder-front)"
        d={
          expanded
            ? 'M1.58 14.28 3.5 8.36a1.7 1.7 0 0 1 1.64-1.2h10.71c.84 0 1.24.68.98 1.46l-1.64 5.25a2.05 2.05 0 0 1-2 1.53H3.15q-1.17 0-1.57-1.12Z'
            : 'M1.3 6.45h15.4v7.05a1.9 1.9 0 0 1-1.9 1.9H3.2a1.9 1.9 0 0 1-1.9-1.9Z'
        }
      />
    </>
  )
}

export default function FileIcon({
  name = '',
  extension,
  kind = getFileIconKind(name, extension),
  expanded = false,
  className
}: FileIconProps) {
  const props = {
    'aria-hidden': true,
    'data-file-icon': kind,
    className: className || (kind === 'directory' ? 'size-[16px] shrink-0' : 'size-[18px] shrink-0')
  }
  if (kind === 'web') return <LuGlobe {...props} strokeWidth={1.7} />
  return (
    <svg
      {...props}
      viewBox="0 0 18 18"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === 'directory' ? <Folder expanded={expanded} /> : icons[kind]}
    </svg>
  )
}
