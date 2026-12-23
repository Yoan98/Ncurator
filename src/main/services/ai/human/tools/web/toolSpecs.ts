import type { FamilyToolSpecs } from '../types'
import { WEB_SEARCH_SCHEMA, WEB_FETCH_SCHEMA } from './toolSchemas'
import { renderWebSearchModelResult } from '../../shared/modelToolResultRenderers'

const modelResult = { renderSuccess: renderWebSearchModelResult }

export const webToolSpecs = {
  web_search: {
    description: '按关键词搜索公开网页，返回标题、摘要和 URL。读取正文可用 web_fetch。',
    inputSchema: WEB_SEARCH_SCHEMA,
    modelResult
  },
  web_fetch: {
    description: '读取单个公开 URL 的正文和最终地址。依赖标签页状态或交互时用 browser 组。',
    inputSchema: WEB_FETCH_SCHEMA,
    modelResult
  }
} as const satisfies FamilyToolSpecs<'web'>
