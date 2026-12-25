import { expect, type Page } from '@playwright/test';
import { formatCents } from '../utils/currency';
import { BasePage } from './base.page';

export interface CartProduct {
  name: string;
  priceCents: number;
}

export class CartPage extends BasePage {
  private readonly cartItems = this.page.locator('.cart_item');
  private readonly checkoutButton = this.byTestId('checkout');

  constructor(page: Page) {
    super(page);
  }

  async expectProducts(products: CartProduct[]): Promise<void> {
    await this.expectUrl(/\/cart\.html$/);
    await expect(this.cartItems).toHaveCount(products.length);

    for (const product of products) {
      const item = this.cartItems.filter({
        has: this.page.locator('.inventory_item_name', { hasText: product.name }),
      });

      await expect(item).toHaveCount(1);
      await expect(item.locator('.inventory_item_name')).toHaveText(product.name);
      await expect(item.locator('.inventory_item_price')).toHaveText(formatCents(product.priceCents));
    }
  }

  async checkout(): Promise<void> {
    await this.checkoutButton.click();
  }
}
