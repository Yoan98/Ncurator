import type { FamilyToolSpecs } from '../types'
import {
  renderTerminalRunModelError,
  renderTerminalRunModelResult
} from '../../shared/modelToolResultRenderers'
import { getTerminalRunSchema, TERMINAL_WRITE_STDIN_SCHEMA } from './toolSchemas'

export const terminalToolSpecs = {
  terminal_run: {
    description:
      '在本机执行命令、读取和搜索文本文件。输出过长时用 terminal_write_stdin 续读。需要复用 Shell 时可启动交互式 Shell。',
    inputSchema: ({ platform }) => getTerminalRunSchema(platform),
    supportsParallel: true,
    modelResult: {
      renderSuccess: renderTerminalRunModelResult,
      renderError: renderTerminalRunModelError
    }
  },
  terminal_write_stdin: {
    description: '续读已有终端会话的输出、向 PTY 发送输入、中断程序或关闭会话。',
    inputSchema: TERMINAL_WRITE_STDIN_SCHEMA,
    supportsParallel: true,
    modelResult: { renderSuccess: renderTerminalRunModelResult }
  }
} as const satisfies FamilyToolSpecs<'terminal'>
