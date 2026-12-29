import { GLOBAL_PRODUCT_NAME, DOMESTIC_PRODUCT_NAME } from './constants'

export type AppDistribution = 'domestic' | 'international'
export type AppLocale = 'zh-CN' | 'en'
export type AppLanguage = 'system' | AppLocale
/** Three-state appearance: the OS preference is only honoured by `system`. */
export type AppTheme = 'system' | 'light' | 'dark'
/** Appearance actually painted; `system` is resolved before it reaches the UI. */
export type AppResolvedTheme = 'light' | 'dark'

export interface AppRuntimeSnapshot {
  distribution: AppDistribution
  locale: AppLocale
  /** Resolved appearance. Main resolves the OS preference so the first frame is never wrong. */
  theme: AppResolvedTheme
  accountWebOrigin?: string
}

const isAppDistribution = (value: string | undefined | null): value is AppDistribution =>
  value === 'domestic' || value === 'international'
export const isAppLanguage = (value: string | undefined | null): value is AppLanguage =>
  value === 'system' || value === 'zh-CN' || value === 'en'
export const isAppTheme = (value: string | undefined | null): value is AppTheme =>
  value === 'system' || value === 'light' || value === 'dark'
export const resolveDistribution = (value?: string | null): AppDistribution => {
  if (!isAppDistribution(value)) throw new Error('Invalid application distribution')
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

export const OFFICIAL_ORIGINS: Record<AppDistribution, string> = {
  domestic: 'https://cubebun.com',
  international: 'https://global.cubebun.com'
}
export const OFFICIAL_API_ORIGINS: Record<AppDistribution, string> = {
  domestic: 'https://api.cubebun.com',
  international: OFFICIAL_ORIGINS.international
}
export const productName = (distribution: AppDistribution): string =>
  distribution === 'domestic' ? DOMESTIC_PRODUCT_NAME : GLOBAL_PRODUCT_NAME
export const desktopAppName = ({ distribution, locale }: AppRuntimeSnapshot, development: boolean): string => {
  const name = productName(distribution)
  if (!development) return name
  return locale === 'zh-CN' ? `${name}（开发版）` : `${name} (Development)`
}
export const officialUrl = (route: AppDistribution, pathname: string): string =>
  `${OFFICIAL_ORIGINS[route]}${pathname}`
export const officialApiUrl = (route: AppDistribution, pathname: string): string =>
  `${OFFICIAL_API_ORIGINS[route]}${pathname}`
export const manualUrl = (runtime: AppRuntimeSnapshot, anchor = ''): string =>
  officialUrl(runtime.distribution, `/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/manual${anchor}`)
export const manualCatalogUrl = (runtime: Pick<AppRuntimeSnapshot, 'distribution' | 'locale'>): string =>
  officialUrl(runtime.distribution, `/manual/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/index.md`)
export const contactUrl = (runtime: AppRuntimeSnapshot): string =>
  officialUrl(runtime.distribution, `/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}/contact`)
export const downloadPageUrl = (runtime: AppRuntimeSnapshot): string =>
  officialUrl(runtime.distribution, `/${runtime.locale === 'zh-CN' ? 'zh' : 'en'}`)
export const routeForOfficialUrl = (value: string): AppDistribution | null => {
  try {
    const origin = new URL(value).origin
    if (origin === OFFICIAL_ORIGINS.domestic || origin === OFFICIAL_API_ORIGINS.domestic) return 'domestic'
    if (origin === OFFICIAL_ORIGINS.international) return 'international'
  } catch {
    /* Invalid external addresses are never official endpoints. */
  }
  return null
}
