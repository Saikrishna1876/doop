import type { Page } from 'puppeteer-core'

/** Drive the inspector's portalled sizing menu as a user would. */
export async function chooseSizing(page: Page, label: string) {
  await page.click('[role="combobox"][aria-label="Image sizing"]')
  await (await page.waitForSelector(`::-p-aria([name="${label}"][role="option"])`))!.click()
  await page.waitForSelector('[role="listbox"]', { hidden: true })
}
