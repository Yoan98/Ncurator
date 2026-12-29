import { PRODUCT_NAME } from './constants'

export type AppLocale = 'zh-CN' | 'en'
export type AppLanguage = 'system' | AppLocale
/** Three-state appearance: the OS preference is only honoured by `system`. */
export type AppTheme = 'system' | 'light' | 'dark'
/** Appearance actually painted; `system` is resolved before it reaches the UI. */
export type AppResolvedTheme = 'light' | 'dark'

export interface AppRuntimeSnapshot {
  locale: AppLocale
  /** Resolved appearance. Main resolves the OS preference so the first frame is never wrong. */
  theme: AppResolvedTheme
  accountWebOrigin?: string
}

export const isAppLanguage = (value: string | undefined | null): value is AppLanguage =>
  value === 'system' || value === 'zh-CN' || value === 'en'
export const isAppTheme = (value: string | undefined | null): value is AppTheme =>
  value === 'system' || value === 'light' || value === 'dark'
/** `followsDark` is Main's read of the OS preference (Electron `nativeTheme.shouldUseDarkColors`). */
export const resolveAppTheme = (preference: AppTheme, followsDark: boolean): AppResolvedTheme => {
  if (preference === 'dark') return 'dark'
  if (preference === 'light') return 'light'
  return followsDark ? 'dark' : 'light'
}

export const resolveAppLocale = (
  preference: AppLanguage,
  systemLanguages: readonly string[]
): AppLocale => {
  if (preference !== 'system') return preference
  for (const language of systemLanguages) {
    if (/^zh(?:[-_]|$)/iu.test(language)) return 'zh-CN'
    if (/^en(?:[-_]|$)/iu.test(language)) return 'en'
  }
  return 'en'
}

export const OFFICIAL_ORIGIN = 'https://cubebun.com'
export const OFFICIAL_API_ORIGIN = 'https://api.cubebun.com'
export const productName = () => PRODUCT_NAME
export const desktopAppName = ({ locale }: AppRuntimeSnapshot, development: boolean): string => {
  const name = PRODUCT_NAME
  if (!development) return name
  return locale === 'zh-CN' ? `${name}（开发版）` : `${name} (Development)`
}
export const officialUrl = (pathname: string): string =>
  `${OFFICIAL_ORIGIN}${pathname}`
export const officialApiUrl = (pathname: string): string =>
  `${OFFICIAL_API_ORIGIN}${pathname}`
export const manualUrl = (runtime: AppRuntimeSnapshot, anchor = ''): string =>
  officialUrl(`/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/manual${anchor}`)
export const manualCatalogUrl = (runtime: Pick<AppRuntimeSnapshot, 'locale'>): string =>
  officialUrl(`/manual/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/index.md`)
export const contactUrl = (runtime: AppRuntimeSnapshot): string =>
  officialUrl(`/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/contact`)
export const downloadPageUrl = (runtime: AppRuntimeSnapshot): string =>
  officialUrl(`/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}`)
export function isOfficialUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return !url.username && !url.password && (url.origin === OFFICIAL_ORIGIN || url.origin === OFFICIAL_API_ORIGIN)
  } catch {
    return false
  }
}
