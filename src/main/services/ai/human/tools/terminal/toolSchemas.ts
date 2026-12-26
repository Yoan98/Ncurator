import path from 'node:path'
import type { AiRuntimePlatform } from '../../../types'
import { z } from 'zod/v4'
import { TERMINAL_MAX_WATCH_SECONDS, TERMINAL_MAX_READ_WAIT_SECONDS } from './terminalConstants'

// Windows 路径必须明确盘符或 UNC 共享名，单个根分隔符仍依赖当前盘符。
const isAbsoluteDirectory = (value: string, platform: AiRuntimePlatform): boolean =>
  platform === 'windows'
    ? path.win32.isAbsolute(value) && path.win32.parse(value).root.length > 1
    : path.posix.isAbsolute(value)

const createTerminalRunSchema = (platform: AiRuntimePlatform) =>
  z.object({
    command: z.string().trim().min(1).describe('要在终端执行的命令'),
    description: z.string().optional().describe('命令用途，供用户查看'),
    tty: z.boolean().optional().describe('默认使用普通管道，需要终端交互时设为 true 分配 PTY。'),
    workdir: z
      .string()
      .trim()
      .refine((value) => isAbsoluteDirectory(value, platform), {
        error: (issue) =>
          `必须是绝对路径，收到 ${JSON.stringify(issue.input)}。可省略该字段使用用户主目录。`
      })
      .optional()
      .describe('绝对路径，省略时使用用户主目录。'),
    maxWaitSeconds: z
      .number()
      .int()
      .nonnegative()
      .max(TERMINAL_MAX_WATCH_SECONDS)
      .optional()
      .describe('等待秒数，到时返回，命令继续执行。')
  })

const runSchemas = {
  macos: createTerminalRunSchema('macos'),
  windows: createTerminalRunSchema('windows')
}

export const getTerminalRunSchema = (platform: AiRuntimePlatform) => runSchemas[platform]

export const TERMINAL_WRITE_STDIN_SCHEMA = z
  .object({
    terminalId: z.string().trim().min(1).describe('terminal_run 返回的终端会话 ID'),
    chars: z
      .string()
      .optional()
      .describe('无 action 时，省略或传空串只读取输出。提交输入时在末尾加换行符 \\n。'),
    action: z
      .enum(['interrupt', 'close'])
      .optional()
      .describe('interrupt 中断程序，close 关闭终端。不得同时提供非空 chars。'),
    maxWaitSeconds: z
      .number()
      .int()
      .nonnegative()
      .max(TERMINAL_MAX_READ_WAIT_SECONDS)
      .optional()
      .describe('等待进程退出的秒数，默认立即读取。到时返回当前输出，进程继续运行。'),
    readEndPosition: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        '读取输出的起始位置。省略时从上次已交付的位置续读，传 0 从会话起点回读，受历史保留范围限制。'
      )
  })
  .refine((x) => !(x.action && x.chars), {
    path: ['chars'],
    message: 'action 与非空 chars 不能同时提供'
  })

export type {
  TerminalRunOutput,
  TerminalSessionLimitOutput,
  TerminalToolStatus
} from './outputTypes'
