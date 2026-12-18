import path from 'node:path'
import type { AiRuntimePlatform } from '../../../types'
import { getAiRuntimePlatform } from '../../../utils/platform'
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
    workdir: z
      .string()
      .trim()
      .refine((value) => isAbsoluteDirectory(value, platform), {
        error: (issue) =>
          `必须是绝对路径，收到 ${JSON.stringify(issue.input)}。可省略该字段使用用户主目录。`
      })
      .optional()
      .describe('本次命令的工作目录，必须是绝对路径，省略时使用用户主目录。'),
    maxWaitSeconds: z
      .number()
      .int()
      .nonnegative()
      .max(TERMINAL_MAX_WATCH_SECONDS)
      .optional()
      .describe(
        `本次调用最长盯着命令结束的秒数，最多 ${TERMINAL_MAX_WATCH_SECONDS}；它只是盯着看的时间，到点后命令继续执行`
      )
  })

const runSchemas = {
  macos: createTerminalRunSchema('macos'),
  windows: createTerminalRunSchema('windows')
}

export const getTerminalRunSchema = (platform: AiRuntimePlatform) => runSchemas[platform]
export const TERMINAL_RUN_SCHEMA = getTerminalRunSchema(getAiRuntimePlatform())

export const TERMINAL_READ_SCHEMA = z.object({
  terminalId: z.string().trim().min(1).describe('terminal_run 返回的终端会话 ID'),
  maxWaitSeconds: z
    .number()
    .int()
    .nonnegative()
    .max(TERMINAL_MAX_READ_WAIT_SECONDS)
    .optional()
    .describe(
      `默认立即读取。可等待命令结束，最多 ${TERMINAL_MAX_READ_WAIT_SECONDS} 秒。到点仍在运行则返回当前输出，不中断命令`
    ),
  readEndPosition: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('上次读取结束位置；省略时从会话起始位置读取')
})

export const TERMINAL_STOP_SCHEMA = z.object({
  terminalId: z
    .string()
    .trim()
    .min(1)
    .describe('要中断并关闭的终端会话 ID（terminal_run 返回的 terminalId）')
})

export type {
  TerminalReadOutput,
  TerminalRunOutput,
  TerminalSessionLimitOutput,
  TerminalStopOutput,
  TerminalToolStatus
} from './outputTypes'
