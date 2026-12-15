import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  resolveAppLocale,
  resolveDistribution,
  manualUrl,
  manualCatalogUrl,
  downloadPageUrl
} from '../../../../src/shared/appPreferences'
import { readAppDistribution } from '../../../../src/main/services/app/AppRuntime'
import { SqliteCore } from '../../../../src/main/services/storage/sqlite/SqliteCore'
import { AppSettingsStore } from '../../../../src/main/services/storage/domains/AppSettingsStore'

const directories: string[] = []
const cores: SqliteCore[] = []
afterEach(async () => {
  for (const core of cores.splice(0)) core.close()
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  )
})
const temporary = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-preferences-'))
  directories.push(directory)
  return directory
}

describe('application language and service preferences', () => {
  it('matches preferred display languages, independently of regions and service routes', () => {
    expect(resolveAppLocale('system', ['ja-JP', 'en-US', 'zh-CN'])).toBe('en')
    expect(resolveAppLocale('system', ['zh-Hans-FI', 'en-US'])).toBe('zh-CN')
    expect(resolveAppLocale('system', ['fr-FR'])).toBe('en')
    expect(resolveAppLocale('en', ['zh-CN'])).toBe('en')
    expect(() => resolveDistribution(undefined)).toThrow()
    expect(() => resolveDistribution('invalid')).toThrow()
  })

  it('rejects missing or invalid installed markers instead of selecting another system', async () => {
    const directory = await temporary()
    expect(() => readAppDistribution(directory)).toThrow()
    await fs.writeFile(
      path.join(directory, 'app-distribution.json'),
      JSON.stringify({ distribution: 'international' })
    )
    expect(readAppDistribution(directory)).toBe('international')
    await fs.writeFile(path.join(directory, 'app-distribution.json'), '{bad')
    expect(() => readAppDistribution(directory)).toThrow()
  })

  it('ignores an old routing preference and merges independent settings', async () => {
    const directory = await temporary()
    const sqlite = new SqliteCore(path.join(directory, 'app.sqlite'))
    cores.push(sqlite)
    sqlite.initialize()
    sqlite
      .prepare("UPDATE app_settings SET service_route = 'domestic' WHERE id = 'singleton'")
      .run()
    const international = new AppSettingsStore(sqlite, 'international')
    expect(await international.get()).toMatchObject({
      language: 'system',
      serviceRoute: 'international'
    })
    await Promise.all([
      international.save({ language: 'en' }),
      international.save({ systemNotificationsEnabled: false })
    ])
    expect(await international.get()).toMatchObject({
      language: 'en',
      systemNotificationsEnabled: false,
      serviceRoute: 'international'
    })
    const domestic = new AppSettingsStore(sqlite, 'domestic')
    expect((await domestic.get()).serviceRoute).toBe('domestic')
    await domestic.save({ serviceRoute: 'domestic' })
    expect((await international.get()).serviceRoute).toBe('international')
  })

  it('persists independent display, Office navigation and image preferences across reopening the database', async () => {
    const directory = await temporary(),
      file = path.join(directory, 'office.sqlite')
    const first = new SqliteCore(file)
    first.initialize()
    const store = new AppSettingsStore(first, 'domestic')
    expect((await store.get()).openOfficeDiffInWps).toBe(false)
    expect((await store.get()).imageGenerationEnabled).toBe(false)
    expect((await store.get()).keepScreenOnDuringTasks).toBe(false)
    expect((await store.get()).allowAiComputerUse).toBe(false)
    await store.save({ allowAiComputerUse: true })
    await store.save({ keepScreenOnDuringTasks: true })
    await store.save({ imageGenerationEnabled: true })
    await store.save({ openOfficeDiffInWps: true })
    await store.save({ systemNotificationsEnabled: false })
    first.close()
    const second = new SqliteCore(file)
    cores.push(second)
    second.initialize()
    expect(await new AppSettingsStore(second, 'domestic').get()).toMatchObject({
      keepScreenOnDuringTasks: true,
      allowAiComputerUse: true,
      imageGenerationEnabled: true,
      openOfficeDiffInWps: true,
      systemNotificationsEnabled: false
    })
  })

  it('separates help routing from distribution-specific download entrypoints', () => {
    const runtime = {
      distribution: 'international',
      locale: 'en',
      serviceRoute: 'domestic'
    } as const
    expect(manualUrl(runtime)).toBe('https://www.ncurator.com/en/manual')
    expect(manualCatalogUrl(runtime)).toBe('https://www.ncurator.com/manual/en/index.md')
    expect(manualCatalogUrl({ distribution: 'domestic', locale: 'zh-CN' })).toBe(
      'https://www.guanzhangai.cn/manual/zh/index.md'
    )
    expect(downloadPageUrl(runtime)).toBe('https://www.ncurator.com/en')
  })
})
