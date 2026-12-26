export const AI_RUN_STATUSES = ['running', 'continued', 'completed', 'failed', 'cancelled'] as const
/**
 * 模型调用空闲看门狗：连续多久没有任何模型输出（含推理与工具分片）才中止，不是单次调用总时长上限。
 * 与服务端 `UPSTREAM_IDLE_TIMEOUT_MS = 180_000` 配对：桌面 240 秒必须大于服务端 180 秒，
 * 保证连接卡住时先由服务端返回明确的 `upstream_timeout`，桌面只做兜底兜底，不抢先切断长思考。
 */
export const AI_LLM_CALL_IDLE_TIMEOUT_MS = 240_000
/** Max automatic retries after the first LLM failure (UI: 正在重试 n/5). */
export const AI_LLM_CALL_MAX_RETRY_ATTEMPTS = 5
/** Fixed wait after each failed attempt before the next automatic retry. */
export const AI_LLM_CALL_RETRY_INTERVAL_MS = 10_000