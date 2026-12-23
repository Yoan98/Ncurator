import { tool } from '@langchain/core/tools'
import type { z } from 'zod/v4'
import type { RuntimeToolName } from '../../../../../../shared/runtimeCapabilities'
import type { JsonObject, JsonValue, IpcJsonValue } from '../../../../../../shared/types'
import { TOOL_SPECS, resolveToolSchema } from '../registry'
import type { ToolSchemaContext } from '../types'
import { withToolLifecycle } from './lifecycle'
import type { ToolEventEmitter } from './toolEvents'

type InputSchema<N extends RuntimeToolName> = (typeof TOOL_SPECS)[N]['inputSchema']
type ToolInput<N extends RuntimeToolName> = z.output<
  InputSchema<N> extends (ctx: ToolSchemaContext) => infer S ? S : InputSchema<N>
>

type Binding<N extends RuntimeToolName> = (InputSchema<N> extends z.ZodObject
  ? { ctx?: never }
  : { ctx: ToolSchemaContext }) &
  (
    | {
        emitter: ToolEventEmitter
        execute: (args: ToolInput<N>, name: N) => Promise<JsonValue>
        display?: (args: ToolInput<N>) => JsonObject | undefined
      }
    | {
        emitter?: never
        execute: (args: ToolInput<N>, name: N) => Promise<IpcJsonValue>
      }
  )

// 传入 emitter 时统一投递开始与结束事件。自管会话或由节点投递事件的工具只绑定契约。
export function bindTool<N extends RuntimeToolName>(name: N, binding: Binding<N>) {
  const spec = TOOL_SPECS[name]
  const schema = resolveToolSchema(spec, binding.ctx)
  return tool(
    async (input) => {
      const args = input as ToolInput<N>
      if (!binding.emitter) return binding.execute(args, name)
      const { emitter, execute, display } = binding
      return withToolLifecycle({
        emitter,
        toolName: name,
        args,
        displayInput: display?.(args),
        execute: async (session) => {
          const data = await execute(args, name)
          const error =
            data &&
            typeof data === 'object' &&
            !Array.isArray(data) &&
            typeof data.error === 'string'
              ? data.error
              : undefined
          if (error) session.fail(error, { toolName: name, ok: false, data })
          else session.succeed({ toolName: name, ok: true, data })
          return data
        },
        onError: (error, session) =>
          session.fail(error.message, { toolName: name, ok: false, data: { error: error.message } })
      })
    },
    { name, description: spec.description, schema }
  )
}
