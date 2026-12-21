import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const assertInside = (parent, child, label) => {
  const relative = path.relative(parent, child)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} resolved outside the staged package: ${child}`)
  }
}

const loadStageExport = async (stageRequire, stageNodeModules, specifier, exportName) => {
  const resolved = stageRequire.resolve(specifier)
  assertInside(stageNodeModules, resolved, specifier)
  const loaded = await import(pathToFileURL(resolved).href)
  const value = loaded[exportName] || loaded.default?.[exportName]
  if (typeof value !== 'function') {
    throw new Error(`${specifier} does not export ${exportName}`)
  }
  return value
}

const loadStageModule = (stageRequire, stageNodeModules, specifier) => {
  const resolved = stageRequire.resolve(specifier)
  assertInside(stageNodeModules, resolved, specifier)
  return stageRequire(resolved)
}

export const verifyStagedRuntime = async ({ stageDirectory, reportPath, rootDirectory }) => {
  const stageRoot = path.resolve(stageDirectory)
  const root = path.resolve(rootDirectory)
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  const stagePackagePath = path.join(stageRoot, 'package.json')
  const stageNodeModules = path.join(stageRoot, 'node_modules')
  const stageRequire = createRequire(stagePackagePath)

  if (report.target?.platform !== process.platform || report.target?.arch !== process.arch) {
    throw new Error(
      `runtime trace target ${report.target?.platform}-${report.target?.arch} does not match ${process.platform}-${process.arch}`
    )
  }

  for (const dependency of report.packages || []) {
    const manifestPath = path.join(
      stageNodeModules,
      ...String(dependency.name).split('/'),
      'package.json'
    )
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`traced runtime package is missing from stage: ${dependency.name}`)
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (String(manifest.version) !== String(dependency.version)) {
      throw new Error(
        `staged ${dependency.name} version ${manifest.version} does not match trace ${dependency.version}`
      )
    }
  }

  for (const required of report.requiredFiles || []) {
    const requiredPath = path.join(
      stageNodeModules,
      ...String(required.package).split('/'),
      ...String(required.path).split('/')
    )
    assertInside(stageNodeModules, requiredPath, required.id)
    if (!fs.existsSync(requiredPath) || !fs.statSync(requiredPath).isFile()) {
      throw new Error(`required staged runtime file is missing (${required.id}): ${requiredPath}`)
    }
  }

  const ffmpeg = loadStageModule(stageRequire, stageNodeModules, 'ffmpeg-static')
  const ffprobe = loadStageModule(stageRequire, stageNodeModules, '@ffprobe-installer/ffprobe').path
  for (const binary of [ffmpeg, ffprobe]) {
    assertInside(stageNodeModules, fs.realpathSync(binary), 'video preview binary')
    execFileSync(binary, ['-version'], { timeout: 10000, stdio: 'pipe', windowsHide: true })
  }

  const yaml = loadStageModule(stageRequire, stageNodeModules, 'yaml')
  const yamlRoundTrip = yaml.parse(yaml.stringify({ embedding: { model: 'runtime-smoke' } }))
  if (yamlRoundTrip?.embedding?.model !== 'runtime-smoke') {
    throw new Error('YAML staged runtime round trip failed')
  }

  const docxFixture = path.join(root, 'tests', 'fixtures', 'workspace', 'sample-edit.docx')
  const pdfFixture = path.join(root, 'tests', 'fixtures', 'workspace', '学习笔记', '深度学习.pdf')
  for (const fixture of [docxFixture, pdfFixture]) {
    if (!fs.existsSync(fixture)) throw new Error(`runtime loader fixture is missing: ${fixture}`)
  }

  const DocxLoader = await loadStageExport(
    stageRequire,
    stageNodeModules,
    '@langchain/community/document_loaders/fs/docx',
    'DocxLoader'
  )
  const PDFLoader = await loadStageExport(
    stageRequire,
    stageNodeModules,
    '@langchain/community/document_loaders/fs/pdf',
    'PDFLoader'
  )
  const docxDocuments = await new DocxLoader(docxFixture).load()
  const originalLog = console.log
  const originalWarn = console.warn
  let suppressedPdfWarnings = 0
  let pdfDocuments
  const filterPdfWarning =
    (fallback) =>
    (...values) => {
      if (values.some((value) => String(value).includes('font private use area'))) {
        suppressedPdfWarnings += 1
        return
      }
      fallback(...values)
    }
  try {
    console.log = filterPdfWarning(originalLog)
    console.warn = filterPdfWarning(originalWarn)
    pdfDocuments = await new PDFLoader(pdfFixture).load()
  } finally {
    console.log = originalLog
    console.warn = originalWarn
  }
  const assertDocuments = (documents, label) => {
    if (
      !Array.isArray(documents) ||
      documents.length === 0 ||
      !documents.some((document) => String(document?.pageContent || '').trim())
    ) {
      throw new Error(`${label} staged loader returned no text`)
    }
  }
  assertDocuments(docxDocuments, 'DOCX')
  assertDocuments(pdfDocuments, 'PDF')

  const ExcelJS = loadStageModule(stageRequire, stageNodeModules, 'exceljs')
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Smoke').getCell('A1').value = 'NCurator'
  const workbookBytes = await workbook.xlsx.writeBuffer()
  const loadedWorkbook = new ExcelJS.Workbook()
  await loadedWorkbook.xlsx.load(workbookBytes)
  if (loadedWorkbook.getWorksheet('Smoke')?.getCell('A1').value !== 'NCurator') {
    throw new Error('ExcelJS staged runtime round trip failed')
  }

  const formulaModules = [
    '@univerjs/core/lib/cjs/index.js',
    '@univerjs/core/lib/cjs/facade.js',
    '@univerjs/engine-formula/lib/cjs/index.js',
    '@univerjs/engine-formula/lib/cjs/facade.js',
    '@univerjs/sheets/lib/cjs/index.js',
    '@univerjs/sheets/lib/cjs/facade.js',
    '@univerjs/sheets-formula/lib/cjs/index.js',
    '@univerjs/sheets-formula/lib/cjs/facade.js'
  ]
  for (const specifier of formulaModules) {
    loadStageModule(stageRequire, stageNodeModules, specifier)
  }
  for (const [specifier, exportName] of [
    ['@google/genai', 'GoogleGenAI'],
    ['@browserbasehq/stagehand', 'Stagehand']
  ]) {
    await loadStageExport(stageRequire, stageNodeModules, specifier, exportName)
  }
  const word = loadStageModule(stageRequire, stageNodeModules, '@office-kit/docx')
  const docx = word.createDocx({ paragraphs: ['NCurator'] })
  if (word.validate(word.openDocx(word.toUint8Array(docx))).some((i) => i.level === 'error')) {
    throw new Error('DOCX staged runtime round trip failed')
  }
  const ppt = loadStageModule(stageRequire, stageNodeModules, '@office-kit/pptx')
  const deck = ppt.createPresentation()
  ppt.addBlankSlide(deck)
  if (ppt.getSlides(await ppt.loadPresentation(await ppt.savePresentation(deck))).length !== 1) {
    throw new Error('PPTX staged runtime round trip failed')
  }

  const PDFDocument = await loadStageExport(stageRequire, stageNodeModules, 'mupdf', 'PDFDocument')
  const pdf = new PDFDocument()
  pdf.insertPage(-1, pdf.addPage([0, 0, 100, 100], 0, {}, ''))
  const savedPdf = pdf.saveToBuffer()
  const pdfBytes = savedPdf.length
  savedPdf.destroy()
  pdf.destroy()
  if (!pdfBytes) throw new Error('MuPDF staged WASM failed to write a page')

  const engines = ['word', 'ppt', 'excel', 'pdf']
  for (const engine of engines) {
    const main = path.join(stageRoot, 'out', 'main')
    const api = JSON.parse(fs.readFileSync(path.join(main, 'document-' + engine + '.json'), 'utf8'))
    const mod = stageRequire(path.join(main, 'document-' + engine + '.js'))
    if (typeof mod[api.root]?.open !== 'function') throw new Error('Missing document SDK ' + engine)
    const help = execFileSync(
      process.execPath,
      [path.join(main, 'documentCli.js'), 'api', api.root + '.open'],
      {
        encoding: 'utf8',
        cwd: stageRoot,
        timeout: 15000,
        windowsHide: true,
        env: { ...process.env, ['NCURATOR_' + engine.toUpperCase() + '_REQUEST']: 'discovery' }
      }
    )
    if (!help.includes('@ncurator/' + engine)) throw new Error('SDK discovery failed for ' + engine)
  }

  const { Tiktoken } = loadStageModule(stageRequire, stageNodeModules, 'js-tiktoken/lite')
  if (typeof Tiktoken !== 'function') throw new Error('staged tokenizer constructor is missing')

  return {
    packages: report.packages.length,
    requiredFiles: report.requiredFiles.length,
    yamlRoundTrip: true,
    docxDocuments: docxDocuments.length,
    pdfDocuments: pdfDocuments.length,
    pdfBytes,
    excelWorkbookBytes: workbookBytes.byteLength,
    excelFormulaModules: formulaModules.length,
    suppressedPdfWarnings,
    engines
  }
}
