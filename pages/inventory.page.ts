import { expect, type Page } from '@playwright/test';
import { parsePriceToCents } from '../utils/currency';
import { BasePage } from './base.page';

export class InventoryPage extends BasePage {
  private readonly inventoryContainer = this.byTestId('inventory-container');
  private readonly pageTitle = this.page.locator('.title');
  private readonly appLogo = this.page.locator('.app_logo');
  private readonly cartLink = this.byTestId('shopping-cart-link');
  private readonly cartBadge = this.byTestId('shopping-cart-badge');

  constructor(page: Page) {
    super(page);
  }

  async expectLoaded(): Promise<void> {
    await this.expectUrl(/\/inventory\.html$/);
    await expect(this.inventoryContainer).toBeVisible();
    await expect(this.pageTitle).toHaveText('Products');
    await expect(this.appLogo).toBeVisible();
  }

  async addProductToCart(productName: string): Promise<number> {
    const item = this.page.locator('.inventory_item').filter({
      has: this.page.locator('.inventory_item_name', { hasText: productName }),
    });

    await expect(item).toBeVisible();
    const priceText = await item.locator('.inventory_item_price').innerText();
    await item.getByRole('button', { name: 'Add to cart' }).click();

    return parsePriceToCents(priceText);
  }

  async expectCartBadgeCount(count: number): Promise<void> {
    await expect(this.cartBadge).toHaveText(String(count));
  }

  async openCart(): Promise<void> {
    await this.cartLink.click();
  }
}
