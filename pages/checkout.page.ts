import { expect, type Page } from '@playwright/test';
import { formatCents } from '../utils/currency';
import { BasePage } from './base.page';

export interface CheckoutInformation {
  firstName: string;
  lastName: string;
  postalCode: string;
}

export class CheckoutPage extends BasePage {
  private readonly firstNameInput = this.page.locator('#first-name');
  private readonly lastNameInput = this.page.locator('#last-name');
  private readonly postalCodeInput = this.page.locator('#postal-code');
  private readonly continueButton = this.byTestId('continue');
  private readonly subtotalLabel = this.page.locator('.summary_subtotal_label');
  private readonly finishButton = this.byTestId('finish');
  private readonly completeHeader = this.page.locator('.complete-header');

  constructor(page: Page) {
    super(page);
  }

  async fillInformation(information: CheckoutInformation): Promise<void> {
    await this.firstNameInput.fill(information.firstName);
    await this.lastNameInput.fill(information.lastName);
    await this.postalCodeInput.fill(information.postalCode);
  }

  async continueToOverview(): Promise<void> {
    await this.continueButton.click();
  }

  async expectOverviewSubtotal(expectedSubtotalCents: number): Promise<void> {
    await this.expectUrl(/\/checkout-step-two\.html$/);
    await expect(this.subtotalLabel).toHaveText(`Item total: ${formatCents(expectedSubtotalCents)}`);
  }

  async finish(): Promise<void> {
    await this.finishButton.click();
  }

  async expectOrderConfirmation(): Promise<void> {
    await this.expectUrl(/\/checkout-complete\.html$/);
    await expect(this.completeHeader).toHaveText('Thank you for your order!');
  }
}
