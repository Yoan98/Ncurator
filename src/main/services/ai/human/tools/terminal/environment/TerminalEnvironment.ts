import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import type { AiRuntimePlatform } from '../../../../types'

export type TerminalEnvironmentInput = {
  platform: AiRuntimePlatform
  tty?: boolean
  managerEnvironment?: Record<string, string>
  sessionEnvironment?: Record<string, string>
}

// Only a launcher for the current session may supply an engine endpoint.
const privateRuntimeKey =
  /^(?:ELECTRON_RUN_AS_NODE|AI_LIVE_(?:API_KEY|KEY_.+)|NCURATOR_(?:NODE|FFMPEG|FFPROBE|(?:BROWSER|DRAWING|VIDEO|WORD|EXCEL|PPT|PDF)_(?:CLI|REQUEST|TEMP)))$/i

const inheritedEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && !privateRuntimeKey.test(entry[0])
    )
  )

let loginPath: Promise<string> | undefined

// Finder launches may lack the user's development tools. Import PATH alone, never shell output
// or the rest of the login environment. Keep the PTY itself free of startup scripts.
export const terminalSearchPath = (): Promise<string> => {
  const fallback = process.env.PATH || ''
  if (process.platform !== 'darwin') return Promise.resolve(fallback)
  loginPath ??= new Promise<string>((resolve) => {
    const shell = os.userInfo().shell || '/bin/zsh'
    const child = execFile(
      shell,
      ['-ilc', 'printf "\\0%s\\0" "$PATH"'],
      {
        cwd: os.homedir(),
        env: inheritedEnvironment(),
        timeout: 3000,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024
      },
      (error, stdout) => {
        const value = error ? '' : stdout.split('\0').at(-2)
        const paths = [value, fallback].flatMap((item) => item?.split(path.delimiter) || [])
        resolve(
          [...new Set(paths.filter((dir) => path.isAbsolute(dir)))].join(path.delimiter) || fallback
        )
      }
    )
    child.stdin?.end()
  }).catch(() => fallback)
  return loginPath
}

// AI 终端必须能自己退出：关闭分页器、编辑器与 Git 凭据提示，避免常见交互把命令挂住。
// 放在继承环境之后，避免宿主进程里的 PAGER 等反过来影响 AI 终端；显式 manager / session
// 覆盖仍然优先，保留调试和特殊场景的逃生口。
const NON_INTERACTIVE_ENVIRONMENT = {
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  GH_PAGER: 'cat',
  MANPAGER: 'cat',
  SYSTEMD_PAGER: 'cat',
  BAT_PAGER: 'cat',
  LESS: 'FRX',
  GIT_EDITOR: ':',
  GIT_SEQUENCE_EDITOR: ':',
  GIT_MERGE_AUTOEDIT: 'no',
  GIT_TERMINAL_PROMPT: '0',
  CI: '1',
  npm_config_yes: 'true',
  HOMEBREW_NO_AUTO_UPDATE: '1',
  PYTHONUNBUFFERED: '1'
} as const

export const buildTerminalEnvironment = (
  input: TerminalEnvironmentInput
): Record<string, string> => {
  // Normalize PATH before merging. On Windows an explicit Path must override an inherited PATH.
  const environmentLayer = (layer?: Record<string, string>) => {
    if (input.platform !== 'windows' || !layer) return layer
    return Object.fromEntries(
      Object.entries(layer).map(([key, value]) => [
        key.toUpperCase() === 'PATH' ? 'PATH' : key,
        value
      ])
    )
  }
  const environment: Record<string, string> = {
    ...environmentLayer(inheritedEnvironment()),
    ...(input.tty ? {} : NON_INTERACTIVE_ENVIRONMENT),
    ...environmentLayer(input.managerEnvironment),
    ...environmentLayer(input.sessionEnvironment),
    TERM: 'xterm-256color'
  }

  if (input.platform === 'macos') {
    return {
      ...environment,
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      LC_CTYPE: 'en_US.UTF-8',
      ...(input.tty ? {} : { PS1: '', PROMPT: '', RPROMPT: '' })
    }
  }

  return {
    ...environment,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1'
  }
}
