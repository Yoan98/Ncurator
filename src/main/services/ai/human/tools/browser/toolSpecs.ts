import type { FamilyToolSpecs } from '../types'
import {
  browserOpenSchema,
  browserListTabsSchema,
  browserInspectSchema,
  browserActSchema,
  browserActInstructionSchema,
  browserScrollSchema,
  browserScreenshotSchema
} from './toolSchemas'
import {
  renderBrowserUseModelError,
  renderBrowserUseModelResult
} from '../../shared/modelToolResultRenderers'

const modelResult = {
  renderSuccess: renderBrowserUseModelResult,
  renderError: renderBrowserUseModelError
}

export const browserToolSpecs = {
  browser_open: {
    description: '打开网址并返回 tabId 和最终地址。',
    inputSchema: browserOpenSchema,
    modelResult
  },
  browser_list_tabs: {
    description: '列出可用标签页的 ID、标题、网址和活动状态。',
    inputSchema: browserListTabsSchema,
    modelResult
  },
  browser_inspect: {
    description: '提取页面内容或查找可执行的动作。',
    inputSchema: browserInspectSchema,
    modelResult
  },
  browser_act: {
    description: '执行已找到的候选动作。',
    inputSchema: browserActSchema,
    modelResult
  },
  browser_act_instruction: {
    description: '按自然语言执行单个页面动作。已有准确的 actionId 时用 browser_act。',
    inputSchema: browserActInstructionSchema,
    modelResult
  },
  browser_scroll: {
    description: '滚动指定标签页。',
    inputSchema: browserScrollSchema,
    modelResult
  },
  browser_screenshot: {
    description: '截取指定标签页当前可见区域，返回截图引用。',
    inputSchema: browserScreenshotSchema,
    modelResult
  }
} as const satisfies FamilyToolSpecs<'browser'>
