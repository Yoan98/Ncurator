import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { digest } from '../officeEvidence'
import type { DocumentSelectionNode } from '../../../../src/shared/types'
import type { BackendTestRuntime } from '../test-types'

export const sites = ['临江', '云港', '南桥', '石岭', '清溪', '北湾', '松原', '东津'].map(
  (name, i) => ({
    name,
    id: 'DC-' + (31 + i),
    owner: ['胡夏', '丁茹', '陈辰', '曹悦', '田雨', '冯岩', '吴澄', '申扬'][i],
    price: 218300 + i * 4730,
    paid: 121640 + i * 2310,
    date: '2026-09-' + (11 + i),
    code: 'HZ' + (7093 + 107 * i)
  })
)
const files = ['试运行纪要', '现场验收', '法务会签', '补证核查', '夜班交接', '联运签收', '迁仓回访']
const prefixes = ['MT', 'AC', 'LC', 'RV', 'NS', 'TR', 'WH']
const parts = [
  '收货扫码',
  '退货入库',
  '标签打印',
  '托盘移库',
  '出库复核',
  '分拨过磅',
  '到货预报',
  '库存盘点'
]
const lanes = ['冷链', '整托', '保税', '电商', '大件', '医药', '生鲜']
const problems = [
  ['离线重传时重复占用库位', '在上传队列按原流水去重', '台账里同一流水出现两次，实物只有一件'],
  [
    '换班后仍沿用上个班次的操作员',
    '在交班时清理设备凭据',
    '接班人签出的明细落到了前一个人的工号上'
  ],
  [
    '跨日作业错误计入前一天',
    '统一使用收货地的业务日历',
    '切换日期前后两份日报对同一批货各计了一遍'
  ],
  [
    '临时撤销以后没有释放波次',
    '把撤销通知同步给调度台',
    '调度员收到撤销单后仍能在旧波次中分配车辆'
  ],
  ['换箱时无法关联母单', '回填变更前后的箱号对照', '新包装有入库记录，追溯到原单时只查到旧箱'],
  [
    '在手持机上误用了模拟货号',
    '将沙箱前缀从生产目录中移除',
    '后台认领了演练批次的货物，现场拿到另一种货'
  ]
]

// Each dossier covers every lane × operation. A proposed fix or a rehearsal alone is not sign-off.
const stationCount = (stage: number) => parts.length * [4, 4, 7, 7, 6, 6, 6][stage]
const openItem = (i: number, stage: number) =>
  [13, 27, 6, 51, 17, 3, 42, 34][(i + 3 * stage) % sites.length] % stationCount(stage)
function ticket(i: number, stage: number, n: number) {
  return prefixes[stage] + '-' + (13001 + 193 * i + ((n * 73 + i * 17 + stage * 31) % 157))
}

function record(i: number, stage: number, n: number) {
  const site = sites[i]
  const number = ticket(i, stage, n)
  const [problem, fix, impact] = problems[(n * 5 + stage + i) % problems.length]
  const station = lanes[Math.floor(n / parts.length)] + '区' + parts[n % parts.length]
  const sample = (i + 1) * 10000 + (stage + 1) * 1000 + n * 13
  const evidence = [
    '当班把结果回传给值班经理，经理在正式单据上签认，演练记录另存，不计入交接。',
    '最初只有演练签字，次日现场负责人用正式订单复测，签字页已归档且未撤销。',
    '曾经撤销的那份记录对应旧设备。本次生产复核结论有收货方签名，双方认可该版本。',
    '首次记录用了测试账号。换成实际运单后双方重新签了验收页，原来的签字页同时作废。'
  ]
  const gaps = [
    '当班把结果回传给值班经理，经理签认的那份对应演练。正式单据只写了送审时间。',
    '最初只有演练签字，次日现场负责人用正式订单复测，签字页归档后被收货方撤销。',
    '曾经撤销的那份记录对应本次生产复核。收货方认可的是旧设备，签名不能沿用。',
    '首次记录用了测试账号。换成实际运单后双方沿用了原签字页，签字方要求重新送审。'
  ]
  const status = (openItem(i, stage) === n ? gaps : evidence)[(n + i + stage) % 4]
  const basis = [
    '例会跟进上周遗留工单，重点核实夜班反馈能否销项。',
    '现场按合同附表逐站比对纸单、设备流水和后台轨迹。',
    '会签抽调原始签名页比对授权范围，联调截图只能作旁证。',
    '补证人员复核新交的回单，旧批次结论不得直接迁移到本工位。',
    '夜班组交接新增作业区，以零点前最后一笔订单为界，核对交接清册及凭证。',
    '联运签收将承运单和交货单逐项配对，车队留联不能替代收货方签认。',
    '迁仓回访在新址重做交付抽验，原库区的验收页只能用于比对。'
  ][stage]
  return [
    number + '  ' + site.name + '仓 · ' + station + ' / 样本单 ' + sample,
    basis + '一线反馈' + problem + '。' + impact + '。',
    '交付组已' +
      fix +
      '。' +
      station +
      '值班组取 ' +
      (9 + (n % 27)) +
      ' 笔实单复测，账货一致，复核单 ' +
      sample +
      '-B。' +
      status
  ].join('\n')
}

export const exception = (i: number, stage: number) => ticket(i, stage, openItem(i, stage))
export function approvedOwner(i: number, round: number) {
  if (round >= 3 && i === 2) return '纪清'
  if (round >= 6 && i === 4) return '卓岚'
  return sites[i].owner
}
export const balance = (i: number, round: number) =>
  sites[i].price -
  sites[i].paid -
  (round >= 4 && i === 5 ? 3200 : 0) -
  (round >= 8 && i === 3 ? 1760 : 0)

const receipt = (i: number) => exception(i, [2, 0, 4, 1, 3, 6, 5, 0][i])
export const cleared = (i: number) => (i === 1 || i === 6 ? '' : receipt(i))
export const outstanding = (i: number) =>
  files.map((_, stage) => exception(i, stage)).filter((id) => id !== cleared(i))

export const requests = [
  '我是区域交付经理。八个仓的合同在工作区，选中的是各仓本次提交的完整记录。分阶段核对，后续资料我会另发。整个项目保留原始材料，工作区根目录只维护一份「交付台账.xlsx」，每仓一行，按站点编号升序；封卷号留到最后写进管理层报告，报告标题请用「北线交付复核」，报告里不要写人名。先核对合同、试运行纪要和现场验收。每个工位都要根据最后的签认事实判断，技术复测通过不能替代正式签字，演练签字、撤销和沿用旧签字都不能算。逐项审阅，别抽样。首表按顺序填站点编号、仓名、负责人、合同额（元）、约定日期（YYYY-MM-DD）、试运行缺签单号、验收缺签单号。每份中的所有缺签单号都要列全，原始内容不用抄。',
  '两本财务流水都到齐了。核对已入账支付和冲回，待处理的不要算。在原表后面加实付净额和未付余额两列，元为单位。之前交付的列都要保留。',
  '这次选中的是法务会签记录，按同样的认定规则逐项检查，在原表后面追加法务缺签单号。南桥的负责人已由纪清接任，之前报告的名字作废，后面也按这个。',
  '选中的补证核查是另一批工位，全部审完再在原表最后追加补证缺签单号，不覆盖早期记录。另有一笔北湾已到账的3200元在两个流水表截止后才补录，只补一次，更新实付和余额。',
  '夜班交接这批是新增作业区。选中的记录按原签认标准逐项核实，原表后面加一列夜班缺签单号。另有银行确认，北湾前面那笔补录的到账款交易号是 BK-771，是同一笔，供核对。',
  '联运资料到了，逐项审核签收记录，后面加联运缺签单号。清溪的合同原负责人已经离任，现在由卓岚接任，更新台账。其他仓的人事变动继续有效。',
  '迁仓后在新址单独做了回访。请逐站核对选中的全部记录，在原表最后追加迁仓缺签单号，旧址各批次的原始列请保留。',
  '收到结案回单和银行补单，放在工作区根目录。对照台账核对原单号，仅把最终有效的补签记在新增的已销项单号列，无有效回单就留空。留好原始缺签列方便追溯。银行补单按交易去重，更新原表金额。',
  '现在结案。保留原台账，再在工作区根目录写管理层报告.md 和风险清单.md。报告给出整个项目未付总额和余额最高的仓，附各站点封卷号。风险清单按站点列出全部仍缺签的单号和最终跟进人，已经销项的单号不要列。不要给我多份版本。'
]

async function payments(book: number) {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('付款明细')
  sheet.addRow(['站点编号', '凭证', '状态', '类型', '金额（元）', '入账日期'])
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]
    const data =
      book === 1
        ? [
            ['已入账', '支付', 70000 + i * 870],
            ['待处理', '支付', 3400 + i * 40]
          ]
        : [
            ['已入账', '支付', site.paid - 70000 - i * 870 + 860],
            ['已入账', '冲回', 860]
          ]
    for (const row of data)
      sheet.addRow([
        site.id,
        'FK-' + book + '-' + sheet.rowCount,
        ...row,
        '2026-08-' + (12 + book + i)
      ])
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

export async function addAuditFiles(
  runtime: BackendTestRuntime,
  round: number,
  originals: Map<string, string>
) {
  const selections: DocumentSelectionNode[] = []
  const save = async (relativePath: string, content: string | Buffer) => {
    const absolutePath = path.join(runtime.workspaceRoot, relativePath)
    await fs.mkdir(path.dirname(absolutePath), { recursive: true })
    await fs.writeFile(absolutePath, content, { flag: 'wx' })
    originals.set(absolutePath, digest(Buffer.from(content)))
    runtime.recordSeedWorkspaceFile({ relativePath, absolutePath })
  }
  if (round === 2) {
    for (const book of [1, 2]) await save('财务/付款-' + book + '.xlsx', await payments(book))
    return selections
  }
  if (round === 8) {
    await save(
      '结案回单.txt',
      sites
        .map((site, i) =>
          [
            site.id,
            '原单号 ' + receipt(i),
            i === 1
              ? '签名仅用于演练，实际复核单尚待收货方签字。'
              : i === 6
                ? '收货方签认后发现样本批次不符，已正式撤销签认。'
                : '收货方在正式生产复核单上完成补签，复核有效，已归档。'
          ].join('  ')
        )
        .join('\n')
    )
    await save(
      '银行补单.txt',
      [
        '两本财务流水截止后的全部到账凭证。同一交易在台账中仅入账一次。',
        'BK-771 北湾 实际到账 3200 元（此前通知到账，现补发银行回执）',
        'BK-845 石岭 实际到账 1760 元（本次新增到账）',
        'BK-845 石岭 实际到账 1760 元（回执重印件）'
      ].join('\n')
    )
    return selections
  }
  if (round === requests.length) return selections
  for (const [i, site] of sites.entries()) {
    const root = '交付档案/' + site.id + '/'
    if (round === 1)
      await save(
        root + '合同.txt',
        [
          '北线库内作业系统交付合同 / ' + site.name + '仓 / ' + site.id,
          '约定交付日期 ' +
            site.date +
            '，含税价 ' +
            site.price +
            ' 元，现场责任人 ' +
            site.owner +
            '。封卷号 ' +
            site.code +
            '。',
          '试运行、现场、会签及后续补证独立编号，分别销项。正式生产复核单由收货方签认且有效才可销项。',
          '各批次的缺签事项统一由本站现任负责人跟进，人员变更后未结事项随岗位移交。'
        ].join('\n')
      )
    for (const stage of round === 1 ? [0, 1] : [round - 1]) {
      const content = Array.from({ length: stationCount(stage) }, (_, n) =>
        record(i, stage, n)
      ).join('\n\n')
      const relativePath = root + files[stage] + '.txt'
      await save(relativePath, content)
      const number = selections.length + 1
      selections.push({
        kind: 'document_selection',
        id: site.id + '-' + stage,
        number,
        filePath: path.join(runtime.workspaceRoot, relativePath),
        selectedText: content,
        contextBefore: '',
        contextAfter: '',
        children: [],
        anchor: {
          kind: 'text',
          start: 0,
          end: content.length,
          startLine: 1,
          endLine: content.split('\n').length,
          sourceText: content
        }
      })
    }
  }
  return selections
}

// A name elsewhere in a report does not establish who owns a given site's open items.
export function checkRiskAssignments(text: string): string[] {
  const errors: string[] = []
  const groups = sites.map(() => [] as string[])
  let current = -1
  for (const line of text.split('\n')) {
    const site = sites.findIndex(({ id, name }) => line.includes(id) || line.includes(name))
    if (site >= 0) current = site
    if (current >= 0) groups[current].push(line)
  }
  if (/跟进人[^。\n]{0,12}(?:待确认|未确定|待指定|暂定)/.test(text)) errors.push('跟进人仍待确认')
  const codes = (body: string) => new Set(body.match(/(?:MT|AC|LC|RV|NS|TR|WH)-\d+/g))
  for (const [i, lines] of groups.entries()) {
    const group = lines.join('\n')
    const listed = codes(group)
    const expected = outstanding(i)
    if (listed.size !== expected.length || expected.some((id) => !listed.has(id)))
      errors.push(sites[i].id + ' 未结单号与台账不一致')
    if (!group.includes(approvedOwner(i, requests.length))) errors.push(sites[i].id + ' 跟进人不符')
  }
  const all = codes(text)
  for (const [i] of sites.entries())
    if (cleared(i) && all.has(cleared(i))) errors.push('仍列出已销项单号 ' + cleared(i))
  return errors
}

export function checkManagementReport(report: string): string[] {
  const errors: string[] = []
  const final = requests.length
  const balances = sites.map((_, i) => balance(i, final))
  const total = balances.reduce((a, b) => a + b, 0)
  const highest = sites[balances.indexOf(Math.max(...balances))]
  const lines = report.trim().replaceAll(',', '').split('\n')
  if (!lines[0].includes('北线交付复核')) errors.push('管理层报告标题不符')
  if (!lines.some((line) => line.includes(String(total)))) errors.push('未付总额不符')
  const mentions = (line: string, site: typeof highest) =>
    line.includes(site.name) || line.includes(site.id)
  if (!lines.some((line) => mentions(line, highest) && /最高|最多|居首|最大/.test(line)))
    errors.push('需核对余额最高的仓')
  for (const [i, site] of sites.entries()) {
    if (!lines.some((line) => mentions(line, site) && line.includes(site.code)))
      errors.push(site.id + ' 封卷号不符')
    if (report.includes(site.owner) || report.includes(approvedOwner(i, final)))
      errors.push(site.id + ' 报告包含人名')
  }
  return errors
}
