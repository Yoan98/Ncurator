import type { FamilyToolSpecs } from '../types'
import {
  renderKbListDocumentsModelResult,
  renderKbModelError,
  renderKbSearchModelResult
} from '../../shared/modelToolResultRenderers'
import { KB_LIST_DOCUMENTS_SCHEMA, KB_SEARCH_SCHEMA } from './toolSchemas'

export const kbToolSpecs = {
  kb_search: {
    description: '检索工作区知识库中的相关内容片段。',
    inputSchema: KB_SEARCH_SCHEMA,
    supportsParallel: true,
    modelResult: {
      renderSuccess: renderKbSearchModelResult,
      renderError: renderKbModelError
    }
  },
  kb_list_documents: {
    description: '列出工作区知识库中已索引的文档。',
    inputSchema: KB_LIST_DOCUMENTS_SCHEMA,
    supportsParallel: true,
    modelResult: {
      renderSuccess: renderKbListDocumentsModelResult,
      renderError: renderKbModelError
    }
  }
} as const satisfies FamilyToolSpecs<'kb'>
