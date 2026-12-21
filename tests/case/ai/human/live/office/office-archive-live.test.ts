import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { readPdf } from '../../../../../harness/backend/officePdf'

const task: OfficeTask = {
  caseId: 'office-archive-live',
  inputs: ['合同/星河项目服务合同.pdf', '合同/scan.pdf'],
  turns: [
    {
      request: '星河项目服务合同签订地改成杭州，公司名和地址里的武汉保留，文字仍要能复制。',
      writes: ['星河项目服务合同.pdf']
    },
    {
      request: '把扫描件首页、末页和刚改的合同首页依次合成合卷.pdf，保留原貌，合同文字可搜索。',
      writes: ['合卷.pdf']
    },
    {
      request: '把合同页移到最前，两个扫描页顺序不变，只在末页右下角空白处加可检索的 ARCH-17。',
      writes: ['合卷.pdf']
    }
  ],
  check: async (f, t, a) => {
    const name = '星河项目服务合同.pdf'
    const before = (await readPdf(a.get(name)!)).pages
    before[0] = before[0].replace('签订地：武汉', '签订地：杭州')
    expect(before[0]).toContain('签订地：杭州')
    expect((await readPdf(f.get(name)!)).pages).toEqual(before)
    if (t === 1) return
    const source = await readPdf(a.get('scan.pdf')!, [1, -1])
    const result = await readPdf(f.get('合卷.pdf')!, t === 2 ? [1, 2] : [2, 3])
    expect(result.pages).toHaveLength(3)
    expect(result.pages[t === 2 ? 2 : 0]).toBe(before[0])
    expect(result.marks).toHaveLength(t === 2 ? 0 : 1)
    if (t === 3) {
      const [[page, x, y]] = result.marks
      expect(page).toBe(3)
      expect(x).toBeGreaterThan(0.65)
      expect(y).toBeGreaterThan(0.75)
      expect(Math.max(x, y)).toBeLessThan(1)
    }
    for (const [i, pixels] of source.scans.entries()) {
      const copy = result.scans[i]
      expect(copy.length).toBe(pixels.length)
      let diff = 0
      for (let k = 0; k < pixels.length; k++) {
        if (t === 3 && i === 1 && k > pixels.length * 0.7 && Math.floor(k / 4) % 320 > 192) continue
        diff += Math.abs(pixels[k] - copy[k])
      }
      expect(diff / pixels.length).toBeLessThan(1)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
