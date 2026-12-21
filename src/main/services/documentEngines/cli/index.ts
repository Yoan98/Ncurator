import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { query, type ApiIndex } from '../api/query'
import { documentEngines, isDocumentEngine, type DocumentEngine } from '../commands'
import { configureRuntime, DocumentError, startScript } from '../runtime/file'

const directory = path.dirname(process.argv[1])
const index = (name: DocumentEngine): ApiIndex =>
  JSON.parse(readFileSync(path.join(directory, 'document-' + name + '.json'), 'utf8'))

const importLine = (name: DocumentEngine, root: string) =>
  'import { ' + root + " } from '@ncurator/" + name + "'"

function missingImport(error: Error) {
  if (!(error instanceof ReferenceError)) return
  const target = /^(\w+) is not defined$/u.exec(error.message)?.[1]
  if (!target) return
  const module = documentEngines.find((name) => index(name).root === target)
  return module ? { relatedApi: target, import: importLine(module, target) } : undefined
}

const examples = {
  word: "const doc = Document.create()\ndoc.addParagraph('项目进展')\nawait doc.saveAs('进展.docx')",
  excel:
    "const book = Workbook.create()\nconst sheet = book.sheets.add('数据')\nsheet.range('A1:B1').values = [['数量', 12]]\nawait book.saveAs('数据.xlsx')",
  ppt: "const ppt = Presentation.create()\nconst slide = ppt.slides.add()\nconst title = slide.addTextBox('项目进展', { x: 36, y: 36, width: 320, height: 48 })\ntitle.fontSize = 24\nawait ppt.saveAs('进展.pptx')",
  pdf: "const pdf = PDF.create()\nconst page = pdf.pages.add({ size: 'A4' })\npage.drawText('项目进展', { x: 36, y: 36, fontSize: 18 })\nawait pdf.saveAs('进展.pdf')"
}

const memberExamples = {
  word: {
    members: ['Document.find', 'TextMatches.one', 'TextRange.replace'],
    code: "const doc = Document.create(); doc.addParagraph('初稿'); doc.find('初稿').one().replace('定稿')"
  },
  excel: {
    members: ['Cell.formula', 'Cell.calculationState', 'Workbook.recalculate', 'Range.cells'],
    code: "const workbook = Workbook.create(); const sheet = workbook.sheets.add('数据'); sheet.cell('A1').formula = '=1+2'; await workbook.recalculate(); console.log(sheet.range('A1:B1').cells)"
  },
  ppt: {
    members: ['Slide.addChart'],
    code: "const ppt = Presentation.create(); ppt.slides.add().addChart({kind:'column',categories:['A','B'],series:[{name:'数量',values:[2,3]}]},{x:36,y:36,width:360,height:200})"
  },
  pdf: {
    members: ['Pages.copy'],
    code: "const source = PDF.create(); const page = source.pages.add({size:'A4'}); const result = PDF.create(); result.pages.copy(page)"
  }
}

const editExamples = {
  word: {
    members: ['Document.open', 'Document.save', 'Document.find', 'TextRange.replace'],
    code: "const doc = await Document.open('进展.docx'); doc.find('项目进展').one().replace('本周进展'); await doc.save()"
  },
  excel: {
    members: ['Workbook.open', 'Workbook.save', 'WorksheetCollection.get', 'Worksheet.cell'],
    code: "const book = await Workbook.open('数据.xlsx'); book.sheets.get('数据').cell('B2').value = 12; await book.save()"
  },
  ppt: {
    members: ['Presentation.open', 'Presentation.save', 'SlideCollection.get', 'Slide.duplicate'],
    code: "const ppt = await Presentation.open('进展.pptx'); ppt.slides.get(1).duplicate(); await ppt.save()"
  },
  pdf: {
    members: ['PDF.open', 'PDF.save', 'Pages.get', 'Pages.copy'],
    code: "const pdf = await PDF.open('进展.pdf'); pdf.pages.copy(pdf.pages.get(1)); await pdf.save()"
  }
}

function usage(name: DocumentEngine, header: string) {
  const range = {
    ppt: 'PPT 演示文稿，读写 .pptx',
    excel: 'Excel 工作簿，读写 .xlsx，读取 .xlsm、.xltx、.xltm',
    word: 'Word 文档，读写 .docx，读取 .doc',
    pdf: 'PDF 文档，读写 .pdf'
  }
  return [
    'ncurator-' + name + '  ' + range[name],
    '',
    'api [目标…] [--examples]  可查多个对象、成员或类型，省略目标列出索引，--examples 附示例',
    'inspect <文件>           查看结构与引用',
    'render <文件>            返回预览图路径',
    'check <文件>             查看诊断与检查范围',
    'run <脚本.mjs> [-- 参数…] 或 run -e <代码>  执行 JavaScript 模块',
    '',
    'inspect、render、check 可用 --ref <引用>，脚本用 .get(ref)。引用取自 inspect，文件变化后重新查询。',
    'inspect 和 check 用 --cursor <上次返回的游标> 续读，不与其他定位参数合用。',
    ...(name === 'ppt' || name === 'pdf'
      ? ['--page <页码> 按当前文件定位，从 1 开始。']
      : name === 'excel'
        ? ['--range <工作表!A1:B2> 按当前文件定位。']
        : [
            'render 可用 --page <页码> 预览单页，从 1 开始。',
            '表格段落的 cell 对应 doc.tables[tableIndex].cell(row, column)。'
          ]),
    ...(name === 'word' ? [] : ['集合用 get 读取，序号从 1 开始，支持 for…of。']),
    '相对文件路径以工作目录为准。',
    '',
    '修改已有文档时，用 SDK 打开原文件并用 save() 原位保存，以支持差异审核和回退。',
    '新建或另存文档用 saveAs(path)，目标路径须位于工作区、启动目录或引用目录。',
    '后续失败不撤销已保存的更改。',
    '',
    'ncurator-' + name + ' run -e "' + header + '; ' + examples[name].replaceAll('\n', '; ') + '"'
  ].join('\n')
}

async function run(url: string, args: string[]) {
  const inline = args[0] === '-e'
  const input = args[inline ? 1 : 0]
  if (!input || (!inline && path.extname(input) !== '.mjs'))
    throw new DocumentError('INVALID_SCRIPT')
  const rest = args.slice(inline ? 2 : 1)
  if (rest.length && rest.shift() !== '--') throw new DocumentError('INVALID_ARGUMENT')
  const file = path.resolve(inline ? '.' + randomUUID() + '.mjs' : input)
  const entry = pathToFileURL(file).href
  await startScript(url)
  process.argv = [process.execPath, file, ...rest]
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (inline && specifier === entry) return { url: entry, shortCircuit: true }
      if (specifier.startsWith('@ncurator/')) {
        const module = specifier.slice('@ncurator/'.length)
        if (isDocumentEngine(module)) return { url: 'ncurator:' + module, shortCircuit: true }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (inline && url === entry) return { format: 'module', shortCircuit: true, source: input }
      if (url.startsWith('ncurator:')) {
        const name = url.slice('ncurator:'.length)
        if (!isDocumentEngine(name)) throw new DocumentError('UNKNOWN_ENGINE')
        const { root } = index(name)
        const bundle = pathToFileURL(path.join(directory, 'document-' + name + '.js')).href
        return {
          format: 'module',
          shortCircuit: true,
          source:
            'import * as sdk from ' +
            JSON.stringify(bundle) +
            (name === 'pdf' ? '; await (sdk.prepare ?? sdk.default.prepare)()' : '') +
            '; export const ' +
            root +
            ' = sdk.' +
            root +
            ' ?? sdk.default.' +
            root
        }
      }
      return next(url, context)
    }
  })
  try {
    await import(/* @vite-ignore */ entry)
  } finally {
    hooks.deregister()
  }
}

async function readDocument(engine: DocumentEngine, file: string) {
  switch (engine) {
    case 'word':
      return (await import('../word')).Document.open(file)
    case 'ppt':
      return (await import('../ppt')).Presentation.open(file)
    case 'excel':
      return (await import('../excel')).Workbook.open(file)
    case 'pdf':
      return (await import('../pdf')).PDF.open(file)
  }
}

async function inspectFile(engine: DocumentEngine, command: string, args: string[]) {
  const [file, flag, value, ...rest] = args
  if (
    !file ||
    rest.length ||
    (flag !== undefined &&
      (!value ||
        !(
          flag === '--ref' ||
          (flag === '--cursor' && command !== 'render') ||
          (flag === '--page' && (engine === 'pdf' || engine === 'ppt')) ||
          (flag === '--page' && engine === 'word' && command === 'render') ||
          (flag === '--range' && engine === 'excel')
        )))
  )
    throw new DocumentError('INVALID_ARGUMENT')
  const filePath = path.resolve(file)
  const doc = await readDocument(engine, filePath)
  try {
    let ref = flag === '--ref' ? value : undefined
    if (flag === '--page' && 'paragraphs' in doc) {
      if (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value)))
        throw new DocumentError('INVALID_INDEX')
      return doc.render({ page: Number(value) })
    }
    if (flag === '--page' && 'pageRef' in doc) {
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value)))
        throw new DocumentError('INVALID_INDEX', {
          parameter: 'page',
          actual: value,
          min: 1,
          max: 'pages' in doc ? doc.pages.length : doc.slides.length
        })
      ref = doc.pageRef(Number(value))
    }
    if (flag === '--range' && 'rangeRef' in doc) ref = doc.rangeRef(value)
    if (command === 'inspect') {
      const version = doc.version()
      let offset = 0
      if (flag === '--cursor') {
        const parts = /^(\w+):(\d+)(?::(.+))?$/.exec(value)
        if (!parts || parts[1] !== version) throw new DocumentError('STALE_CURSOR')
        if (parts[3]) {
          if (engine !== 'excel' || !parts[3].startsWith(version + ':s') || !parts[3].includes('@'))
            throw new DocumentError('INVALID_CURSOR')
          ref = parts[3]
        }
        offset = Number(parts[2])
        if (!Number.isSafeInteger(offset)) throw new DocumentError('INVALID_CURSOR')
      }
      const result = await doc.inspect(ref, offset)
      const count =
        'pages' in result
          ? result.pages
          : 'slides' in result
            ? result.slides
            : 'paragraphs' in result
              ? result.paragraphs
              : 'sheets' in result
                ? result.sheets
                : undefined
      if (count && offset + 40 < count)
        return { ...result, version, cursor: version + ':' + (offset + 40) }
      return { ...result, version }
    }
    if (command === 'check') {
      const version = doc.version()
      let offset = 0,
        target = ref
      if (flag === '--cursor') {
        const parts = /^(\w+):check:(\d+):(.*)$/.exec(value)
        if (!parts || parts[1] !== version) throw new DocumentError('STALE_CURSOR')
        offset = Number(parts[2])
        if (!Number.isSafeInteger(offset)) throw new DocumentError('INVALID_CURSOR')
        target = parts[3] || undefined
      }
      const result = await doc.check(target)
      const count = result.issues.length
      if (offset > count) throw new DocumentError('INVALID_CURSOR')
      return {
        ...result,
        version,
        issues: result.issues.slice(offset, offset + 40),
        issueCount: count,
        ...(offset + 40 < count
          ? { cursor: version + ':check:' + (offset + 40) + ':' + (target ?? '') }
          : {})
      }
    }
    if (command === 'render') {
      if (ref) {
        const obj = doc.get(ref)
        if ('render' in obj) return { images: [await obj.render()] }
        if ('images' in obj && obj.images.length)
          return { images: await Promise.all(obj.images.map((img) => img.render())) }
        throw new DocumentError('UNSUPPORTED_TARGET')
      }
      if ('render' in doc) return doc.render()
      if ('pages' in doc || 'slides' in doc) {
        const pages = 'pages' in doc ? doc.pages : doc.slides
        const images: Array<{ index: number; path: string; width: number; height: number }> = []
        for (const page of pages) {
          images.push({ index: images.length + 1, ...(await page.render()) })
        }
        return { images }
      }
    }
    throw new DocumentError('UNSUPPORTED_OPERATION', command)
  } catch (error) {
    if (
      error instanceof DocumentError &&
      (error.code === 'STALE_REF' || error.code === 'STALE_CURSOR')
    ) {
      const position = engine === 'excel' ? '--range' : engine === 'word' ? undefined : '--page'
      throw new DocumentError(error.code, {
        ...error.details,
        parameter: flag,
        version: doc.version(),
        retry: 'inspect',
        position
      })
    }
    throw error
  } finally {
    if ('close' in doc) await doc.close()
  }
}

async function main() {
  const name = documentEngines.find((n) => process.env['NCURATOR_' + n.toUpperCase() + '_REQUEST'])
  if (!name) throw new DocumentError('RUN_CLOSED')
  const key = 'NCURATOR_' + name.toUpperCase() + '_REQUEST'
  const endpoint = process.env[key]!
  delete process.env[key]
  configureRuntime(endpoint)
  const [operation, ...args] = process.argv.slice(2)
  if (operation === 'run') return run(endpoint, args)
  if (!operation || operation === '--help' || operation === 'api') {
    const api = index(name)
    const header = importLine(name, api.root)
    const targets = args.filter((arg) => arg !== '--examples')
    const showExamples = args.includes('--examples')
    console.log(
      operation === 'api'
        ? [
            header,
            query(api, targets, showExamples ? [memberExamples[name], editExamples[name]] : []),
            ...(showExamples && !targets.length
              ? ['', '// 新建', examples[name], '', '// 续改', editExamples[name].code]
              : [])
          ].join('\n')
        : usage(name, header)
    )
    return
  }
  if (!['inspect', 'check', 'render'].includes(operation))
    throw new DocumentError('UNKNOWN_COMMAND', operation)
  console.log(JSON.stringify(await inspectFile(name, operation, args)))
}

void main().catch((reason: unknown) => {
  const error = reason instanceof Error ? reason : new Error(String(reason))
  console.error(
    JSON.stringify({
      code: error instanceof DocumentError ? error.code : 'SCRIPT_ERROR',
      ...(error instanceof DocumentError ? error.details : missingImport(error)),
      state: error instanceof DocumentError ? error.state : undefined,
      message: error.message,
      location: error.stack
        ?.split('\n')
        .find((line) => line.includes('.mjs:'))
        ?.trim()
    })
  )
  process.exitCode = 1
})
