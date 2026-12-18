import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppStartupLog } from '../../../src/main/services/logging/AppStartupLog'
import {
  APP_ERROR_LOG_MAX_BYTES,
  AppErrorLogService
} from '../../../src/main/services/logging/AppErrorLogService'

describe('AppErrorLogService', () => {
  let tempDir = ''

  afterEach(async () => {
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('keeps the newest complete startup records and tolerates a blocked log directory', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-startup-log-'))
    const log = new AppStartupLog(tempDir, '1.2.3')
    const file = path.join(tempDir, 'logs', 'startup.log')
    expect(await fs.readFile(file, 'utf8')).toContain('start version=1.2.3')
    await fs.appendFile(file, 'old record\n'.repeat(30000))
    log.write('shutdown complete')
    const content = await fs.readFile(file, 'utf8')
    expect(content.length).toBeLessThanOrEqual(128 * 1024)
    expect(content.startsWith('old record\n')).toBe(true)
    expect(content).toContain('shutdown complete')
    expect(() => new AppStartupLog(file, '1.2.3')).not.toThrow()
  })

  it('records the failing stage and error code without paths, credentials, or extra lines', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-startup-log-'))
    const log = new AppStartupLog(tempDir, '1.0')
    const error = Object.assign(
      new Error('open C:\\Users\\Person Name\\secret.db token=abc123\nnext line'),
      { code: 'SQLITE_CANTOPEN' }
    )
    expect(log.failure('database', error)).toContain('SQLITE_CANTOPEN')
    log.failure('services', new Error('Bearer some-key https://example.com/login'))
    const content = await fs.readFile(log.filePath, 'utf8')
    expect(content).toContain('stage=database SQLITE_CANTOPEN')
    expect(content).toContain('stage=services')
    expect(content).not.toMatch(/Person|abc123|next line|some-key|example.com/)
  })

  it('redacts sensitive values and keeps only recent log content when oversized', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-error-log-'))
    const service = new AppErrorLogService({
      userDataPath: tempDir,
      appVersion: '0.1.58',
      platform: 'win32',
      arch: 'x64'
    })
    const error = new Error(
      'embedding failed at C:\\Users\\Jane\\Documents\\secret.pdf API_KEY=super-secret'
    )
    error.stack = 'Error: C:\\Users\\Jane\\Documents\\secret.pdf'
    service.write({
      module: 'workspace-index',
      error,
      context: { file: 'team/brief.pdf' }
    })

    const firstContent = await fs.readFile(service.getFilePath(), 'utf8')
    expect(firstContent).toContain('module=workspace-index')
    expect(firstContent).toContain('file=team/brief.pdf')
    expect(firstContent).toContain('<redacted>')
    expect(firstContent).toContain('<path>')
    expect(firstContent).not.toContain('super-secret')
    expect(firstContent).not.toContain('Jane')

    for (let index = 0; index < 300; index += 1) {
      service.write({ module: 'workspace-index', error: `failure-${index}-${'x'.repeat(8_000)}` })
    }

    const stats = await fs.stat(service.getFilePath())
    const content = await fs.readFile(service.getFilePath(), 'utf8')
    expect(stats.size).toBeLessThanOrEqual(APP_ERROR_LOG_MAX_BYTES)
    expect(content).toContain('previous log content truncated')
  })
})
