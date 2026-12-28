import { browserHelp } from './command'

async function main() {
  const args = process.argv.slice(2)
  if (!args.length || args[0] === '--help' || (args.length === 2 && args[1] === '--help')) {
    try {
      console.log(browserHelp(args[0] === '--help' ? args[1] : args[0]))
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    }
    return
  }
  const url = process.env.NCURATOR_BROWSER_REQUEST
  if (!url) throw Error('内置浏览器服务不可用。')
  const response = await fetch(url, { method: 'POST', body: JSON.stringify(args) })
  const text = await response.text()
  if (!response.ok) process.exitCode = 1
  console.log(text)
}

void main().catch((error: Error) => {
  console.error('浏览器命令未完成，操作前请先核实页面状态。', error.message)
  process.exitCode = 1
})
