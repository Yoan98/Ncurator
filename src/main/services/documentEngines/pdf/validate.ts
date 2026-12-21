import { openPdfReader } from './reader'
export async function validatePdf(bytes: Buffer) {
  if (
    !bytes.subarray(0, 8).toString('ascii').startsWith('%PDF-') ||
    !bytes.subarray(-1024).includes('%%EOF')
  )
    throw Error('INVALID_DOCUMENT')
  const task = openPdfReader(new Uint8Array(bytes), { stopAtErrors: true })
  try {
    const reader = await task.promise
    if (!reader.numPages) throw Error('INVALID_DOCUMENT')
    for (let i = 1; i <= reader.numPages; i++) {
      const page = await reader.getPage(i)
      if (page.view[0] >= page.view[2] || page.view[1] >= page.view[3])
        throw Error('INVALID_DOCUMENT')
    }
  } finally {
    await task.destroy()
  }
}
