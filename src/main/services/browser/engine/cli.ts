import { browserHelp } from './command'

async function main() {
  const args = process.argv.slice(2)
  if (!args.length || args[0] === '--help' || (args.length === 2 && args[1] === '--help')) {
    console.log(browserHelp)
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
