import { TOOL_RESULT_SPILL_MAX_CHARS } from '../../shared/toolResultPersistence'

// 终端保留的滚动历史字符数（缓冲上限），只影响会话内能回读的最远内容，不直接进入模型上下文。
export const TERMINAL_RETAINED_SCROLLBACK_CHARS = 1_000_000

// 单次 terminal_run / terminal_write_stdin 返回的字符上限：占工具结果字符上限的比例。
export const TERMINAL_READ_MAX_RATIO = 1 / 2

export const TERMINAL_READ_MAX_CHARS = Math.max(
  1,
  Math.floor(TOOL_RESULT_SPILL_MAX_CHARS * TERMINAL_READ_MAX_RATIO)
)

// 每个 run 最多同时运行的终端会话数，避免单轮长命令无限制堆积。
export const TERMINAL_MAX_CONCURRENT_SESSIONS = 5

// 同一伙伴共享上限。满额时仅回收已退出的会话，活跃进程由用户或模型显式关闭。
export const TERMINAL_MAX_SESSIONS_PER_CHAT = 8

// terminal_run 未指定 maxWaitSeconds 时，默认盯命令结束的秒数；到点后让出控制权，命令继续执行。
export const TERMINAL_DEFAULT_WATCH_SECONDS = 8

// 单次调用盯命令结束的上限秒数。它是「最多等多久」而不是「必须等这么久」：
// 命令提前结束就提前返回，到这里只是让出控制权的天花板。
// 超过上限由 schema 直接拒绝，让模型改在范围内重试；长任务靠多次 terminal_write_stdin 接力。
export const TERMINAL_MAX_WATCH_SECONDS = 120
export const TERMINAL_MAX_READ_WAIT_SECONDS = 600
