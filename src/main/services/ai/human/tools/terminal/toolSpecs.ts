import { z } from 'zod/v4'
import type { HumanToolSpec } from '../types'
import type { AiRuntimePlatform } from '../../../types'
import { getAiRuntimePlatform } from '../../../utils/platform'
import {
  renderTerminalRunModelError,
  renderTerminalRunModelResult
} from '../../shared/modelToolResultRenderers'
import {
  getTerminalRunSchema,
  TERMINAL_WRITE_STDIN_SCHEMA,
  TERMINAL_RUN_SCHEMA
} from './toolSchemas'

type TerminalRunToolSpec = HumanToolSpec<
  z.infer<typeof TERMINAL_RUN_SCHEMA>,
  'terminal_run',
  'terminal'
>

export const createTerminalRunToolSpec = (
  platform: AiRuntimePlatform = getAiRuntimePlatform()
): TerminalRunToolSpec => ({
  name: 'terminal_run',
  familyId: 'terminal',
  toolsetIds: ['terminal'],
  inputSchema: getTerminalRunSchema(platform),
  promptSpec: {
    name: 'terminal_run',
    description:
      '在用户本机启动命令。默认使用普通管道，工作目录默认为用户主目录。需要终端环境或交互输入时设置 tty=true。需要持续复用 Shell 时，可主动启动交互式 Shell。'
  },
  supportsParallel: true,
  modelResult: {
    renderSuccess: renderTerminalRunModelResult,
    renderError: renderTerminalRunModelError
  }
})

export const TERMINAL_WRITE_STDIN_TOOL_SPEC: HumanToolSpec<
  z.infer<typeof TERMINAL_WRITE_STDIN_SCHEMA>,
  'terminal_write_stdin',
  'terminal'
> = {
  name: 'terminal_write_stdin',
  familyId: 'terminal',
  toolsetIds: ['terminal'],
  inputSchema: TERMINAL_WRITE_STDIN_SCHEMA,
  promptSpec: {
    name: 'terminal_write_stdin',
    description:
      '操作已有终端会话并返回近期输出。省略 chars 或传入空字符串可续读输出。向 PTY 发送字符可继续交互或执行命令。通过 action 中断程序或关闭终端。'
  },
  supportsParallel: true,
  modelResult: { renderSuccess: renderTerminalRunModelResult }
}
export const TERMINAL_RUN_TOOL_SPEC = createTerminalRunToolSpec()
export const TERMINAL_TOOL_SPECS = [TERMINAL_RUN_TOOL_SPEC, TERMINAL_WRITE_STDIN_TOOL_SPEC] as const
