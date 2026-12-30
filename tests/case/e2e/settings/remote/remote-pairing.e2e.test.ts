import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import {
  labels,
  menuItem,
  openAccountMenu,
  readDesktopUserNo,
  newTestEmail,
  withAccountFixture
} from '../../../../harness/e2e/account'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { navigateToWorkbench } from '../../../../harness/e2e/workbench'
import { navigateToSettingsSection } from '../../../../harness/e2e/settings'

it('remote-pairing', async () => {
  await withAccountFixture(
    async (setup, service) => {
      await runE2ECase({
        ...setup,
        caseId: 'remote-pairing',
        domain: 'settings',
        suite: 'remote',
        // 源码版和隔离浏览器核对批准、拒绝、单独撤权和关闭。超时及写盘故障另验。
        // 退出后电脑离线，重新登录恢复连接；关闭则撤权。未覆盖在途提交的幂等性。
        requirement: 'SET-REMOTE-001',
        description: '通过隔离网站和实际 WebSocket 验证桌面端只向已确认的浏览器开放远控。',
        fixtures: [],
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const email = newTestEmail('pair')
          const web = await service.browserPage()
          await service.authorize(runtime, web, email)
          const address = new URL('/remote', web.url()).href
          const page = runtime.page
          const settings = async (desktop: Page) => {
            await navigateToSettingsSection(desktop, 'general')
            await desktop.locator('a[href="#/settings/remote"]').click()
          }
          await settings(page)
          const toggle = page.getByRole('switch', { name: '远程控制' })
          await toggle.click()
          await page.getByText('在线', { exact: true }).waitFor({ timeout: 15000 })
          const status = () => page.evaluate(() => window.api.remoteControl({ action: 'status' }))
          const label = (await status()).label
          const request = async (phone: Page) => {
            await phone.setViewportSize({ width: 390, height: 844 })
            await phone.getByText(label, { exact: true }).click()
            await phone.getByText('等待电脑确认…', { exact: true }).waitFor()
            await page
              .getByRole('heading', { name: '允许这台设备连接？' })
              .waitFor({ timeout: 10000 })
            const code = await phone.locator('.gz-pair-code').textContent()
            expect(code).toHaveLength(6)
            expect(await page.locator('.font-mono').filter({ hasText: code! }).count()).toBe(1)
            expect(await phone.getByLabel('发送消息').count()).toBe(0)
            return code!
          }
          // Clone only the authenticated browser state before any remote device exists.
          // Each new context obtains its own device and connection code from the service.
          const login = await web.context().storageState()
          const first = await service.continueInBrowser(web)
          await first.goto(address)
          await request(first)
          await page.getByRole('button', { name: /拒\s*绝/ }).click()
          await first.getByText('电脑已拒绝本次连接，可以重新申请', { exact: true }).waitFor()
          expect((await status()).peers).toHaveLength(0)
          await request(first)
          await page.getByRole('button', { name: '允许这台设备' }).click()
          await first.getByText('还没有伙伴', { exact: true }).waitFor()
          const firstCode = (await status()).peers[0].peer.slice(0, 6)
          await page
            .getByText(firstCode, { exact: true })
            .locator('../..')
            .getByRole('button', { name: '撤销授权' })
            .click()
          await page
            .locator('.ant-popconfirm:visible')
            .getByRole('button', { name: '撤销授权' })
            .click()
          await first.getByText('电脑已撤销授权', { exact: true }).waitFor()
          await request(first)
          await page.getByRole('button', { name: /拒\s*绝/ }).click()
          await first.getByText('电脑已拒绝本次连接，可以重新申请', { exact: true }).waitFor()
          const connect = async () => {
            const context = await first
              .context()
              .browser()!
              .newContext({
                storageState: login,
                ignoreHTTPSErrors: true,
                serviceWorkers: 'block',
                viewport: { width: 390, height: 844 },
                hasTouch: true
              })
            context.setDefaultTimeout(10000)
            const phone = await context.newPage()
            await phone.goto(address)
            const code = await request(phone)
            await page.getByRole('button', { name: '允许这台设备' }).click()
            await phone.getByText('还没有伙伴', { exact: true }).waitFor()
            return { phone, code }
          }
          const a = await connect()
          const b = await connect()
          expect(a.code).not.toBe(b.code)
          await page
            .getByText(a.code, { exact: true })
            .locator('../..')
            .getByRole('button', { name: '撤销授权' })
            .click()
          await page
            .locator('.ant-popconfirm:visible')
            .getByRole('button', { name: '撤销授权' })
            .click()
          await a.phone.bringToFront()
          await expect
            .poll(async () => (await status()).peers.map((item) => item.peer.slice(0, 6)))
            .toEqual([b.code])
          await a.phone.getByText('电脑已撤销授权', { exact: true }).waitFor()
          await request(a.phone)
          await page.getByRole('button', { name: '允许这台设备' }).click()
          await a.phone.getByText('还没有伙伴', { exact: true }).waitFor()
          await page
            .getByText(a.code, { exact: true })
            .locator('../..')
            .getByRole('button', { name: '撤销授权' })
            .click()
          await page
            .locator('.ant-popconfirm:visible')
            .getByRole('button', { name: '撤销授权' })
            .click()
          await a.phone.getByText('电脑已撤销授权', { exact: true }).waitFor()
          await b.phone.bringToFront()
          await b.phone.reload()
          await b.phone.getByText('还没有伙伴', { exact: true }).waitFor()
          expect((await status()).peers.map((item) => item.peer.slice(0, 6))).toEqual([b.code])
          await navigateToWorkbench(page, { waitForSessionListText: false })
          await openAccountMenu(page)
          await menuItem(page, labels.signOut).click()
          await expect.poll(() => readDesktopUserNo(page)).toBeUndefined()
          await b.phone.locator('.gz-status:visible').filter({ hasText: '离线' }).first().waitFor()
          expect(
            await b.phone.getByRole('button', { name: '新建伙伴', exact: true }).last().isEnabled()
          ).toBe(false)
          const again = await service.continueInBrowser(first)
          await service.authorize(runtime, again, email, { signedIn: true })
          await settings(page)
          await page.getByText('在线', { exact: true }).waitFor({ timeout: 15000 })
          await b.phone.locator('.gz-status:visible').filter({ hasText: '在线' }).first().waitFor()
          expect((await status()).peers.map((item) => item.peer.slice(0, 6))).toEqual([b.code])
          await toggle.click()
          await page
            .getByRole('dialog')
            .getByRole('button', { name: /^关\s*闭$/ })
            .click()
          await page.getByText('已关闭', { exact: true }).waitFor()
          await b.phone.bringToFront()
          await b.phone.getByText('电脑已撤销授权', { exact: true }).waitFor()
          const restarted = await runtime.restartApp()
          await settings(restarted.page)
          await restarted.page.getByText('已关闭', { exact: true }).waitFor()
          const remote = await restarted.page.evaluate(() =>
            window.api.remoteControl({ action: 'status' })
          )
          return { enabled: remote.enabled, grants: remote.peers.length, unsaved: remote.unsaved }
        },
        assert: async (result, runtime) =>
          runtime.assertThat(!result.enabled && !result.grants && !result.unsaved, {
            name: 'remote-grants-cleared',
            message: '关闭并重启后远控仍关闭，未保留任何授权。',
            data: result
          })
      })
    },
    { remote: true }
  )
}, 180000)
