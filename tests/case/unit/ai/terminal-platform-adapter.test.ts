import { describe, expect, it, vi } from 'vitest'
import { buildTerminalEnvironment } from '../../../../src/main/services/ai/human/tools/terminal/environment/TerminalEnvironment'
import { getTerminalPlatformAdapter } from '../../../../src/main/services/ai/human/tools/terminal/platform'
import { TerminalProtocol } from '../../../../src/main/services/ai/human/tools/terminal/protocol/TerminalProtocol'

describe('terminal platform adapters', () => {
  it('does not leak an outer media runtime to ordinary programs', () => {
    try {
      vi.stubEnv('NCURATOR_DRAWING_REQUEST', 'outer')
      vi.stubEnv('NCURATOR_VIDEO_REQUEST', 'outer')
      vi.stubEnv('NCURATOR_NODE', 'outer')
      vi.stubEnv('NCURATOR_FFMPEG', 'outer')
      for (const platform of ['macos', 'windows'] as const) {
        const env = buildTerminalEnvironment({ platform })
        expect(env.NCURATOR_DRAWING_REQUEST).toBeUndefined()
        expect(env.NCURATOR_VIDEO_REQUEST).toBeUndefined()
        expect(env.NCURATOR_NODE).toBeUndefined()
        expect(env.NCURATOR_FFMPEG).toBeUndefined()
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('respects case-insensitive Windows Path overrides at each layer', () => {
    const env = buildTerminalEnvironment({
      platform: 'windows',
      managerEnvironment: { PATH: 'managed' },
      sessionEnvironment: { Path: 'session' }
    })
    expect(env.PATH).toBe('session')
    expect(env.Path).toBeUndefined()
  })

  it('enforces deterministic macOS UTF-8 after runtime overrides', () => {
    const environment = buildTerminalEnvironment({
      platform: 'macos',
      managerEnvironment: { LANG: 'C.UTF-8', LC_ALL: 'C' },
      sessionEnvironment: { LC_CTYPE: 'C', PATH: '/custom/bin' }
    })

    expect(environment).toMatchObject({
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      LC_CTYPE: 'en_US.UTF-8',
      PATH: '/custom/bin',
      TERM: 'xterm-256color'
    })
  })

  it('enforces Windows UTF-8 runtime variables after overrides', () => {
    const environment = buildTerminalEnvironment({
      platform: 'windows',
      sessionEnvironment: { PYTHONIOENCODING: 'cp1252', PYTHONUTF8: '0' }
    })

    expect(environment.PYTHONIOENCODING).toBe('utf-8')
    expect(environment.PYTHONUTF8).toBe('1')
  })

  it('enforces non-interactive defaults unless a session override is explicit', () => {
    const environment = buildTerminalEnvironment({
      platform: 'macos',
      sessionEnvironment: { PAGER: 'less' }
    })

    expect(environment).toMatchObject({
      GIT_PAGER: 'cat',
      GH_PAGER: 'cat',
      LESS: 'FRX',
      GIT_EDITOR: ':',
      GIT_SEQUENCE_EDITOR: ':',
      GIT_TERMINAL_PROMPT: '0',
      CI: '1',
      npm_config_yes: 'true',
      PYTHONUNBUFFERED: '1',
      PAGER: 'less'
    })
  })

  it('keeps protocol literals encoded in shell input and initializes Windows UTF-8', () => {
    const protocol = new TerminalProtocol('sessiontoken')
    const macBootstrap = getTerminalPlatformAdapter('macos').buildBootstrapCommand(protocol)
    const windowsBootstrap = getTerminalPlatformAdapter('windows').buildBootstrapCommand(protocol)

    expect(macBootstrap).not.toContain(protocol.readyMarker)
    expect(Buffer.byteLength(macBootstrap, 'utf8')).toBeLessThan(1024)
    expect(windowsBootstrap).not.toContain(protocol.readyMarker)
    expect(Buffer.byteLength(windowsBootstrap, 'utf8')).toBeLessThan(8192)
    expect(windowsBootstrap).toContain('[Console]::InputEncoding')
    expect(windowsBootstrap).toContain('[Console]::OutputEncoding')
    expect(windowsBootstrap).toContain('$OutputEncoding')
    expect(windowsBootstrap).toContain('chcp.com 65001')
    expect(windowsBootstrap).toContain('-LiteralPath')
    expect(windowsBootstrap).toContain('Microsoft.PowerShell.Management\\Set-Location')
  })
})
