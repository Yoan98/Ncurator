import { describe, expect, it } from 'vitest'
import {
  activityHeader,
  buildAssistantTimeline,
  reduceAssistantProcessGroups
} from '../../../harness/core/assistantProcessGroups'
import {
  isAssistantActivityToolGroup,
  isAssistantRunAlive,
  isBrainThinkingOpenInLog,
  resolveAssistantLiveTailOwner
} from '../../../../src/shared/assistantProcessLiveness'

describe('latest activity', () => {
  it.each([
    ['web_search', {}, 'web', 'web'],
    ['web_fetch', {}, 'web', 'fetch'],
    ['browser_open', {}, 'browser', 'navigate'],
    ['browser_list_tabs', {}, 'browser', 'tabs'],
    ['browser_inspect', { mode: 'observe' }, 'browser', 'look'],
    ['browser_inspect', { mode: 'extract' }, 'browser', 'extract'],
    ['browser_act', {}, 'browser', 'click'],
    ['browser_act_instruction', {}, 'browser', 'click'],
    ['browser_scroll', {}, 'browser', 'scroll'],
    ['browser_screenshot', {}, 'browser', 'camera']
  ] as const)(
    'groups %s and renders its current action icon (row %$)',
    (toolName, input, category, glyph) => {
      const groups = reduceAssistantProcessGroups([], {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: 'group',
        itemId: 'item',
        createdAt: 1,
        display: { kind: 'tool', toolName, input }
      })
      const [entry] = buildAssistantTimeline({ groups, messageId: 'message', thoughts: [] })
      if (entry.kind !== 'activity') throw Error('expected activity')
      expect(entry.category).toBe(category)
      expect(activityHeader(entry, undefined, [], true).glyph).toBe(glyph)
    }
  )

  it.each([
    [
      'browser_act',
      { method: 'click', instruction: '悬停后出现的退出登录按钮' },
      '正在点击 悬停后出现的退出登录按钮'
    ],
    ['browser_act', { method: 'click', instruction: '打开产品说明' }, '正在打开产品说明'],
    ['browser_act', { instruction: '打开产品说明' }, '正在打开产品说明'],
    [
      'browser_act',
      { method: 'hover', instruction: '消息图标，悬停可查看详情。' },
      '正在悬停 消息图标'
    ],
    ['browser_act', { method: 'fill', instruction: '操作备注输入框' }, '正在填写 操作备注输入框'],
    ['browser_act', { method: 'click', instruction: '退出登录按钮' }, '正在点击 退出登录按钮'],
    ['browser_inspect', { mode: 'observe', instruction: '导航菜单' }, '正在查看网页 · 导航菜单'],
    ['browser_act', { actionId: 'click-13' }, '正在操作网页'],
    ['browser_inspect', { mode: 'observe', instruction: '查看导航菜单' }, '正在查看导航菜单'],
    ['browser_screenshot', { tabId: 'tab_03' }, '正在截取网页'],
    ['browser_scroll', { tabId: 'tab_03' }, '正在滚动网页'],
    ['memory', { action: 'edit' }, '正在更新记忆'],
    ['terminal_write_stdin', { terminalId: 'term_8d31b' }, '正在读取终端输出'],
    ['terminal_write_stdin', { action: 'close', terminalId: 'term_8d31b' }, '正在关闭终端'],
    ['file_read', { path: '/tmp/report.txt' }, '正在读取 report.txt'],
    [
      'file_write',
      { mode: 'rewrite', sourcePath: 'C:\\docs\\plan.txt', content: 'private body' },
      '正在编辑 plan.txt'
    ],
    ['web_search', { query: 'Electron IPC' }, '正在搜索 Electron IPC'],
    ['web_fetch', { url: 'https://example.com/' }, '正在抓取 https://example.com/'],
    ['browser_open', { url: 'https://example.com/' }, '正在打开 https://example.com/'],
    [
      'terminal_run',
      { command: 'ncurator-word inspect 方案.docx' },
      '正在执行 ncurator-word inspect 方案.docx'
    ],
    ['load_toolset', { toolsetNames: ['browser'] }, '正在加载 内置浏览器'],
    ['load_skill', { skillNames: ['demo'] }, '正在加载 demo'],
    ['update_plan', {}, '正在更新任务计划']
  ] as const)(
    'retains the %s title until the next visible event (row %$)',
    (toolName, input, text) => {
      const groups = reduceAssistantProcessGroups([], {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: 'group',
        itemId: 'item',
        createdAt: 1,
        display: { kind: 'tool', toolName, input }
      })
      const [entry] = buildAssistantTimeline({ groups, messageId: 'msg', thoughts: [] })
      if (entry.kind !== 'activity' || entry.rows[0].kind !== 'tool') throw Error('expected tool')
      const item = entry.rows[0].item
      for (const status of ['running', 'completed', 'failed', 'partial_failed'] as const) {
        item.status = status
        expect(activityHeader(entry, undefined, [], true)).toMatchObject({
          text,
          animate: true,
          shimmer: true
        })
        expect(activityHeader(entry, undefined, [], false)).toMatchObject({
          animate: false,
          shimmer: false
        })
      }
    }
  )

  it('counts only distinct successfully processed files, even after a failed edit', () => {
    let groups: Parameters<typeof buildAssistantTimeline>[0]['groups'] = []
    for (const [i, path] of ['a.txt', 'a.txt', 'b.txt', 'c.txt'].entries()) {
      const ids = { runId: 'r', groupId: 'g' + i, itemId: 'c' + i }
      groups = reduceAssistantProcessGroups(groups, {
        ...ids,
        type: 'assistant_process_item_started',
        createdAt: i + 1,
        display: { kind: 'tool', toolName: i === 3 ? 'file_edit' : 'file_read', input: { path } }
      })
      groups = reduceAssistantProcessGroups(
        groups,
        i < 2
          ? { ...ids, type: 'assistant_process_item_completed', completedAt: 10 + i }
          : { ...ids, type: 'assistant_process_item_failed', error: 'missing', failedAt: 10 + i }
      )
    }
    const summarize = (start: number) => {
      const [entry] = buildAssistantTimeline({
        groups: groups.slice(start),
        messageId: 'm',
        thoughts: []
      })
      if (entry.kind !== 'activity') throw Error('expected activity')
      return activityHeader(entry, undefined, [], false).text
    }
    expect(summarize(0)).toBe('已读取 1 个文件')
    expect(summarize(2)).toBe('已尝试处理文件')
  })

  it('shows the latest tool icon while the group is live and the group icon once finished', () => {
    let groups: Parameters<typeof buildAssistantTimeline>[0]['groups'] = []
    let offset = 0
    const started = (toolName: string, input: object, group: string) =>
      (groups = reduceAssistantProcessGroups(groups, {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: group,
        itemId: group + ':' + offset++,
        createdAt: offset,
        display: { kind: 'tool', toolName, input }
      }))
    const headerOf = (active: boolean, group: string) => {
      const [entry] = buildAssistantTimeline({
        groups: groups.filter((item) => item.id === group),
        messageId: 'msg',
        thoughts: []
      })
      if (entry.kind !== 'activity') throw Error('expected activity')
      return activityHeader(entry, undefined, [], active)
    }

    for (const [index, [toolName, input]] of (
      [
        ['file_read', { path: 'a.txt' }],
        ['file_edit', { path: 'a.txt' }]
      ] as const
    ).entries()) {
      started(toolName, input, 'file')
      expect(headerOf(true, 'file')).toMatchObject({ animate: true, shimmer: true })
      expect(headerOf(true, 'file').glyph).toBe(['file', 'pen'][index])
    }
    expect(headerOf(false, 'file')).toMatchObject({ glyph: 'file', animate: false, shimmer: false })

    for (const [index, [toolName, input]] of (
      [
        ['browser_open', { url: 'https://example.com/' }],
        ['browser_act', { actionId: 'click-1' }],
        ['browser_screenshot', { tabId: 'tab' }]
      ] as const
    ).entries()) {
      started(toolName, input, 'browser')
      expect(headerOf(true, 'browser')).toMatchObject({
        glyph: ['navigate', 'click', 'camera'][index],
        animate: true
      })
      expect(headerOf(true, 'browser').text).toMatch(/^正在/u)
    }
    expect(headerOf(false, 'browser')).toMatchObject({ glyph: 'browser', animate: false })

    started('web_search', { query: 'q' }, 'web')
    expect(headerOf(true, 'web').glyph).toBe('web')
    started('web_fetch', { url: 'https://example.com/' }, 'web')
    expect(headerOf(true, 'web').glyph).toBe('fetch')
    expect(headerOf(false, 'web').glyph).toBe('web')

    started('terminal_run', { command: 'pnpm build' }, 'terminal')
    expect(headerOf(true, 'terminal').glyph).toBe('terminal')
    started('terminal_write_stdin', { terminalId: 'term' }, 'terminal')
    expect(headerOf(true, 'terminal').glyph).toBe('readout')
    expect(headerOf(false, 'terminal').glyph).toBe('terminal')

    for (const name of ['word', 'excel', 'ppt', 'pdf']) {
      started('terminal_run', { command: `ncurator-${name} run script.mjs` }, name)
      expect(headerOf(true, name)).toMatchObject({ glyph: 'terminal', animate: true })
      expect(headerOf(false, name)).toMatchObject({ glyph: 'terminal', animate: false })
    }

    groups = started('file_read', { path: 'a.txt' }, 'review')
    const entry = () => {
      const [found] = buildAssistantTimeline({
        groups: groups.slice(-1),
        messageId: 'msg',
        thoughts: []
      })
      if (found.kind !== 'activity') throw Error('expected activity')
      return found
    }
    const waiting = entry()
    waiting.waitingApproval = true
    expect(activityHeader(waiting, undefined, [], true).glyph).toBe('approval')
    waiting.waitingApproval = false
    expect(activityHeader(waiting, undefined, [], true).glyph).toBe('file')
    const reviewing = entry()
    if (!('item' in reviewing.rows[0])) throw new Error('expected terminal activity')
    reviewing.rows[0].item.terminalReviewState = 'reviewing'
    expect(activityHeader(reviewing, undefined, [], true).glyph).toBe('inspect')
    expect(activityHeader(reviewing, undefined, [], false).glyph).toBe('file')
  })

  it('keeps the same compaction row and updates its status copy', () => {
    const common = { runId: 'r', groupId: 'r:compaction', display: { kind: 'compaction' as const } }
    const groups = reduceAssistantProcessGroups([], {
      ...common,
      type: 'assistant_process_group_started',
      kind: 'compaction',
      createdAt: 1
    })
    expect(groups[0].runningText[0].text).toBe('正在整理上下文')
    const result = reduceAssistantProcessGroups(groups, {
      ...common,
      type: 'assistant_process_group_completed',
      completedAt: 2
    })
    expect(result).toHaveLength(1)
    expect(result[0].id).toBe(groups[0].id)
    expect(result[0].completedText[0].text).toBe('已整理上下文')
    expect(result[0].failedText[0].text).toBe('上下文整理失败')
  })

  it('keeps the newest command through late results and summarizes only issued commands', () => {
    let groups: Parameters<typeof buildAssistantTimeline>[0]['groups'] = []
    for (let i = 0; i < 3; i++) {
      groups = reduceAssistantProcessGroups(groups, {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: 'g' + i,
        itemId: 'c' + i,
        createdAt: i + 1,
        display: {
          kind: 'tool',
          toolName: 'terminal_run',
          input: { command: ['pwd', 'ls', 'pnpm build'][i] }
        }
      })
    }
    const [entry] = buildAssistantTimeline({ groups, messageId: 'msg', thoughts: [] })
    if (entry.kind !== 'activity') throw Error('expected terminal activity')
    const header = (active = false) => activityHeader(entry, undefined, [], active)
    const live = { text: '正在执行 pnpm build', animate: true, shimmer: true }
    expect(header(true)).toMatchObject(live)
    const items = entry.rows.flatMap((row) => (row.kind === 'tool' ? [row.item] : []))
    items[2].status = 'completed'
    expect(header(true)).toMatchObject(live)
    entry.waitingApproval = true
    expect(header()).toMatchObject({ text: '等待你审批', shimmer: false })
    entry.waitingApproval = false
    items[0].terminalReviewState = 'reviewing'
    expect(header(true).text).toBe('正在审核终端命令')
    items[0].terminalReviewState = 'not_executed'
    items[1].status = 'failed'
    expect(header(true)).toMatchObject(live)
    expect(header()).toMatchObject({ text: '已执行 1 条终端命令', animate: false, shimmer: false })
    items[2].status = 'failed'
    expect(header().text).toBe('命令未执行')
    const executed = new Map([
      [
        items[1].id,
        {
          id: 'terminal',
          partnerId: 'partner',
          runId: 'run',
          ownerRunId: 'run',
          kind: 'terminal' as const,
          name: '终端',
          status: 'failed' as const,
          createdAt: 1,
          messages: []
        }
      ]
    ])
    expect(activityHeader(entry, undefined, [], false, executed).text).toBe('已执行 1 条终端命令')
    for (const item of items) item.terminalReviewState = 'not_executed'
    expect(header(true)).toMatchObject({ text: '命令未执行', shimmer: false })
    expect(header().text).toBe('命令未执行')
  })

  it('keeps tied calls in issue order, with one row per action even after late results', () => {
    let groups: Parameters<typeof buildAssistantTimeline>[0]['groups'] = []
    for (const [index, toolName] of [
      'cua_run_code',
      'cua_run_code',
      'read_image',
      'read_image',
      'terminal_run',
      'update_plan',
      'web_search',
      'browser_act',
      'web_search',
      'file_read',
      'file_edit'
    ].entries()) {
      groups = reduceAssistantProcessGroups(groups, {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: 'group-' + index,
        display: { kind: 'tool', toolName, input: {} },
        itemId: 'item-' + index,
        createdAt: 1
      })
    }
    groups = reduceAssistantProcessGroups(groups, {
      type: 'assistant_process_item_completed',
      runId: 'run',
      groupId: 'group-2',
      itemId: 'item-2',
      completedAt: 12
    })
    const timeline = buildAssistantTimeline({ messageId: 'msg', groups, thoughts: [] })
    expect(
      timeline.map(
        (entry) => entry.kind === 'activity' && [entry.category, ...entry.rows.map((r) => r.id)]
      )
    ).toEqual([
      ['computer-use', 'item-0', 'item-1'],
      ['read_image', 'item-2', 'item-3'],
      ['terminal', 'item-4'],
      ['update_plan', 'item-5'],
      ['web', 'item-6'],
      ['browser', 'item-7'],
      ['web', 'item-8'],
      ['text-file', 'item-9', 'item-10']
    ])
  })

  it('keeps dispatch, commands, receipts and real input in chronological groups', () => {
    const groups = reduceAssistantProcessGroups([], {
      type: 'assistant_process_item_started',
      runId: 'run',
      groupId: 'terminal',
      itemId: 'cmd',
      display: { kind: 'tool', toolName: 'terminal_run', input: {} },
      createdAt: 2
    })
    const child = {
      id: 'child',
      childRunId: 'child',
      agentId: 'a',
      toolCallId: 'delegate',
      name: '声音检查',
      task: 'check',
      status: 'completed' as const
    }
    const input = {
      id: 'reply',
      role: 'user' as const,
      partner_id: 'p',
      timestamp: 6,
      content: '继续'
    }
    const timeline = buildAssistantTimeline({
      messageId: 'msg',
      thoughts: [],
      groups: [
        ...groups,
        { ...groups[0], id: 'delegate', createdAt: 1, items: [], subagents: [child] }
      ],
      inserts: [
        {
          ...input,
          id: 'result',
          inputSource: 'subagent',
          inputTaskId: 'child',
          processAnchor: { runId: 'run', at: 3 }
        },
        input,
        { ...input, id: 'stop', inputSource: 'termination', inputTaskId: 'terminal', timestamp: 7 }
      ]
    })
    expect(
      timeline.map((e) => (e.kind === 'activity' ? e.rows.map((r) => r.kind) : e.kind))
    ).toEqual([['child'], ['tool'], ['receipt'], 'input', ['receipt']])
    const dispatch = timeline[0]
    if (dispatch.kind !== 'activity') throw Error('expected dispatch')
    expect(activityHeader(dispatch, undefined, [], false)).toMatchObject({
      glyph: 'people',
      text: '派发了 1 个小伙伴',
      animate: false
    })
    const row = dispatch.rows[0]
    if (row.kind !== 'child') throw Error('expected helper')
    row.child.status = 'running'
    expect(activityHeader(dispatch, undefined, [], false).animate).toBe(true)
  })
})

describe('isAssistantRunAlive', () => {
  it('is alive while the run is still producing', () => {
    expect(isAssistantRunAlive({ status: 'running' })).toBe(true)
  })

  it.each([
    ['completed', { status: 'completed' as const }],
    ['finished', { status: 'completed' as const, runFinished: true }],
    ['failed', { status: 'failed' as const, runFinished: true }],
    ['cancelled', { status: 'cancelled' as const, runFinished: true }],
    ['waiting for approval', { status: 'running' as const, waitingApproval: true }],
    ['waiting for answer', { status: 'running' as const, waitingInteraction: true }]
  ])('stops when %s', (_label, input) => {
    expect(isAssistantRunAlive(input)).toBe(false)
  })
})

describe('resolveAssistantLiveTailOwner', () => {
  const base = {
    runAlive: true,
    hasFinalAnswer: false,
    hasStreamingThought: false
  }

  it('stops everything once the run is no longer alive', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        runAlive: false,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('none')
  })

  it('puts the dot on the final answer first', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        hasFinalAnswer: true,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('answer')
  })

  it('puts the dot on the streaming thought, not on the older thought row', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        hasStreamingThought: true,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('thought')
  })

  it('keeps the dot on the last finalized thought while the run waits for the next step', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('thought')
  })

  it('keeps the last icon live between calls and hands off to text or an inserted message', () => {
    const activity = { ...base, lastEntry: { kind: 'activity' as const } }
    expect(resolveAssistantLiveTailOwner({ ...activity, hasStreamingThought: true })).toBe(
      'thought'
    )
    expect(resolveAssistantLiveTailOwner({ ...activity, hasFinalAnswer: true })).toBe('answer')
    expect(resolveAssistantLiveTailOwner({ ...activity, runAlive: false })).toBe('none')
    expect(resolveAssistantLiveTailOwner({ ...activity, lastEntry: { kind: 'input' } })).toBe(
      'placeholder'
    )
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'activity' }
      })
    ).toBe('activity')
  })

  it('leaves self-animated rows alone', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'group', selfAnimated: true }
      })
    ).toBe('none')
  })

  it('falls back to the placeholder dot when nothing can host it', () => {
    expect(resolveAssistantLiveTailOwner(base)).toBe('placeholder')
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'group', selfAnimated: false }
      })
    ).toBe('placeholder')
  })
})

describe('isBrainThinkingOpenInLog', () => {
  it('returns true when thinking_started is open and run is active', () => {
    const records = [{ entry: { kind: 'annotation', eventType: 'thinking_started' } }]
    expect(isBrainThinkingOpenInLog(records, false)).toBe(true)
  })

  it('returns false after thinking_completed', () => {
    const records = [
      { entry: { kind: 'annotation', eventType: 'thinking_started' } },
      { entry: { kind: 'annotation', eventType: 'thinking_completed' } }
    ]
    expect(isBrainThinkingOpenInLog(records, false)).toBe(false)
  })

  it('returns false when runFinished is true even with unclosed thinking_started', () => {
    const records = [{ entry: { kind: 'annotation', eventType: 'thinking_started' } }]
    expect(isBrainThinkingOpenInLog(records, true)).toBe(false)
  })
})

describe('activity grouping after toolset naming', () => {
  it.each(['load_skill', 'load_toolset', 'file_read'])(
    'groups production %s events into Activity',
    (toolName) => {
      const groups = reduceAssistantProcessGroups([], {
        type: 'assistant_process_group_started',
        runId: 'run-activity',
        groupId: 'group-tool',
        kind: 'toolset',
        display: { kind: 'tool', toolName, input: {} },
        createdAt: 1
      })
      expect(groups).toHaveLength(1)
      expect(isAssistantActivityToolGroup(groups[0])).toBe(true)
      expect(isAssistantActivityToolGroup({ ...groups[0], sourceEventType: 'thinking' })).toBe(
        false
      )
    }
  )
})
