import { z } from 'zod/v4'
import { TERMINAL_MAX_WATCH_SECONDS, TERMINAL_MAX_READ_WAIT_SECONDS } from './terminalConstants'

export const TERMINAL_RUN_SCHEMA = z.object({
  command: z.string().trim().min(1).describe('要在终端执行的命令'),
  description: z.string().optional().describe('命令用途，供用户查看'),
  workdir: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('本次命令的工作目录，相对路径基于用户主目录解析'),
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
