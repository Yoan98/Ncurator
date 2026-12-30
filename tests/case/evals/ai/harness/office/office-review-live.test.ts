import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { archive, xml, text, body, headerFooter } from '../../../../../harness/backend/officeFiles'
import { DOMParser } from '@xmldom/xmldom'

const task: OfficeTask = {
  caseId: 'office-review-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: ['合同审阅.docx', '采购/验收单.docx'],
  turns: [
    { request: '看看交付服务合同，告诉我合同总额和验收时间，先别改。', writes: [] },
    {
      request:
        '在合同审阅.docx 原文件里，只给王老师提到周五的那条批注回复“本周五下午联调完毕后验收”，原批注和修订保留。',
      writes: ['合同审阅.docx']
    },
    { request: '正文合同总额改为136万元，其他地方不动。', writes: ['合同审阅.docx'] },
    {
      request:
        '再直接修改仓库试运营验收单原文件，把 08-B 的复测期限改成 18 个工作日，备注改为“已确认”，保留原样式和页眉页脚。',
      writes: ['验收单.docx']
    }
  ],
  check: async (f, t, a, answer) => {
    if (t === 1) {
      expect(answer.replace(/[\s,*，]/gu, '')).toMatch(/120(?:\.0+)?万|1200000/u)
      expect(answer).toMatch(/(?:周五|星期五|礼拜五)下午/u)
      return
    }

    const n = '合同审阅.docx'
    const z = await archive(f, n)
    const notes = await xml(z, 'word/comments.xml')
    expect(notes.match(/<w:comment\b/gu)).toHaveLength(53)
    expect(text(notes)).toContain('本周五下午联调完毕后验收')
    const ext = await xml(z, 'word/commentsExtended.xml')
    const comments = notes.match(/<w:comment\b[^>]*>[\s\S]*?<\/w:comment>/gu)!
    const id = (c: string) => [...c.matchAll(/w14:paraId="([^"]+)"/gu)].at(-1)?.[1]
    const parent = id(comments.find((c) => c.includes('w:id="50"'))!)
    const child = id(comments.find((c) => text(c).includes('本周五下午联调完毕后验收'))!)
    expect(
      parent &&
        child &&
        ext
          .match(/<w15:commentEx\b[^>]*>/gu)
          ?.some(
            (c) =>
              c.includes('paraId="' + child + '"') && c.includes('paraIdParent="' + parent + '"')
          )
    ).toBe(true)
    expect(text(await body(f, n))).toBe(
      text(await body(a, n)).replace('120万元', t === 2 ? '120万元' : '136万元')
    )
    const originalNotes = await xml(await archive(a, n), 'word/comments.xml')
    for (const old of originalNotes.match(/<w:comment\b[^>]*>[\s\S]*?<\/w:comment>/gu)!) {
      const key = old.match(/w:id="\d+"/u)![0]
      expect(text(comments.find((c) => c.includes(key))!)).toBe(text(old))
    }
    const revisions = (doc: string) =>
      Array.from(doc.matchAll(/<w:(ins|del)\b[^>]*>([\s\S]*?)<\/w:\1>/gu), (m) => [
        m[1],
        m[2].replace(/<[^>]*>/gu, '')
      ])
    const expectedRevisions = revisions(await body(a, n))
    // The amount is itself an insertion. Keep the deletion and all unrelated revisions.
    if (t >= 3)
      expectedRevisions.find(([kind, value]) => kind === 'ins' && value === '120')![1] = '136'
    expect(revisions(await body(f, n))).toEqual(expectedRevisions)
    if (t < 4) return

    const name = '验收单.docx'
    const inspect = async (files: typeof f) => {
      const doc = new DOMParser().parseFromString(await body(files, name), 'text/xml')
      const all = (parent: Document | Element, tag: string) =>
        Array.from(parent.getElementsByTagNameNS('*', tag))
      const visible = (parent: Element) =>
        all(parent, 't')
          .map((e) => e.textContent)
          .join('')
      const ps = all(doc, 'p')
      const rows = all(doc, 'tr').map((row) => all(row, 'tc').map(visible))
      const number = ps[ps.findIndex((p) => visible(p) === '08-B') + 2]
      const format = all(number, 'r')
        .flatMap((run) => {
          const bold = all(run, 'b')[0]
          const size = all(run, 'sz')[0]?.getAttribute('w:val')
          return Array.from(visible(run), () => [
            !!bold && !['0', 'false', 'off'].includes(bold.getAttribute('w:val') ?? ''),
            size
          ])
        })
        .slice(0, 2)
      return { content: ps.map(visible), rows, format, margins: await headerFooter(files, name) }
    }
    const expected = await inspect(a)
    const i = expected.content.indexOf('08-B') + 2
    expected.rows[2][2] = expected.content[i] = '18 个工作日'
    expected.rows[2][3] = expected.content[i + 1] = '已确认'
    expect(await inspect(f)).toEqual(expected)
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
