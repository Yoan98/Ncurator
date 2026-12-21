import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, lstat, writeFile, rm, link, realpath } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import JSZip from 'jszip'

const sources = [
  {
    name: 'purchase.docx',
    url: 'https://www.hengqin.gov.cn/attachment/0/441/441024/3934926.docx',
    sha256: '507f66250f391495cc98db7c28b529539ad1e0b464e9ec919d4681087b4e22d5'
  },
  {
    name: 'quote.xlsx',
    url: 'https://www.hengqin.gov.cn/attachment/0/441/441023/3934926.xlsx',
    sha256: '3097f247693463a8e63d8b79ef98553a963eafe0ad386139a781d2bc40aa73b5'
  },
  {
    name: 'summary.xlsx',
    url: 'https://assets.publishing.service.gov.uk/media/66faad8a080bdf716392eb5b/Adults__PaNS_Annual_Report_Summary_Tables_Y1-Y4_April_2020_-_March_2024.xlsx',
    sha256: 'aa04eea438afd0f1b2b62a20e75d9e80cad4e03a8245b1b742ef8e9287e2b479'
  },
  {
    name: 'y4.pptx',
    url: 'https://assets.publishing.service.gov.uk/media/66fd2ec83b919067bb482a99/APANS-Insights_Y4__2__rev.pptx',
    sha256: 'ea31c96eebab021c8e1f3d51b2e786374e5126c1e598529ac0592917976fc4aa'
  },
  {
    name: 'y5.xlsx',
    url: 'https://assets.publishing.service.gov.uk/media/68c8004753f33f9d46e206b1/Adults__PaNS_Annual_Report_Summary_Tables_Y1-Y5__April_2020_-_March_2025_.xlsx',
    sha256: '4907b9770c25e7cb71d4026d71637310277be6f515940ea5f083dcb855fed291'
  },
  {
    name: 'release.pptx',
    url: 'https://cdn-dynmedia-1.microsoft.com/is/content/microsoftcorp/SlidesFY25q4.pptx',
    sha256: '3d033b33ce828ffe673adc360613769f14cab5986bdaadef96539a1c8813269c'
  },
  {
    name: 'form.pdf',
    url: 'https://www.txwd.uscourts.gov/wp-content/uploads/2023/07/Summons-in-a-Civil-Action-AO-Form-440.pdf',
    sha256: 'c9c37a6bd88510f42d66c76c7d9298fa489ad3c6b82c75d1cc84f9cff87e226e'
  },
  {
    name: 'visits.pdf',
    url: 'https://www.immd.gov.hk/pdforms/ID1003A.pdf',
    sha256: 'fd838a5e9231c3541dfbd67f58d0b66110c20106902d17cd48e8eeeda0719349'
  },
  {
    name: 'xfa.pdf',
    url: 'https://www.opm.gov/forms/pdf_fill/opm71.pdf',
    sha256: '7a1609a585f1bcf0852d5e5f6146cf43753b6f79e4c7c2b5ae6f91e32548484f'
  },
  {
    name: 'scan.pdf',
    url: 'https://assets.publishing.service.gov.uk/media/63036afae90e0703a9cd97bf/G2G_BLA_MoU_UK_Copy.pdf',
    sha256: '3970de80ebe86b7701a7d92645618e6448484b49a30e35240f232cf4141bc92e'
  },
  {
    name: 'retail.xlsx',
    url: 'https://archive.ics.uci.edu/static/public/352/online+retail.zip',
    sha256: '43465a06f2ccf7c8b5bd2892bc7defb52f97487934fe93b16ae4c3936424676d'
  }
]

const dir = path.resolve(process.env.NCURATOR_OFFICE_FIXTURES || '.codex-tmp/office-samples')

function check(bytes: Buffer, sha256: string, name: string) {
  if (createHash('sha256').update(bytes).digest('hex') !== sha256)
    throw Error('Checksum mismatch for ' + name)
}

// Only an explicitly named, pinned public file may be read from the cache.
export async function officeInput(name: string): Promise<string> {
  if (name.startsWith('tests/fixtures/')) {
    const root = (await realpath('tests/fixtures')) + path.sep
    if (!(await realpath(name)).startsWith(root) || !(await lstat(name)).isFile())
      throw Error('Invalid Office fixture: ' + name)
    return name
  }
  const source = sources.find((item) => item.name === name)
  if (!source) throw Error('Unknown Office input: ' + name)
  const file = path.join(dir, name)
  const stat = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!stat) {
    await mkdir(dir, { recursive: true })
    let bytes: Buffer = execFileSync(
      'curl',
      [
        '-q',
        '-fsSL',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--max-time',
        '120',
        '--max-filesize',
        '32000000',
        '-A',
        'Mozilla/5.0',
        source.url
      ],
      { maxBuffer: 32000000 }
    )
    if (name === 'retail.xlsx') {
      check(
        bytes,
        'f5385cbb54bbebf7196389109c6b0621faab0c304e3702548165e71c84aede8b',
        'online+retail.zip'
      )
      const zip = await JSZip.loadAsync(bytes)
      const entry = zip.file('Online Retail.xlsx')
      if (!entry) throw Error('Missing retail workbook')
      bytes = await entry.async('nodebuffer')
    }
    check(bytes, source.sha256, name)
    const pending = file + '.' + randomUUID()
    try {
      await writeFile(pending, bytes, { flag: 'wx' })
      await link(pending, file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
    } finally {
      await rm(pending, { force: true })
    }
  }
  if (!(await lstat(file)).isFile()) throw Error('Invalid cached Office input: ' + name)
  check(await readFile(file), source.sha256, name)
  return file
}

export function verifyOfficeInput(name: string, bytes: Buffer) {
  const source = sources.find((item) => item.name === name)
  if (source) check(bytes, source.sha256, name)
}
