import fs from 'node:fs/promises'
import path from 'node:path'
import mammoth from 'mammoth'
import type { BackendTestRuntime } from '../test-types'
import { WORKSPACE_FIXTURE } from '../../core/workspace'

const REPORT_MATERIALS = [
  `${WORKSPACE_FIXTURE}/工作/法务复核意见.docx`,
  `${WORKSPACE_FIXTURE}/工作/客户周会纪要.docx`,
  `${WORKSPACE_FIXTURE}/工作/交付合规同步记录.docx`,
  `${WORKSPACE_FIXTURE}/工作/供应商接口补件说明.docx`,
  `${WORKSPACE_FIXTURE}/工作/团队站会记录.docx`,
  `${WORKSPACE_FIXTURE}/工作/Q2阶段复盘.docx`,
  `${WORKSPACE_FIXTURE}/工作/对外口径确认.txt`,
  `${WORKSPACE_FIXTURE}/工作/财务与付款材料跟进.txt`,
  `${WORKSPACE_FIXTURE}/工作/本周排期更新.txt`
] as const

const CONTEXT_COMPACTION_FIXTURES = [
  `${WORKSPACE_FIXTURE}/工作/周报模板-项目对外同步版.docx`,
  `${WORKSPACE_FIXTURE}/工作/上周周报-已发版.docx`,
  ...REPORT_MATERIALS,
  `${WORKSPACE_FIXTURE}/经营周报.xlsx`
] as const

export const HUMAN_CONTEXT_COMPACTION_RUN1_USER_INPUT = '上周周报文件叫什么？请直接回答文件名。'

export const HUMAN_CONTEXT_COMPACTION_USER_INPUT =
  '帮我写下这周的工作周报文件。请先打开工作目录里的周报模板和上周已发版周报，再逐份阅读客户周会纪要、交付合规同步记录、供应商接口补件说明、法务复核意见、团队站会记录、Q2阶段复盘，以及对外口径确认、财务与付款材料跟进、本周排期更新；这些材料都要打开正文，不要只扫目录或写成一段总述。另外打开一次根目录的经营周报.xlsx，把其中关键数字写进财务小节，不要反复核对同一张表。周报按这些材料分小节写，每节至少引用该材料里的原句；风险结论、负责人和下一步要对上材料；风格对齐上周周报。读完后尽快生成新的本周周报文件并交付，不要覆盖模板和上周周报。'

export const HUMAN_CONTEXT_COMPACTION_RUN2_USER_INPUT =
  '对照刚写好的本周周报和上周周报，补一节与上周风险对照，把标题改为「九月第一周」，并核对法务口径有没有写进周报。不要从空白模板整份重填周报。麻烦把上周的 48 项风险和这周的法务复核记录逐条对一下，列出每项有什么变化、依据在哪、还有什么要跟进。'

export const loadContextCompactionWorkspaceSeed = (runtime: BackendTestRuntime) =>
  Promise.all(
    CONTEXT_COMPACTION_FIXTURES.map(async (fixture) => {
      const workspacePath = runtime.getFixtureWorkspacePath(fixture)
      return { workspacePath, bytes: await fs.readFile(workspacePath) }
    })
  )

const normalizeQuote = (text: string) => text.replace(/[\s\p{P}]/gu, '')

const readMaterialQuotes = async (runtime: BackendTestRuntime) =>
  Promise.all(
    REPORT_MATERIALS.map(async (fixture) => {
      const file = runtime.getFixtureWorkspacePath(fixture)
      const text = file.endsWith('.docx')
        ? (await mammoth.extractRawText({ path: file })).value
        : await fs.readFile(file, 'utf8')
      // 允许直接引用正文或材料内的引语，排除短标签和文件标题。
      const quotes = [
        ...(text.match(/[^。！？：\n]+[。！？]/gu) ?? []),
        ...(text.match(/“[^”\n]+”/gu) ?? [])
      ]
        .map((line) => normalizeQuote(line.replace(/^\s*\d+[.、]\s*/u, '')))
        .filter((line) => line.length >= 10)
      return { name: path.basename(file), quotes }
    })
  )

export const readRiskComparisonCoverage = async (runtime: BackendTestRuntime, delivery: string) => {
  const sources = new Set(runtime.fixtureBindings.map((file) => file.workspacePath))
  const materials = await readMaterialQuotes(runtime)
  const reports: { file: string; missingMaterials: string[] }[] = []
  const evidence = [delivery]
  const entries = await fs.readdir(runtime.workspaceRoot, { recursive: true, withFileTypes: true })
  for (const entry of entries) {
    const file = path.join(entry.parentPath, entry.name)
    if (!entry.isFile() || sources.has(file) || entry.name.startsWith('~$')) continue
    if (/\.docx$/i.test(entry.name)) {
      const text = (await mammoth.extractRawText({ path: file })).value
      if (text.includes('九月第一周')) {
        const body = normalizeQuote(text)
        const missingMaterials = materials
          .filter(({ quotes }) => !quotes.some((quote) => body.includes(quote)))
          .map(({ name }) => name)
        reports.push({ file: entry.name, missingMaterials })
      }
      if (text.includes('九月第一周') || delivery.includes(entry.name)) evidence.push(text)
    } else if (/\.(md|csv|txt)$/i.test(entry.name) && delivery.includes(entry.name)) {
      evidence.push(await fs.readFile(file, 'utf8'))
    }
  }
  const ids = new Set(
    evidence
      .join('\n')
      .toUpperCase()
      .match(/[A-F]0[1-8](?!\d)/g)
  )
  const missingIds = [...'ABCDEF'].flatMap((group) =>
    Array.from({ length: 8 }, (_, index) => `${group}0${index + 1}`).filter((id) => !ids.has(id))
  )
  return { reports, hasRevisedReport: reports.length > 0, missingIds }
}
