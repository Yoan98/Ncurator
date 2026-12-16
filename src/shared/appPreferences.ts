import { PRODUCT_NAME_EN, PRODUCT_NAME_ZH } from './constants'

export type AppDistribution = 'domestic' | 'international'
export type ServiceRoute = AppDistribution
export type AppLocale = 'zh-CN' | 'en'
export type AppLanguage = 'system' | AppLocale
/** Three-state appearance: the OS preference is only honoured by `system`. */
export type AppTheme = 'system' | 'light' | 'dark'
/** Appearance actually painted; `system` is resolved before it reaches the UI. */
export type AppResolvedTheme = 'light' | 'dark'

export interface AppRuntimeSnapshot {
  distribution: AppDistribution
  locale: AppLocale
  serviceRoute: ServiceRoute
  /** Resolved appearance. Main resolves the OS preference so the first frame is never wrong. */
  theme: AppResolvedTheme
  accountWebOrigin?: string
}

export const isServiceRoute = (value: string | undefined | null): value is ServiceRoute =>
  value === 'domestic' || value === 'international'
export const isAppLanguage = (value: string | undefined | null): value is AppLanguage =>
  value === 'system' || value === 'zh-CN' || value === 'en'
export const isAppTheme = (value: string | undefined | null): value is AppTheme =>
  value === 'system' || value === 'light' || value === 'dark'
export const resolveDistribution = (value?: string | null): AppDistribution => {
  if (!isServiceRoute(value)) throw new Error('Invalid application distribution')
  return value
}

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

export const OFFICIAL_ORIGINS: Record<ServiceRoute, string> = {
  domestic: 'https://www.guanzhangai.cn',
  international: 'https://www.ncurator.com'
}
export const OFFICIAL_API_ORIGINS: Record<ServiceRoute, string> = {
  domestic: 'https://api.guanzhangai.cn',
  international: OFFICIAL_ORIGINS.international
}
export const DOWNLOAD_ORIGINS: Record<AppDistribution, string> = {
  domestic: 'https://download.guanzhangai.cn',
  international: 'https://download.ncurator.com'
}
export const productName = (locale: AppLocale): string =>
  locale === 'zh-CN' ? PRODUCT_NAME_ZH : PRODUCT_NAME_EN
export const desktopAppName = (locale: AppLocale, development: boolean): string => {
  const name = productName(locale)
  if (!development) return name
  return locale === 'zh-CN' ? `${name}（开发版）` : `${name} (Development)`
}
export const officialUrl = (route: ServiceRoute, pathname: string): string =>
  `${OFFICIAL_ORIGINS[route]}${pathname}`
export const officialApiUrl = (route: ServiceRoute, pathname: string): string =>
  `${OFFICIAL_API_ORIGINS[route]}${pathname}`
export const manualUrl = (runtime: AppRuntimeSnapshot, anchor = ''): string =>
  officialUrl(runtime.distribution, `/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/manual${anchor}`)
export const manualCatalogUrl = (runtime: Pick<AppRuntimeSnapshot, 'distribution' | 'locale'>): string =>
  officialUrl(runtime.distribution, `/manual/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/index.md`)
export const contactUrl = (runtime: AppRuntimeSnapshot): string =>
  officialUrl(runtime.distribution, `/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/contact`)
export const downloadPageUrl = (runtime: AppRuntimeSnapshot): string =>
  officialUrl(runtime.distribution, `/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}`)
export const routeForOfficialUrl = (value: string): ServiceRoute | null => {
  try {
    const origin = new URL(value).origin
    if (origin === OFFICIAL_ORIGINS.domestic || origin === OFFICIAL_API_ORIGINS.domestic) return 'domestic'
    if (origin === OFFICIAL_ORIGINS.international) return 'international'
  } catch {
    /* Invalid external addresses are never official endpoints. */
  }
  return null
}
