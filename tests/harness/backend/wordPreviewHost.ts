import { app } from 'electron'
import fs from 'node:fs/promises'
import { renderWord } from '../../../src/main/services/documentEngines/word/render'

const [input, partner, page] = process.argv.slice(2)
app.on('window-all-closed', () => {})
app.dock?.hide()
app
  .whenReady()
  .then(async () => {
    const preview = await renderWord(
      await fs.readFile(input),
      partner,
      page ? Number(page) : undefined,
      AbortSignal.timeout(60000)
    )
    await fs.writeFile(input + '.json', JSON.stringify(preview))
    app.exit(0)
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
