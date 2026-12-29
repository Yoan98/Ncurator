import { createInterface } from 'node:readline'
import { request } from 'node:http'
import { videoHelp } from './help'
import { failure } from './protocol'

async function run(argv: string[]) {
  if (process.env.NCURATOR_VIDEO_RENDER) {
    const { renderComposite } = await import('./composite')
    await renderComposite(process.env.NCURATOR_VIDEO_RENDER)
    return
  }
  if (argv.includes('--help')) {
    console.log(videoHelp(argv))
    return
  }
  const endpoint = process.env.NCURATOR_VIDEO_REQUEST
  if (!endpoint) throw Error('Run ncurator-video from the desktop app terminal')
  await new Promise<void>((resolve, reject) => {
    const req = request(endpoint, { method: 'POST' }, (res) => {
      // Progress never contaminates stdout, even when the command is piped.
      const lines = createInterface({ input: res })
      let received = false
      lines.on('line', (line) => {
        try {
          const record = JSON.parse(line)
          if (typeof record.progress === 'string') console.error(record.progress)
          else {
            received = true
            if (record.error !== undefined || res.statusCode !== 200) {
              process.exitCode = 1
              console.error(line)
            } else console.log(line)
          }
        } catch (error) {
          reject(error)
        }
      })
      lines.on('close', () => (received ? resolve() : reject(Error('Video command interrupted'))))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(JSON.stringify({ argv, cwd: process.cwd() }))
  })
}
void run(process.argv.slice(2)).catch((error) => {
  console.error(JSON.stringify(failure(error)))
  process.exitCode = 1
})
