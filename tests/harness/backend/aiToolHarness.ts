import fs from 'node:fs/promises'
import path from 'node:path'
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableCell,
  TableRow,
  UnderlineType,
  WidthType
} from 'docx'

type TestDocxHeadingLevel = 1 | 2 | 3

type TestDocxRun = {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  color?: string
}

type TestDocxParagraph = {
  style?: string
  runs: TestDocxRun[]
}

type TestDocxCell = {
  paragraphs: TestDocxParagraph[]
}

export type TestDocxBlock =
  | {
      type: 'heading'
      text: string
      level?: TestDocxHeadingLevel
    }
  | {
      type: 'paragraph'
      text: string
    }
  | {
      type: 'table'
      rows: string[][]
    }

const toHeadingLevel = (level: TestDocxHeadingLevel | undefined) => {
  if (level === 2) return HeadingLevel.HEADING_2
  if (level === 3) return HeadingLevel.HEADING_3
  return HeadingLevel.HEADING_1
}

export type RichTestDocxBlock =
  | {
      type: 'heading'
      level?: TestDocxHeadingLevel
      paragraph: TestDocxParagraph
    }
  | {
      type: 'paragraph'
      paragraph: TestDocxParagraph
    }
  | {
      type: 'table'
      rows: TestDocxCell[][]
    }

const createTextRun = (run: TestDocxRun): TextRun =>
  new TextRun({
    text: run.text,
    bold: run.bold,
    italics: run.italic,
    underline: run.underline ? { type: UnderlineType.SINGLE } : undefined,
    color: run.color
  })

const createParagraph = (
  paragraph: TestDocxParagraph,
  heading?: ReturnType<typeof toHeadingLevel>
): Paragraph =>
  new Paragraph({
    heading,
    style: paragraph.style,
    children: paragraph.runs.map((run) => createTextRun(run))
  })

const toRichParagraph = (text: string): TestDocxParagraph => ({
  runs: [{ text }]
})

const toRichBlock = (block: TestDocxBlock): RichTestDocxBlock => {
  if (block.type === 'heading') {
    return {
      type: 'heading',
      level: block.level,
      paragraph: toRichParagraph(block.text)
    }
  }

  if (block.type === 'paragraph') {
    return {
      type: 'paragraph',
      paragraph: toRichParagraph(block.text)
    }
  }

  return {
    type: 'table',
    rows: block.rows.map((row) =>
      row.map((cellText) => ({
        paragraphs: [toRichParagraph(cellText)]
      }))
    )
  }
}

export const writeRichTestDocxFile = async (
  workspaceRoot: string,
  relativePath: string,
  blocks: readonly RichTestDocxBlock[]
): Promise<string> => {
  const filePath = path.join(workspaceRoot, relativePath)
  const children = blocks.map((block) => {
    if (block.type === 'heading') {
      return createParagraph(block.paragraph, toHeadingLevel(block.level))
    }

    if (block.type === 'paragraph') {
      return createParagraph(block.paragraph)
    }

    return new Table({
      width: {
        size: 100,
        type: WidthType.PERCENTAGE
      },
      rows: block.rows.map((row) => {
        return new TableRow({
          children: row.map((cell) => {
            return new TableCell({
              children: cell.paragraphs.map((paragraph) => createParagraph(paragraph))
            })
          })
        })
      })
    })
  })

  const document = new Document({
    sections: [
      {
        children
      }
    ]
  })

  const buffer = await Packer.toBuffer(document)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, buffer)
  return filePath
}

export const writeTestDocxFile = async (
  workspaceRoot: string,
  relativePath: string,
  blocks: readonly TestDocxBlock[]
): Promise<string> => {
  return await writeRichTestDocxFile(
    workspaceRoot,
    relativePath,
    blocks.map((block) => toRichBlock(block))
  )
}
