import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  readDesktopServiceEnvironment,
  type DesktopServiceEnvironment
} from './ServiceEnvironment'
import {
  officialApiUrl,
  officialUrl,
  resolveAppLocale,
  resolveAppTheme,
  type AppLanguage,
  type AppResolvedTheme,
  type AppRuntimeSnapshot,
  type AppTheme
} from '../../../shared/appPreferences'

const packaged = Boolean(process.versions.electron && !process.defaultApp)
const packagedKey = packaged
  ? (JSON.parse(readFileSync(path.join(process.resourcesPath, 'app-service.json'), 'utf8')) as { appKey: string }).appKey
  : undefined
export const getOfficialAppKey = (): string => {
  const key = packaged ? packagedKey : (sourceService ?? readDesktopServiceEnvironment()).appKey
  if (typeof key !== 'string' || key.length < 16 || /\s/.test(key))
    throw new Error('Missing official application key')
  return key
}
let sourceService: DesktopServiceEnvironment | undefined

export function configureServiceEnvironment(
  root = process.cwd(),
  inherited: NodeJS.ProcessEnv = process.env
) {
  if (packaged) return
  sourceService = readDesktopServiceEnvironment(root, inherited)
}

export const usesLocalService = () => sourceService?.environment === 'local'
export const serviceApiUrl = (pathname: string) =>
  sourceService ? sourceService.api + pathname : officialApiUrl(pathname)
export const serviceWebUrl = (pathname: string) =>
  sourceService ? sourceService.web + pathname : officialUrl(pathname)

export function isServiceApiUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return !url.username && !url.password && url.origin === serviceApiUrl('')
  } catch {
    return false
  }
}

let runtime: AppRuntimeSnapshot = {
  locale: 'zh-CN',
  theme: 'light'
}
export const getAppRuntime = (): Readonly<AppRuntimeSnapshot> => runtime
/** `followsDark` is Main's read of the OS preference; callers pass it so `system` resolves here. */
export const initializeAppRuntime = (
  systemLanguages: readonly string[],
  settings?: { language: AppLanguage; theme?: AppTheme },
  followsDark = false
): void => {
  runtime = {
    locale: resolveAppLocale(settings?.language || 'system', systemLanguages),
    theme: resolveAppTheme(settings?.theme ?? 'system', followsDark),
    ...(sourceService && { accountWebOrigin: sourceService.web })
  }
}

export const setAppRuntimeTheme = (theme: AppResolvedTheme): void => {
  runtime = { ...runtime, theme }
}
