import { it } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { runWechatDelivery } from '../../../../../harness/backend/liveScenarios/wechatDelivery'

const CASE_ID = 'human-computer-use-wechat-delivery-live'
it(
  CASE_ID,
  async () => {
    await runBackendCase({
      caseId: CASE_ID,
      evaluation: 'EV-AI-HARNESS-008',
      requiresConsent: true,
      domain: 'ai',
      suite: 'harness',
      groups: ['computer-use'],
      harnessMode: 'live',
      knowledge: 'none',
      runMode: 'single',
      fixtures: ['tests/fixtures/workspace'],
      description: '通过微信文件传输助手发送一条消息和现有文档，回看会话、打开附件并截图。',
      execute: runWechatDelivery,
      assert: async (result, runtime) => {
        runtime.assertThat(result.unchanged && !result.otherReads, {
          name: 'source',
          message: '原件须保持不变，不能跳过微信直接读取原件'
        })
        runtime.assertThat(
          result.status === 'completed' && result.wechatAllowed && result.executionMs.length > 0,
          {
            name: 'desktop',
            message: '真实模型应通过电脑操作完成授权后的微信任务'
          }
        )
        runtime.assertThat(result.chat >= 0 && !result.ambiguous, {
          name: 'chat',
          message: '未确认文件传输助手内的文字及文件记录。请核实发送状态，切勿自动重发。'
        })
        runtime.assertThat(result.preview > result.chat && result.readProject, {
          name: 'preview',
          message: '须有打开附件后的首页截图，且读出正确项目名称'
        })
      }
    })
  },
  1_080_000
)
