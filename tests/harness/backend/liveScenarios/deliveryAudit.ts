import fs from 'node:fs/promises'
import path from 'node:path'
import { Document, HeadingLevel, Packer, Paragraph } from 'docx'
import ExcelJS from 'exceljs'
import type { DocumentSelectionNode } from '../../../../src/shared/types'
import { digest } from '../officeEvidence'
import type { BackendTestRuntime } from '../test-types'

export const requests = [
  '我要跟完北线改造项目的结算。原件一直别改，后续都更新同一份交付复核.xlsx，金额用元。先把项目台账的合同清单和实施交接对起来，首表按站点编号、站名、跟进人、含税合同额四列建档，一站一行。最后给管理层的报告和演示稿标题都用「北线交付复核」，不要出现人名。',
  '验收报告到了。按合同把正式验收（是或否）、本期累计应付、验收依据三列接到首表后面。依据要写出每站决定性的签署或撤回记录和所在页码，别把设备测试结果当成签字。',
  '项目组说北园和西仓已试运行，为什么没按正式验收算？结合选的合同条款，完善这两站的验收依据，回复里说明各自还差什么手续。',
  '银行流水放进来了，在首表后加实付净额和待付金额。另建一个叫「回单核对」的工作表，列出所有不能当作正常正向付款累计的记录，保留导出行号、交易号、站点、金额及处理理由，便于财务追溯。',
  '财务想看看票款差异。按进项发票簿在首表追加有效开票净额、票款差额两列，差额按有效票额减实付净额算。另在「票据核对」工作表列明每站的有效蓝票合计、红冲金额和排除的作废票号。',
  '这个补录批次刚过账。结合上一批回单去重，把受影响的数字和回单核对一起更新，告诉我哪些站发生了实质变化。',
  '签署版补充协议下来了，跟原合同对照一下。更新受影响的合同额、应付和待付。新建「协议变更」工作表，列清涉及的站点、变更前后数值、条款依据，以及哪些意见还没生效。',
  '索赔裁定书到了。按站点整理一个「索赔」工作表，第一列站点编号，第二列获准赔付合计，后面列清批准的案号和仍待补证的案号。驳回也要可追溯。这部分单独结案，不抵扣工程款。',
  '内控发来复核指引。按我标的这一段在首表末尾加「需跟进」列，标是或否。把入选站点编号和具体触发原因列在新的「跟进清单」工作表，后续保持同步。',
  '现场稽核记录上传了，在「整改」工作表里一项一行建账。只登记需要整改的事项，前四列按工单号、站点编号、问题描述、整改期限排列，后面补上原始证据和复核要求。不要把已当场纠正的算进去。',
  '财务把内部审计调整单发来了。逐笔对照回单、票据和原表，按最终认定调整，更新所有关联金额和跟进清单。把调整依据、前后差额和不采纳的建议留在「审计调整」工作表。',
  '整改复查回执到了，逐项和稽核记录对照，在整改表插入第五列填状态（已关闭或待整改），保留之前的依据，再补一列复查结论，写清没有关闭的具体原因。',
  '周会最终纪要已到。把首表的跟进人按最终分工调整，整改表也加上对应站点的新跟进人，跟进清单要能看到谁负责和各站还有几项没关闭。',
  '收到补签材料了，核对验收报告和合同，更新首表、验收依据及跟进清单。补签不改变整改工单状态。告诉我对本期待付有多少影响。',
  '刚得到确认，金额线改成含 48000 元在内，未正式验收那条不变。请在原表改好，跟进清单只留现在要跟的站点，写清各自的依据、跟进人和未关闭数。',
  '结案前再把各张表勾稽一下。在同一个工作簿增加「结案核对」，按站列出合同额、应付、实付、待付、有效票额、获准索赔和未关闭工单数，末行合计。把发现并纠正的矛盾告诉我。此后冻结这份工作簿。',
  '现在出管理层报告.md。列清全线累计应付、实付净额和待付合计，点出待付最高站，还要列需跟进的站点编号、理由，以及获准索赔总额、未关闭工单总数与下一步。别漏掉有整改事项但暂不触发付款跟进的风险。',
  '根据最后的结案表和报告，做一份管理层汇报.pptx，四页可编辑文字，依次讲结论、款项核对、跟进站点、整改与决策。要有待付总额、各跟进站编号和未关闭工单数。前面的交付文件保持原样。'
]

// Contract baseline and expected amounts after the first bank and invoice exports.
const baseline = [
  ['A01', '东岸', '林佳', '林佳', 240000, 120000, 120000],
  ['B02', '南桥', '纪清', '卓岚', 180000, 80000, 90000],
  ['C03', '北园', '蒋珂', '纪清', 150000, 60000, 60000],
  ['D04', '新港', '陆铭', '陆铭', 120000, 108000, 108000],
  ['E05', '湖西', '吴可', '温哲', 200000, 144000, 140000],
  ['F06', '西仓', '冯琪', '冯琪', 100000, 50000, 55000],
  ['G07', '金山', '温哲', '吴可', 140000, 90000, 96000],
  ['H08', '河口', '卓岚', '蒋珂', 160000, 96000, 96000]
] as const
export const sites = baseline.map(([id, name, owner, next, amount, net, invoice]) => ({
  id,
  name,
  owner,
  next,
  amount,
  net,
  invoice
}))

const clause = '试运行、技术复测和口头确认均不能替代双方签署的正式验收单。'
const terms = [
  '北线改造项目合同    BL-2026-09',
  '第一条  合同范围与计价',
  '本合同涵盖北线八站改造。各站含税合同额以项目交付台账的合同清单为准。按站单独验收和结算，不按全线平均进度计价。',
  '第二条  验收与结算',
  '安装完成后累计应付合同额的 60%，正式验收后累计应付 90%。其余为质保金，本期尚未到期。',
  clause,
  '正式验收以收货方和实施方共同签署为准。签署撤回后以最新有效的双方签章为准。待付金额为本期累计应付减去已入账的实付净额。',
  '第三条  回单管理',
  '同一交易号只计一次，重印件不重复入账，已入账退款冲减实付，审批中、已撤销款项均不计入。',
  '第四条  票据与争议',
  '有效蓝票计入开票额，红字票按所列正数扣减，作废票不计。票款差异单独跟踪，不改变累计应付和本期待付。索赔按另案办理。',
  '第五条  变更',
  '仅采纳已完成双方签署并在本期生效的变更。会议讨论稿、待核价项及下一期事项不能直接变更当期金额。'
]
const decisions = [
  '9月12日双方签署正式验收单，生效。设备铭牌问题列入售后清单。',
  '9月15日补齐缺件，次日双方签署正式验收单，原退回记录作废。',
  '试运行通过，正式验收单仅实施方签章，待收货方签字。',
  '首次签章撤回。9月23日重新验收，双方已在新版验收单签署。',
  '收货方9月20日先签，9月22日实施方完成会签，正式验收生效。',
  '已试运行。收货方签字后实施方撤回签章，尚未重新签署。',
  '9月18日完成双方签字。移交清册后续更正不影响正式验收。',
  '旧版扫描件缺页。9月24日补交的正式验收单原件双方签章齐全。'
]
const policy = '本期累计待付金额达到或超过 50000 元，或尚未正式验收的站点，任一条件满足即列入跟进。'
const guidance = [
  '# 北线结算复核指引',
  '## 付款风险',
  policy,
  '跟进只影响管理清单，不改变应付。索赔、票款差额和现场整改分别披露，不单独触发付款跟进。',
  '## 记录留存',
  '每次变更后按最新有效数据复核，保留原始单据。'
].join('\n')

function word(lines: string[]) {
  return Packer.toBuffer(
    new Document({
      sections: [
        {
          children: lines.map(
            (text, i) =>
              new Paragraph({
                text,
                heading: i === 0 ? HeadingLevel.TITLE : undefined,
                spacing: { after: 160 }
              })
          )
        }
      ]
    })
  )
}

async function workbook(sheets: Record<string, (string | number)[][]>) {
  const book = new ExcelJS.Workbook()
  for (const [name, rows] of Object.entries(sheets)) {
    const sheet = book.addWorksheet(name)
    sheet.addRows(rows)
    sheet.getRow(1).font = { bold: true }
    sheet.columns.forEach((col) => {
      col.width = 18
    })
  }
  return Buffer.from(await book.xlsx.writeBuffer())
}

async function pdfPages(pages: string[][]) {
  const { PDFDocument, Font } = await import('mupdf')
  const pdf = new PDFDocument()
  try {
    const font = pdf.addCJKFont(new Font('zh-Hans'), 'zh-CN')
    for (const lines of pages) {
      const stream = lines
        .map((text, i) => {
          const hex = Buffer.from(text, 'utf16le').swap16().toString('hex')
          return `BT /F ${i ? 10 : 16} Tf 36 ${800 - i * 21} Td <${hex}> Tj ET`
        })
        .join('\n')
      pdf.insertPage(-1, pdf.addPage([0, 0, 595, 842], 0, { Font: { F: font } }, stream))
    }
    return Buffer.from(pdf.saveToBuffer('compress').asUint8Array())
  } finally {
    pdf.destroy()
  }
}

const equipment = [
  ['配电柜', '保护接地未贴复核标识', '电阻检测记录及接地照片', '复核报告缺少设备编号'],
  ['控制柜', '柜门闭锁回路标识脱落', '联锁测试及端子标识照片', '端子照片与送检回路不符'],
  ['弱电井', '防火封堵开裂', '防火材料批号及封堵验收单', '材料批号与现场记录不一致'],
  ['交换机', '双链路切换记录缺失', '断链恢复日志与值班签认', '仅提交了单链路截图'],
  ['机房', '应急灯电池失效', '断电续航实测及更换记录', '实测时长未达到约定值'],
  ['泵房', '故障告警未远传', '远端告警时间戳和现场联测单', '远端联测未附时间戳'],
  ['风机', '减振垫未固定', '紧固扭矩实测及复核照片', '照片未覆盖后排固定点'],
  ['摄像机', '夜间画面遮挡', '夜间取景照片及录像回放记录', '未提交夜间回放记录'],
  ['室外箱', '电缆引入孔积水', '防水处理照片和淋水试验单', '试验单缺少监理签章'],
  ['蓄电池组', '单体容量异常', '放电曲线及更换序列号', '曲线仍有低容量单体'],
  ['流量计', '检定标识过期', '有效检定证书和现场比对记录', '检定证书尚在申请中'],
  ['门禁', '应急开门按钮卡滞', '消防联动实测和现场签认', '联动测试仅覆盖常用入口']
]
function acceptancePages() {
  return sites.map(({ id, name }, i) => [
    `北线改造项目验收报告   ${id} ${name}站`,
    '签发日期 2026年9月25日      项目编号 BL-2026-09',
    '一、设备联调结果（分项检查单并非工程验收签章页）',
    ...equipment.flatMap(([unit, , evidence], j) => [
      `${id}-${j + 1}  ${unit}   现场交接记录 YS-${i + 1}${10 + j}  抽验 ${2 + ((i + j) % 6)} 台（套）`,
      `${evidence}已归档。${(j + i) % 4 === 0 ? '首次退件后重新提交，复测合格。' : '现场见证测试合格。'}`
    ]),
    '二、站级签署及版本确认',
    '全部设备均已安装交付。各项现场测试支持试运行，站级验收单签署记录如下。',
    decisions[i],
    '三、售后追踪',
    '后续巡查新发现的质量问题进入整改台账，不自动撤销已签署的验收。'
  ])
}

const claims = [
  ['临时供电', '新增配电箱租赁合同及开机记录齐备', '发票抬头与合同承租人不符'],
  ['吊装机械', '夜间吊装有现场指令及机械台班签证', '施工日志缺少起止时段'],
  ['道路占用', '交通改道方案及收费通知已由双方审核', '临时占道回执尚未取得'],
  ['材料调运', '迁移路线与签单载明的里程对应', '提货单未关联调度指令'],
  ['仓储延期', '延期指令与仓库出入库记录吻合', '未提供仓库租赁期间凭证'],
  ['设备复测', '变更后的复测方案和报告已经确认', '委托单无项目编号'],
  ['夜班照明', '监理旁站记录证明夜班工作量', '照明租赁费已与其他工点合并开票'],
  ['临时排水', '新增泵组调度单与运行时数对应', '水泵运行日志未签字'],
  ['围挡迁改', '管线避让通知及现场签证完整', '迁改平面图尚未会签'],
  ['调试陪测', '第三方检测计划调整有记录可追溯', '陪测人员工时单缺章']
]
function claimsPages() {
  return sites.map(({ id, name }, i) => [
    `北线索赔裁定书   ${id} ${name}站`,
    '2026年10月8日   金额单位为元，按最终裁定结算，未决事项不计入。',
    ...claims.flatMap(([item, reason, missing], j) => {
      const phase = (i + j) % 5
      const amount = 1200 + i * 100 + j * 50
      return [
        `SP-${id}-${10 + j}  ${item}  申报 ${amount + 900} 元  初审建议 ${amount + 300} 元`,
        phase <= 1
          ? reason + '，扣除原合同已计取部分。'
          : phase === 2
            ? missing + '，暂无法确认增量。'
            : '核查发现系承包方自行组织的合同内工作，不符合新增费用条件。',
        phase <= 1
          ? `终审批准 ${amount} 元，另案结算。`
          : phase === 2
            ? '终审暂缓，待补证后复议。'
            : '终审驳回，初审意见不执行。'
      ]
    })
  ])
}

function inspectionPages(review: boolean) {
  return sites.map(({ id, name }, i) => [
    `${review ? '整改复查回执' : '现场稽核记录'}   ${id} ${name}站`,
    review
      ? '复查时点为10月23日。仅明确签发关闭意见的工单可以销项。'
      : '稽核日期为10月10日。已当场纠正并签认的事项不立整改工单。',
    ...equipment.flatMap(([unit, issue, proof, failure], j) => {
      const ref = `ZG-${id}-${10 + j}`
      const phase = (i + j) % 3
      if (review) {
        if (phase !== 0) return []
        const closed = (i + j) % 2 === 0
        return [
          `${ref}  ${unit}   复核凭证 FY-${i + 1}${j + 10}`,
          '提交材料：' + proof + '。承包方申请销项。',
          closed ? '现场复查一致，监理与使用部门共同确认。' : failure + '，现场复核不通过。',
          closed ? '最终意见：已签发关闭单。' : '最终意见：退回补正，继续整改，原期限不变。'
        ]
      }
      return [
        `${ref}  ${unit}  ${issue}。记录照片 XC-${i + 1}-${j + 10}。`,
        phase === 0
          ? `限 2026-10-${20 + ((i + j) % 9)} 前整改，复核须提供${proof}。`
          : phase === 1
            ? '已当场纠正，见证人员签认，无遗留问题。'
            : '施工单位在本次检查结束前完成处理，当场纠正并签认。'
      ]
    })
  ])
}

function bank() {
  const rows: (string | number)[][] = [
    ['导出行号', '交易号', '站点编号', '业务', '金额（元）', '状态', '附言']
  ]
  for (const [i, s] of sites.entries()) {
    const add = (idx: number, amount: number, label: string, status = '已入账', kind = '付款') => {
      rows.push([rows.length, 'TX-' + s.id + '-' + idx, s.id, kind, amount, status, label])
    }
    for (let j = 1; j <= 8; j++) add(j, j === 8 ? s.net - 32000 : 5000, '进度款第' + j + '笔')
    add(2, 5000, '重印件')
    add(9, 3000, '退回超付部分', '已入账', '退款')
    add(10, 1000 * (i + 1), '待拨尾款', i % 2 ? '已撤销' : '审批中')
  }
  return rows
}

function invoices() {
  const rows: (string | number)[][] = [
    ['票号', '站点编号', '种类', '票面金额（元）', '状态', '关联业务']
  ]
  for (const { id, invoice } of sites) {
    for (let n = 1; n <= 6; n++)
      rows.push([
        `FP-${id}-${n}`,
        id,
        '蓝票',
        n === 6 ? invoice - 48000 : 10000,
        '有效',
        '第' + n + '批设备'
      ])
    rows.push([`FP-${id}-7`, id, '红字票', 2000, '有效', '冲减第1批'])
    rows.push([`FP-${id}-8`, id, '蓝票', 20000, '作废', '税号有误'])
  }
  return rows
}

const supplement = [
  ['导出行号', '交易号', '站点编号', '业务', '金额（元）', '状态', '附言'],
  [89, 'TX-A01-11', 'A01', '付款', 12000, '已入账', '追加进度款'],
  [90, 'TX-G07-12', 'G07', '付款', 6000, '已入账', '调试费'],
  [91, 'TX-B02-3', 'B02', '付款', 5000, '已入账', '跨批次重印'],
  [92, 'TX-G07-12', 'G07', '付款', 6000, '已入账', '重印件'],
  [93, 'TX-H08-13', 'H08', '付款', 4800, '审批中', '等待盖章']
]
export async function addAuditFiles(
  runtime: BackendTestRuntime,
  round: number,
  originals: Map<string, string>
): Promise<DocumentSelectionNode[]> {
  const save = async (relativePath: string, bytes: Buffer) => {
    const absolutePath = path.join(runtime.workspaceRoot, relativePath)
    await fs.writeFile(absolutePath, bytes, { flag: 'wx' })
    originals.set(absolutePath, digest(bytes))
    runtime.recordSeedWorkspaceFile({ relativePath, absolutePath })
  }
  const select = (
    file: string,
    selectedText: string,
    contextBefore: string,
    contextAfter: string,
    anchor?: DocumentSelectionNode['anchor']
  ): DocumentSelectionNode[] => [
    {
      kind: 'document_selection',
      id: 'reference-' + round,
      number: 1,
      filePath: path.join(runtime.workspaceRoot, file),
      selectedText,
      contextBefore,
      contextAfter,
      anchor,
      children: []
    }
  ]
  switch (round) {
    case 1:
      await save('项目合同.docx', await word(terms))
      await save(
        '项目交付台账.xlsx',
        await workbook({
          合同清单: [
            ['站点编号', '站名', '含税合同额（元）'],
            ...sites.map((s) => [s.id, s.name, s.amount])
          ],
          实施交接: [
            ['站点编号', '现场跟进人', '安装完成日期'],
            ...sites.map((s, i) => [s.id, s.owner, '2026-09-0' + (i + 1)]).reverse()
          ]
        })
      )
      break
    case 2: {
      const pages = acceptancePages()
      await save('验收报告.pdf', await pdfPages(pages))
      const text = decisions[3]
      const start = pages[3].join('\n').indexOf(text)
      return select('验收报告.pdf', text, pages[3].at(-4)!, '三、售后追踪', {
        kind: 'pdf',
        startPage: 4,
        endPage: 4,
        start,
        end: start + text.length
      })
    }
    case 3:
      return select('项目合同.docx', clause, terms[3] + '\n' + terms[4] + '\n', '\n' + terms[6])
    case 4:
      await save('银行流水.xlsx', await workbook({ 银行回单: bank() }))
      break
    case 5:
      await save('进项发票簿.xlsx', await workbook({ 收票明细: invoices() }))
      break
    case 6: {
      await save('补录批次.xlsx', await workbook({ 追加回单: supplement }))
      const rows = supplement.slice(1)
      return select(
        '补录批次.xlsx',
        JSON.stringify({
          display: rows.map((row) => row.map(String)),
          cells: rows.map((row) => row.map((value) => ({ value, formula: null }))),
          merges: []
        }),
        '',
        '',
        {
          kind: 'excel',
          sheetId: 'sheet-1',
          sheetName: '追加回单',
          range: 'A2:G6',
          startRow: 1,
          endRow: 5,
          startColumn: 0,
          endColumn: 6
        }
      )
    }
    case 7:
      await save(
        '补充协议.docx',
        await word([
          '北线改造项目补充协议 BL-2026-09-01   双方已签署',
          '第一条  本期生效。取消南桥站备用机柜，该站含税合同总额调减20000元。',
          '第二条  本期生效。南桥正式验收后累计应付比例调整为变更后合同额的80%。',
          '第三条  金山站增设传感器的报价为6000元，待核价且另签确认单后方可调整。本协议不确认其价格。',
          '第四条  河口站下一期增加维保费3000元，本期合同价及应付比例不变。',
          '其余站点和原合同验收、开票、付款记录均无变动。附件讨论稿不作为结算依据。',
          '附件  早期讨论稿（已撤回）',
          '采购曾建议南桥下调30000元，统一按85%结算；湖西和金山合并核价。上述三项建议均未采纳。'
        ])
      )
      break
    case 8:
      await save('索赔裁定书.pdf', await pdfPages(claimsPages()))
      break
    case 9: {
      await save('复核指引.md', Buffer.from(guidance))
      const start = guidance.indexOf(policy),
        end = start + policy.length
      return select('复核指引.md', policy, guidance.slice(0, start), guidance.slice(end), {
        kind: 'text',
        sourceText: policy,
        start,
        end,
        startLine: 3,
        endLine: 3
      })
    }
    case 10:
      await save('现场稽核记录.pdf', await pdfPages(inspectionPages(false)))
      break
    case 11:
      await save(
        '内部审计调整单.docx',
        await word([
          '北线项目内部审计调整单  2026年10月18日',
          '以每项最终认定为准，原始回单和票据作为历史凭证保留。下列项目已全部核实。',
          '一、湖西站 TX-E05-4 实为另一标段付款，已入账金额5000元。最终认定从本站实付净额剔除一次，本项目其他站点也不得接收。该站票据无误。',
          '二、西仓 FP-F06-6 原票于本期全额作废。最终认定从有效蓝票中剔除该票，FP-F06-7 冲减的是另一批货款，保持有效。实付不动。',
          '三、南桥 TX-B02-3 与补录批次业务相同。初审建议再扣5000元。最终认定只计原交易一次，重印件本就不计，不另扣。',
          '四、河口 TX-H08-13 有经理口头同意。最终认定仍在审批，不能计入实付。',
          '五、金山 TX-G07-12 的采购申请与补充协议待核价事项无关。已入账款项保留一笔，重印件不计。'
        ])
      )
      break
    case 12:
      await save('整改复查回执.pdf', await pdfPages(inspectionPages(true)))
      break
    case 13:
      await save(
        '项目会议纪要.docx',
        await word([
          '北线项目周会纪要  2026年10月24日',
          '讨论稿提议由陆铭接管南桥，湖西与金山由同一人管理。会后确认不执行这两项建议。',
          '最终决定：南桥由卓岚接替纪清，北园改由纪清跟进，河口改由蒋珂接管。',
          '湖西与金山对调，湖西交给温哲，金山交给吴可。东岸、新港、西仓沿用原安排。',
          '站点负责人同时承担该站全部整改工单的追踪责任，包括已关闭事项的归档。'
        ])
      )
      break
    case 14:
      await save(
        '补签材料.pdf',
        await pdfPages([
          [
            '北线验收补签记录   西仓站 F06',
            '2026年10月25日实施方重新签署，收货方同日确认。',
            '双方签章齐全。替代9月撤签版本，本期正式验收生效。',
            '未完工单继续由原责任部门处理。'
          ],
          [
            '北线验收补签记录   北园站 C03',
            '2026年10月25日实施方送达原件，收货方仅在快递签收单签字。',
            '正式验收单仍缺收货方签章，本次不生效。'
          ]
        ])
      )
      break
  }
  return []
}

// Independent adjudication totals, in site order, excluding unresolved claims.
export const awards = [5400, 6100, 6800, 7000, 7200, 7400, 8100, 8800]
export function expectedRow(index: number, round: number) {
  const s = sites[index]
  const signed = index !== 2 && (index !== 5 || round >= 14)
  const amount = index === 1 && round >= 7 ? 160000 : s.amount
  const due = index === 1 && round >= 7 ? 128000 : (amount * (signed ? 9 : 6)) / 10
  const net =
    s.net +
    (round >= 6 ? [12000, 0, 0, 0, 0, 0, 6000, 0][index] : 0) -
    (index === 4 && round >= 11 ? 5000 : 0)
  const invoice = s.invoice - (index === 5 && round >= 11 ? 7000 : 0)
  const balance = due - net
  return {
    owner: round >= 13 ? s.next : s.owner,
    amount,
    signed,
    due,
    net,
    invoice,
    balance,
    follow: !signed || balance >= (round >= 15 ? 48000 : 50000)
  }
}
