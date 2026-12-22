import { t } from '../i18n'
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { App, Tooltip } from 'antd'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import supportedLanguages from 'react-syntax-highlighter/dist/esm/languages/prism/supported-languages'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import {
  HiOutlineCheck,
  HiOutlineCodeBracket,
  HiOutlineDocumentText,
  HiOutlineSquare2Stack
} from 'react-icons/hi2'
import type { MarkdownLinkAccessEntry } from '../../../shared/types'
import { splitStableMarkdown } from '../../../shared/streamingMarkdown'
import {
  fenceStateOf,
  pickHighlightLanguage,
  resolveCodeLanguage,
  type FenceState
} from '../../../shared/markdownCodeBlock'
import { workbenchSelectors } from '../testing/selectors'
import {
  findMarkdownLinkAccess,
  normalizeRefMarkdownLinks,
  repairInlineCodeWrappedNcuratorLinks,
  repairMarkdownLinkDestinations,
  renderReferenceIcon,
  resolveMarkdownLinkForRender,
  transformAssistantMarkdownUrl,
  type OpenableMarkdownReference
} from './markdownReference'
import MarkdownImage, { type MarkdownPreviewImage } from './markdownImage'
import VideoPreview from './media/VideoPreview'
import InlineAudioBar from './media/InlineAudioBar'
import { isVideoPreviewSource } from '../../../shared/preview'
import { isAudioPreviewSource } from '../../../shared/audioFiles'
import { resolveMarkdownImageLocalPath } from '../../../shared/markdownImagePath'
import remarkGfmNoAutolink from './remarkGfmNoAutolink'
import { useAppearance } from '../contexts/AppearanceContext'
import { useTypewriterText } from '../utils/streamingTypewriter'

interface MarkdownRendererProps {
  content: string
  className?: string
  variant?: 'default' | 'thought'
  linkAccess?: MarkdownLinkAccessEntry[]
  /** Path of the Markdown file being rendered; enables relative image sources. */
  sourceFilePath?: string
  /** Text is still arriving: render closed blocks once, type out the tail. */
  streaming?: boolean
  /** This block is the live tail of a running turn: paint the breathing dot after it. */
  liveTail?: boolean
  onOpenReference?: (reference: OpenableMarkdownReference) => void
  onOpenImage?: (image: MarkdownPreviewImage) => void
}

/** 高亮器当前实际注册的语言 id（refractor 的官方表）。 */
const SUPPORTED_LANGUAGE_IDS: ReadonlySet<string> = new Set(supportedLanguages as string[])

/**
 * 代码块内容所在的原始 Markdown。remark 的代码节点 value 永远以换行收尾，
 * 区分不了围栏是否已闭合；只有 position 切片保留原始围栏行。稳定块与流式
 * 尾段各传自己的文本，所以由 MarkdownSegment 用 Context 下发，而不是闭包。
 */
const MarkdownSourceContext = React.createContext('')

type MarkdownHastElement = NonNullable<ExtraProps['node']>

/**
 * 清掉高亮主题写在 pre 上的内联几何与底色：外壳负责描边/圆角/底色，
 * base.css 的 `pre.markdown-code-block` 规则负责内边距、滚动与排版。
 */
const CODE_PRE_INLINE_STYLE = {
  margin: 0,
  padding: 0,
  border: 0,
  borderRadius: 0,
  background: 'transparent',
  color: 'inherit',
  fontFamily: 'inherit',
  fontSize: 'inherit',
  lineHeight: 'inherit',
  direction: 'inherit',
  textAlign: 'inherit',
  whiteSpace: 'pre',
  wordSpacing: 'normal',
  wordBreak: 'normal',
  tabSize: 2,
  textShadow: 'none',
  overflow: 'auto'
}

/**
 * 清掉高亮主题写在 code 上的内联底色/边框/圆角/text-shadow；字号、行高、
 * 字体与内边距由 base.css 统一。token 颜色仍由主题的 span 内联样式给出。
 */
const CODE_TAG_INLINE_STYLE = {
  background: 'transparent',
  color: 'inherit',
  border: 0,
  borderRadius: 0,
  textShadow: 'none',
  whiteSpace: 'pre'
}

/** 复制成功后图标保持对勾的时长。 */
const CODE_COPY_FEEDBACK_MS = 2000

const isCodeElement = (child: MarkdownHastElement['children'][number]): child is Extract<MarkdownHastElement['children'][number], { type: 'element' }> =>
  child.type === 'element' && child.tagName === 'code'

type CodeBlockContent = {
  /** 代码原文，已去掉 remark 固定追加的末尾换行。 */
  text: string
  /** 围栏语言标记（原样）；无标记、缩进代码块为 null。 */
  rawTag: string | null
  /** 围栏闭合状态；非围栏代码块（缩进）为 none。 */
  fence: FenceState
}

const readCodeBlockContent = (
  node: MarkdownHastElement | undefined,
  source: string
): CodeBlockContent | null => {
  if (!node) return null
  const codeElement = node.children.find(isCodeElement)
  if (!codeElement) return null

  const classNames = Array.isArray(codeElement.properties.className)
    ? codeElement.properties.className.map((name) => String(name))
    : typeof codeElement.properties.className === 'string'
      ? [codeElement.properties.className]
      : []
  const languageClass = classNames.find((name) => name.startsWith('language-'))
  const rawTag = languageClass ? languageClass.slice('language-'.length) : null

  const raw = codeElement.children
    .map((child) => (child.type === 'text' ? child.value : ''))
    .join('')
  const text = raw.replace(/\n$/, '')

  const start = node.position?.start.offset
  const end = node.position?.end.offset
  const slice =
    typeof start === 'number' && typeof end === 'number' ? source.slice(start, end) : ''
  return { text, rawTag, fence: fenceStateOf(slice) }
}

type MarkdownCodeBlockProps = {
  node?: MarkdownHastElement
  /** 流式尾段：不做语法高亮；未闭合或缩进块也不显示复制键。 */
  deferHeavy: boolean
  codeTheme: 'light' | 'dark'
}

/**
 * Markdown 代码块的唯一外壳：头部行（图标 + 语言名 + 复制键）与下方代码区。
 * 有语言、无语言、闭合、未闭合走同一结构，头部只写一次。
 */
const MarkdownCodeBlock: React.FC<MarkdownCodeBlockProps> = ({ node, deferHeavy, codeTheme }) => {
  const source = useContext(MarkdownSourceContext)
  const block = readCodeBlockContent(node, source)
  if (!block) return null

  const language = resolveCodeLanguage(block.rawTag)
  const label =
    language.kind === 'plain' ? t(($) => $.workbench.plainTextCode) : language.displayName
  // 流式尾段不做语法着色（WB-COMPOSER-003-AC10）；围栏闭合后头部可复制，
  // 收口后整段走稳定块解析，同一外壳里着色。未闭合围栏不做高亮也不给复制键。
  const finished = block.fence === 'closed'
  const highlightLanguage =
    finished && !deferHeavy && language.kind === 'named'
      ? pickHighlightLanguage(language.highlightCandidates, (id) => SUPPORTED_LANGUAGE_IDS.has(id))
      : null
  // 缩进代码块没有围栏可等：流式尾段先不给复制，收口后正常提供。
  const showCopy = finished || (block.fence === 'none' && !deferHeavy)
  const LangIcon = language.kind === 'plain' ? HiOutlineDocumentText : HiOutlineCodeBracket

  return (
    <div className="markdown-code-shell" data-testid={workbenchSelectors.codeBlock}>
      <div className="markdown-code-header">
        <span className="markdown-code-lang" data-testid={workbenchSelectors.codeBlockLanguage}>
          <span className="markdown-code-lang-icon" aria-hidden="true">
            <LangIcon />
          </span>
          <span className="markdown-code-lang-name">{label}</span>
        </span>
        {showCopy ? <CodeBlockCopyButton text={block.text} /> : null}
      </div>
      {highlightLanguage ? (
        <SyntaxHighlighter
          style={codeTheme === 'dark' ? oneDark : oneLight}
          language={highlightLanguage}
          PreTag="pre"
          className="markdown-code-block"
          customStyle={CODE_PRE_INLINE_STYLE}
          codeTagProps={{ style: CODE_TAG_INLINE_STYLE }}
        >
          {block.text}
        </SyntaxHighlighter>
      ) : (
        <pre className="markdown-code-block">
          <code>{block.text}</code>
        </pre>
      )}
    </div>
  )
}

const CodeBlockCopyButton: React.FC<{ text: string }> = ({ text }) => {
  const { message } = App.useApp()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
    },
    []
  )

  return (
    <Tooltip title={copied ? t(($) => $.common.copied) : t(($) => $.workbench.copyCode)}>
      <button
        type="button"
        className="markdown-code-copy"
        aria-label={t(($) => $.workbench.copyCode)}
        data-testid={workbenchSelectors.codeBlockCopy}
        data-copied={copied ? 'true' : undefined}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => {
              setCopied(true)
              if (timerRef.current !== null) window.clearTimeout(timerRef.current)
              timerRef.current = window.setTimeout(() => {
                timerRef.current = null
                setCopied(false)
              }, CODE_COPY_FEEDBACK_MS)
              void message.success(t(($) => $.common.copied))
            },
            () => {
              void message.error(t(($) => $.workbench.couldNotCopy))
            }
          )
        }}
      >
        {copied ? <HiOutlineCheck aria-hidden="true" /> : <HiOutlineSquare2Stack aria-hidden="true" />}
      </button>
    </Tooltip>
  )
}

type ComponentOptions = {
  linkAccess?: MarkdownLinkAccessEntry[]
  sourceFilePath?: string
  onOpenReference?: (reference: OpenableMarkdownReference) => void
  onOpenImage?: (image: MarkdownPreviewImage) => void
  /** Streaming tail: skip syntax highlighting and image loading until closed. */
  deferHeavy?: boolean
  /** 代码块高亮主题需跟页面明暗同步，否则暗色下会出现亮底代码块。 */
  codeTheme?: 'light' | 'dark'
}

const createMarkdownComponents = (options: ComponentOptions): Components => ({
  p({ children, node }) {
    // Videos (up to ~560px) and compact audio bars sit in a message as blocks, not inline.
    const hasMedia = node?.children.some(
      (child) =>
        child.type === 'element' &&
        child.tagName === 'img' &&
        typeof child.properties.src === 'string' &&
        (isVideoPreviewSource(child.properties.src) || isAudioPreviewSource(child.properties.src))
    )
    return hasMedia ? <div>{children}</div> : <p>{children}</p>
  },
  pre({ node }) {
    return (
      <MarkdownCodeBlock
        node={node}
        deferHeavy={Boolean(options.deferHeavy)}
        codeTheme={options.codeTheme === 'dark' ? 'dark' : 'light'}
      />
    )
  },
  code(props) {
    // 仅行内代码走这里；块级代码由上方 pre 外壳按原始 hast 子节点自行渲染。
    return <code className="markdown-inline-code">{props.children}</code>
  },
  a({ href, children }) {
    const label = String(children)
    const resolved = resolveMarkdownLinkForRender({
      href,
      linkAccess: options.linkAccess,
      label
    })

    if (resolved.mode === 'unavailable') {
      return (
        <span
          className="markdown-reference-unavailable"
          title={t(($) => $.common.linkUnavailable)}
          data-ref-access-status="unavailable"
        >
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
        </span>
      )
    }

    if (resolved.mode === 'openable') {
      const { reference } = resolved
      return (
        <a
          href={href}
          className="markdown-reference-link"
          data-ref-path={reference.path}
          data-ref-resource-type={reference.resourceType}
          onClick={(event) => {
            // 即使回调缺失也要拦住默认导航，避免 Electron 整页闪白
            event.preventDefault()
            if (!options.onOpenReference) return
            options.onOpenReference(reference)
          }}
        >
          <span className="markdown-reference-icon">
            {renderReferenceIcon({
              resourceType: reference.resourceType,
              path: reference.path
            })}
          </span>
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
        </a>
      )
    }

    return (
      <a
        href={resolved.href}
        className="markdown-normal-link"
        target="_blank"
        rel="noopener noreferrer"
      >
        {children}
      </a>
    )
  },
  img({ src, alt, title }) {
    if (options.deferHeavy) {
      // The destination may still be half-typed; never probe the disk for it.
      return (
        <span className="markdown-image-pending" title={title}>
          {alt || t(($) => $.editors.image)}
        </span>
      )
    }
    const access = findMarkdownLinkAccess(options.linkAccess, src || '')
    if (src && (isVideoPreviewSource(src) || isAudioPreviewSource(src))) {
      const source =
        /^https:\/\//iu.test(src)
          ? src
          : resolveMarkdownImageLocalPath(options.sourceFilePath || '', src)
      if (source && isAudioPreviewSource(source))
        return <InlineAudioBar source={source} name={alt} />
      if (source)
        return (
          <VideoPreview
            source={source}
            name={alt}
            inline
            unavailable={access?.accessStatus === 'unavailable'}
          />
        )
    }
    return (
      <MarkdownImage
        src={src}
        alt={alt}
        title={title}
        sourceFilePath={options.sourceFilePath}
        unavailable={access?.accessStatus === 'unavailable'}
        onOpen={options.onOpenImage}
      />
    )
  },
  table({ children }) {
    return (
      <div className="markdown-table-wrap">
        <table>{children}</table>
      </div>
    )
  }
})

const MarkdownSegment: React.FC<{ text: string; components: Components }> = ({
  text,
  components
}) => (
  <MarkdownSourceContext.Provider value={text}>
    <ReactMarkdown
      remarkPlugins={[remarkGfmNoAutolink, [remarkMath, { singleDollarTextMath: false }] as const]}
      rehypePlugins={[rehypeKatex]}
      urlTransform={transformAssistantMarkdownUrl}
      components={components}
    >
      {text}
    </ReactMarkdown>
  </MarkdownSourceContext.Provider>
)

/** Closed blocks are parsed once; re-renders only happen when they grow. */
const StableMarkdownSegment = React.memo(MarkdownSegment)

const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  content,
  className,
  variant = 'default',
  linkAccess,
  sourceFilePath,
  streaming = false,
  liveTail = false,
  onOpenReference,
  onOpenImage
}) => {
  const normalizedContent = useMemo(
    () =>
      repairMarkdownLinkDestinations(
        normalizeRefMarkdownLinks(repairInlineCodeWrappedNcuratorLinks(content))
      ),
    [content]
  )

  const codeTheme = useAppearance().resolved
  const split = useMemo(
    () =>
      streaming ? splitStableMarkdown(normalizedContent) : { stable: normalizedContent, tail: '' },
    [normalizedContent, streaming]
  )
  const displayedTail = useTypewriterText(split.tail, streaming)

  // Component identity must stay stable across renders: react-markdown turns this
  // map into element types, so a new map remounts the whole subtree (and re-reads
  // images) on every streamed token.
  const { full, light } = useMemo(
    () => ({
      full: createMarkdownComponents({
        linkAccess,
        sourceFilePath,
        onOpenReference,
        onOpenImage,
        codeTheme
      }),
      light: createMarkdownComponents({
        linkAccess: undefined,
        sourceFilePath,
        onOpenReference,
        onOpenImage,
        deferHeavy: true,
        codeTheme
      })
    }),
    [linkAccess, sourceFilePath, onOpenReference, onOpenImage, codeTheme]
  )

  return (
    <div
      className={`markdown-body ${variant === 'thought' ? 'markdown-body--thought' : ''} ${className || ''}`}
      data-live-tail={liveTail ? 'true' : undefined}
    >
      {split.stable ? <StableMarkdownSegment text={split.stable} components={full} /> : null}
      {displayedTail ? (
        <div className="markdown-stream-tail">
          <MarkdownSegment text={displayedTail} components={light} />
        </div>
      ) : null}
    </div>
  )
}

export default React.memo(MarkdownRenderer)