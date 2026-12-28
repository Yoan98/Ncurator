import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import {
  selectors,
  setupSkillPartners,
  createSkill,
  findSkill,
  choosePartner,
  enableSkill,
  fillSkill,
  copySkillFixture,
  importSkillFolder
} from '../../../harness/e2e/userSkills'

const CASE_ID = 'user-skill-partner-budget'
describe('workbench skills', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-SKILL-001-AC3', 'WB-SKILL-001-AC7'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'skills',
        groups: [],
        description: '伙伴隔离，允许启用、编辑和替换多个长正文。',
        fixtures: ['tests/fixtures/skills/weekly-report'],
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          await setupSkillPartners(page)
          for (const [name, size] of [
            ['weekly-report', 40],
            ['second', 16],
            ['small', 6],
            ['excess', 12],
            ['search-alpha', 1],
            ['search-beta', 1]
          ] as const)
            await createSkill(page, {
              name,
              description: '预算规范',
              body: 'x'.repeat(size * 1024)
            })
          const main = await findSkill(page, 'weekly-report'),
            second = await findSkill(page, 'second'),
            small = await findSkill(page, 'small'),
            excess = await findSkill(page, 'excess')
          const a = await choosePartner(page, '技能伙伴 A')
          const search = page.getByPlaceholder('搜索 skill', { exact: true })
          await search.fill('search-alpha')
          const searchWorks =
            (await page
              .getByTestId(selectors.partner)
              .locator('[data-testid^="' + selectors.togglePrefix + '-"]')
              .count()) === 1
          await search.clear()
          for (const skill of [main, second, small]) await enableSkill(page, skill.name, a)
          const longContentStored =
            (await page.evaluate((id) => window.api.userSkillsGet(id), main.name)).body.length >
            32 * 1024
          await enableSkill(page, excess.name, a)
          const selected = await page.evaluate((id) => window.api.userSkillsGetEnabled(id), a)
          const oldNamePreserved = await page.evaluate(
            async (id) =>
              (await window.api.partnerList()).find((item) => item.id === id)?.name ===
              '技能伙伴 A',
            a
          )
          const b = await choosePartner(page, '技能伙伴 B')
          const isolated =
            (await page.evaluate((id) => window.api.userSkillsGetEnabled(id), b)).skillNames
              .length === 0
          for (const skill of [main, second, small]) await enableSkill(page, skill.name, b)
          await page.getByTestId(`${selectors.editPrefix}-${main.name}`).click()
          await fillSkill(page, {
            name: 'weekly-report',
            description: '预算规范',
            body: 'y'.repeat(43 * 1024)
          })
          await page
            .getByTestId(selectors.editor)
            .locator('.nc-config-footer .ant-btn-primary')
            .click()
          await page.getByTestId(selectors.editor).waitFor({ state: 'hidden' })
          const edited = (
            await page.evaluate((id) => window.api.userSkillsGet(id), main.name)
          ).body.startsWith('y'.repeat(43 * 1024))
          const source = await copySkillFixture(runtime)
          await fs.writeFile(
            path.join(source, 'SKILL.md'),
            `---\nname: weekly-report\ndescription: replacement\n---\n${'z'.repeat(43 * 1024)}`
          )
          await importSkillFolder(runtime, source)
          await page
            .getByTestId(selectors.replace)
            .getByRole('button', { name: /替\s*换/ })
            .click()
          await page.getByTestId(selectors.replace).waitFor({ state: 'hidden' })
          const replaced = (
            await page.evaluate((id) => window.api.userSkillsGet(id), main.name)
          ).body.startsWith('z'.repeat(43 * 1024))
          await choosePartner(page, '技能伙伴 A')
          await enableSkill(page, second.name, a, false)
          return {
            searchWorks,
            isolated,
            oldNamePreserved,
            edited,
            replaced,
            longContentStored,
            allEnabled: selected.skillNames.includes(excess.name)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(Object.values(result).every(Boolean), {
            name: 'skill-partner-budget',
            message: '伙伴配置独立，长正文可同时启用、编辑、替换及停用。',
            data: result
          })
        }
      })
    },
    300_000
  )
})
