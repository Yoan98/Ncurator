import { parseArgs } from 'node:util'

const tab = 'tabId: string，必填，open 或 tabs 返回的标签页 ID。'

const help: Record<string, string> = {
  tabs: `tabs
列出当前范围内的内置浏览器标签页，返回 tabId、标题、网址和活动状态。`,

  open: `open <url> [--tab <tabId>]
- url: string，必填，目标网址。
- --tab: string，可选，在指定标签页导航，省略时新建标签页。
返回 tabId、标题和最终网址。`,

  extract: `extract <tabId> <instruction>
- ${tab}
- instruction: string，必填，需要提取的信息。
返回页面信息和提取的正文。`,

  observe: `observe <tabId> <instruction>
- ${tab}
- instruction: string，必填，需要查找的操作目标。
仅观察，返回候选动作的 actionId、类型、参数、选择器和描述。`,

  act: `act --action-id <actionId> [--text <text>]
- --action-id: string，必填，来自 observe 的一次性候选 ID。失效时重新观察。
- --text: string，可选，仅用于填入文本或按键。

act --tab <tabId> --instruction <instruction>
- --tab: string，必填，open 或 tabs 返回的标签页 ID。
- --instruction: string，必填，用自然语言描述一个页面动作。

两种用法任选其一，已有准确的 actionId 时优先执行候选。返回操作结果和页面信息。`,

  scroll: `scroll <tabId> [--direction up|down] [--percentage <number>]
- ${tab}
- --direction: string，可选，up 或 down，默认 down。
- --percentage: number，可选，按可视区域高度计算的百分比，范围 1 到 200，默认 80。
返回滚动结果和页面信息。`,

  screenshot: `screenshot <tabId>
- ${tab}
截取当前可见区域，返回可用 read_image 查看图片的文件路径。`
}

export function browserHelp(command?: string): string {
  if (command !== undefined) {
    if (!Object.hasOwn(help, command))
      throw Error('未知的浏览器命令。使用 ncurator-browser --help 查看用法。')
    return 'ncurator-browser ' + help[command]
  }
  return [
    'ncurator-browser <命令>  ·  使用 ncurator-browser <命令> --help 查看单项用法',
    ...Object.values(help)
  ].join('\n\n')
}

const required = (name: string, value?: string) => {
  if (!value?.trim()) throw Error(`缺少必填参数 ${name}，应为非空字符串。`)
  return value.trim()
}

export function parseBrowserCommand(argv: string[]) {
  const [name, ...args] = argv
  const { values, positionals, tokens } = parseArgs({
    args,
    tokens: true,
    allowPositionals: true,
    strict: true,
    options: {
      tab: { type: 'string' },
      'action-id': { type: 'string' },
      text: { type: 'string' },
      instruction: { type: 'string' },
      direction: { type: 'string' },
      percentage: { type: 'string' }
    }
  })
  function check(count: number, ...options: string[]) {
    if (positionals.length > count)
      throw Error(`${name} 最多接受 ${count} 个位置参数，收到 ${positionals.length} 个。`)
    const seen = new Set<string>()
    for (const token of tokens) {
      if (token.kind !== 'option') continue
      if (!options.includes(token.name)) throw Error(`${name} 的此种用法不支持 --${token.name}。`)
      if (seen.has(token.name)) throw Error(`--${token.name} 只能指定一次。`)
      seen.add(token.name)
    }
  }
  switch (name) {
    case 'tabs':
      check(0)
      return { action: 'list_tabs' } as const
    case 'open':
      check(1, 'tab')
      return {
        action: 'navigate',
        url: required('url', positionals[0]),
        ...(values.tab !== undefined ? { tabId: required('--tab', values.tab) } : {})
      } as const
    case 'extract':
    case 'observe':
      check(2)
      return {
        action: name,
        tabId: required('tabId', positionals[0]),
        instruction: required('instruction', positionals[1])
      } as const
    case 'act':
      if (values['action-id'] !== undefined || values.text !== undefined) {
        check(0, 'action-id', 'text')
        return {
          action: 'act',
          actionId: required('--action-id', values['action-id']),
          ...(values.text !== undefined ? { text: values.text } : {})
        } as const
      }
      check(0, 'tab', 'instruction')
      return {
        action: 'act_instruction',
        tabId: required('--tab', values.tab),
        instruction: required('--instruction', values.instruction)
      } as const
    case 'screenshot':
      check(1)
      return { action: 'screenshot', tabId: required('tabId', positionals[0]) } as const
    case 'scroll': {
      check(1, 'direction', 'percentage')
      const tabId = required('tabId', positionals[0])
      const direction = values.direction ?? 'down'
      const percentage = Number(values.percentage ?? 80)
      if (direction !== 'up' && direction !== 'down') throw Error('--direction 应为 up 或 down。')
      if (!Number.isFinite(percentage) || percentage < 1 || percentage > 200)
        throw Error('--percentage 应为 1 到 200 之间的数字。')
      return { action: 'scroll', tabId, direction, percentage } as const
    }
    default:
      throw Error('未知的浏览器命令。')
  }
}
