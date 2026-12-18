import type { StartupProgress, StartupStage } from '../../../shared/types'
import { en, zh } from '../i18n/resources'

const stages: StartupStage[] = ['database', 'settings', 'services', 'workbench']
const element = (name: string): HTMLElement => document.getElementById('boot-' + name)!
let labels = navigator.language.startsWith('zh') ? zh.startup : en.startup
let state: 'loading' | 'failed' | 'ready' = 'loading'
let wait: 'slow' | 'timeout' | undefined
let slowTimer: number
let timeoutTimer: number
let unsubscribe: (() => void) | undefined

function stopWaiting(): void {
  clearTimeout(slowTimer)
  clearTimeout(timeoutTimer)
  unsubscribe?.()
  unsubscribe = undefined
}

function showActions(hint: string, restart: boolean): void {
  element('hint').textContent = hint
  element('hint').hidden = false
  element('actions').hidden = false
  element('log-label').textContent = labels.openLog
  element('restart').textContent = labels.restart
  element('restart').hidden = !restart
}

function showStage(stage: StartupStage): void {
  const current = stages.indexOf(stage) + 1
  element('step').textContent = labels[stage]
  element('count').textContent = current + ' / ' + stages.length
  element('track').setAttribute('aria-valuenow', String(current))
  element('progress').style.width = (current / stages.length) * 100 + '%'
  if (wait) showActions(labels[wait], wait === 'timeout')
}

function update(progress: StartupProgress): void {
  if (state !== 'loading') return
  labels = progress.locale === 'zh-CN' ? zh.startup : en.startup
  document.documentElement.dataset.theme = progress.theme
  showStage(progress.stage)
}

export function startBootSplash(): void {
  document.documentElement.dataset.ncBoot = 'loading'
  showStage('database')
  element('log').onclick = async () => {
    const opened = await window.api.startupAction('log').catch(() => false)
    element('log-error').textContent = labels.logError
    element('log-error').hidden = opened === true
  }
  element('restart').onclick = () => void window.api.startupAction('restart')
  const delayed = (action: 'slow' | 'timeout'): void => {
    wait = action
    showActions(labels[action], action === 'timeout')
    void window.api.startupAction(action)
  }
  slowTimer = window.setTimeout(() => delayed('slow'), 10_000)
  timeoutTimer = window.setTimeout(() => delayed('timeout'), 30_000)
  unsubscribe = window.api.onStartupProgress(update)
}

export function failBootSplash(reason: string, error?: Error): void {
  if (state !== 'loading') return
  state = 'failed'
  document.documentElement.dataset.ncBoot = 'failed'
  stopWaiting()
  document.getElementById('nc-boot-splash')!.classList.add('nc-boot-failed')
  element('loading').hidden = true
  element('failure').hidden = false
  element('error').textContent = labels.failed
  element('cause').textContent = reason || labels.launchError
  showActions(labels.help, true)
  if (error && window.api) {
    const message =
      error.message && error.message !== reason ? reason + ' · ' + error.message : reason
    void window.api
      .startupAction('failed', message)
      .then((detail) => {
        if (typeof detail === 'string' && detail) element('cause').textContent = detail
      })
      .catch(() => undefined)
  }
}

export function dismissBootSplash(): void {
  if (state !== 'loading') return
  state = 'ready'
  stopWaiting()
  void window.api.startupAction('ready')
  document.getElementById('root')!.inert = false
  document.documentElement.dataset.ncBoot = 'done'
  const splash = document.getElementById('nc-boot-splash')!
  splash.classList.add('nc-boot-leaving')
  window.setTimeout(() => splash.remove(), 220)
}
