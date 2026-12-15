import { z } from 'zod/v4'
import type { JSONSchema } from 'zod/v4/core'
import { commands, type Command } from './protocol'
import { operations } from './schema'

function fields(s: JSONSchema.BaseSchema, indent = ''): string {
  const alternatives = s.anyOf ?? s.oneOf
  if (alternatives)
    return alternatives
      .map((v) => (typeof v === 'boolean' ? String(v) : fields(v, indent)))
      .join(' | ')
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum) return s.enum.join('|')
  if (s.type === 'array' && s.items && typeof s.items === 'object' && !Array.isArray(s.items))
    return '[' + fields(s.items, indent) + ']'
  if (s.properties) {
    const lines = Object.entries(s.properties).map(([name, v]) => {
      if (typeof v === 'boolean') return ''
      return (
        indent +
        '  ' +
        name +
        (s.required?.includes(name) ? '' : '?') +
        ': ' +
        fields(v, indent + '  ') +
        (v.description ? '  ' + v.description : '')
      )
    })
    return '{\n' + lines.join('\n') + '\n' + indent + '}'
  }
  const constraints = [
    s.minimum != null ? '≥' + s.minimum : '',
    s.exclusiveMinimum != null ? '>' + s.exclusiveMinimum : '',
    s.maximum != null && s.maximum < Number.MAX_SAFE_INTEGER ? '≤' + s.maximum : ''
  ].filter(Boolean)
  return [s.type, ...constraints].join(' ')
}
export function videoHelp(args: string[]) {
  const [cmd, topic, ...rest] = args.filter((s) => s !== '--help')
  const base =
    '时间单位秒，区间 [start,end)。命令的相对路径以终端当前目录为准，操作文件内路径以工程目录为准。已有输出文件不会被覆盖。成功返回 JSON，失败退出码非零。'
  const usage = ({ usage, description }: (typeof commands)[Command]) =>
    'ncurator-video ' + usage + '\n  ' + description
  if (!cmd)
    return [
      'ncurator-video · 检查素材，剪辑和合成多轨视频',
      ...Object.values(commands).map(usage),
      base,
      '执行 ncurator-video <命令> --help 查看详细说明。'
    ].join('\n\n')
  if (rest.length || !Object.hasOwn(commands, cmd) || (topic && cmd !== 'apply'))
    throw Error('See ncurator-video --help')
  if (cmd !== 'apply') return usage(commands[cmd as Command]) + '\n' + base
  if (topic) {
    const op = operations.find((o) => o.shape.op.value === topic)
    if (!op) throw Error('See ncurator-video apply --help')
    return (
      op.description +
      '。? 表示可选，时间单位秒，框坐标归一化。\n' +
      fields(z.toJSONSchema(op, { io: 'input' }))
    )
  }
  return [
    usage(commands.apply),
    base,
    '单条操作也使用数组。后续操作可用前面创建的 ID。省略 ID 自动生成。导入大量字幕时仅返回部分 ID，用 timeline 查询。新工程用首个视频确定画布，或先设置 canvas。',
    'V1、V2…从下向上叠放，A1、A2…同时混音。同一批中可以交换位置，保存时同轨对象只允许转场重叠。at 和 range 使用工程时间，sourceRange 使用原片时间。关键帧相对对象起点，轨道关键帧使用工程时间。',
    ...operations.map((o) => o.shape.op.value + '  ' + o.description),
    '执行 ncurator-video apply --help <操作名> 查看字段类型、默认值与限制。'
  ].join('\n')
}
