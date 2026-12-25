import { expect, type Locator, type Page } from '@playwright/test';

export class BasePage {
  constructor(protected readonly page: Page) {}

  async goto(path: string = '/'): Promise<void> {
    await this.page.goto(path);
  }

  async expectUrl(url: RegExp | string): Promise<void> {
    await expect(this.page).toHaveURL(url);
  }

  protected byTestId(testId: string): Locator {
    return this.page.locator(`[data-test="${testId}"]`);
  }
}
