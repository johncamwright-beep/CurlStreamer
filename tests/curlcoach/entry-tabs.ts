import type { Page } from "@playwright/test";

export async function openGameAction(page: Page, name: string) {
  const info = page.getByRole("dialog", { name: "Game info", exact: true });
  if (!(await info.isVisible()))
    await page.getByRole("button", { name: "Game info", exact: true }).click();
  if (name === "Change game")
    await info.locator("summary").filter({ hasText: name }).click();
  else await info.getByRole("button", { name, exact: true }).click();
}

/** Open the entry section before exercising its controls; other views have no tabs. */
export async function openEntryTab(page: Page, name: string) {
  const tab = page.getByRole("tab", { name, exact: true });
  if (await page.locator(".coach-scoring").isVisible()) {
    await tab.waitFor({ state: "visible" });
    await tab.click();
  }
}
