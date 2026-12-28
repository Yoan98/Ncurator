import { parseArgs } from 'node:util'

export const browserHelp = `ncurator-browser <命令>
  tabs                                           列出当前范围内的内置浏览器标签页
  open <url> [--tab <tabId>]                     默认新建，指定标签时在原页导航
  extract <tabId> <instruction>                   提取页面信息
  observe <tabId> <instruction>                   查找可操作目标，返回候选动作和一次性 actionId
  act --action-id <actionId> [--text <text>]     执行候选，只有输入或按键动作可指定文本
  act --tab <tabId> --instruction <instruction>   按描述执行一个动作
  scroll <tabId> [--direction up|down] [--percentage 1-200]
                                                 按视口高度滚动，默认向下 80%
  screenshot <tabId>                             截取当前可见区域，返回可用 read_image 查看的路径`

const nonEmpty = (value?: string) => {
  if (!value?.trim()) throw Error('缺少必填参数。')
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
  const flags = Object.keys(values)
  function check(count: number, ...options: string[]) {
    if (
      positionals.length !== count ||
      flags.some((key) => !options.includes(key)) ||
      tokens.filter((t) => t.kind === 'option').length !== flags.length
    )
      throw Error('参数数量或组合不正确。')
  }
  switch (name) {
    case 'tabs':
      check(0)
      return { action: 'list_tabs' } as const
    case 'open':
      check(1, 'tab')
      return {
        action: 'navigate',
        url: nonEmpty(positionals[0]),
        ...(values.tab !== undefined ? { tabId: nonEmpty(values.tab) } : {})
      } as const
    case 'extract':
    case 'observe':
      check(2)
      return {
        action: name,
        tabId: nonEmpty(positionals[0]),
        instruction: nonEmpty(positionals[1])
      } as const
    case 'act':
      if (values['action-id'] !== undefined) {
        check(0, 'action-id', 'text')
        return {
          action: 'act',
          actionId: nonEmpty(values['action-id']),
          ...(values.text !== undefined ? { text: values.text } : {})
        } as const
      }
      check(0, 'tab', 'instruction')
      return {
        action: 'act_instruction',
        tabId: nonEmpty(values.tab),
        instruction: nonEmpty(values.instruction)
      } as const
    case 'screenshot':
      check(1)
      return { action: 'screenshot', tabId: nonEmpty(positionals[0]) } as const
    case 'scroll': {
      check(1, 'direction', 'percentage')
      const direction = values.direction ?? 'down'
      const percentage = Number(values.percentage ?? 80)
      if (
        (direction !== 'up' && direction !== 'down') ||
        !Number.isFinite(percentage) ||
        percentage < 1 ||
        percentage > 200
      )
        throw Error('滚动方向应为 up 或 down，百分比范围为 1 到 200。')
      return { action: 'scroll', tabId: nonEmpty(positionals[0]), direction, percentage } as const
    }
    default:
      throw Error('未知的浏览器命令。')
  }
}
