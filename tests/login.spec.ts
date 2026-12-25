import { test } from '@playwright/test';
import { InventoryPage } from '../pages/inventory.page';
import { LoginPage } from '../pages/login.page';
import { users } from '../test-data/users';

test.describe('SauceDemo login', () => {
  test('logs in a standard user with valid credentials', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const inventoryPage = new InventoryPage(page);

    await test.step('Open the login page', async () => {
      await loginPage.goto();
    });

    await test.step('Submit valid credentials', async () => {
      await loginPage.login(users.standard);
    });

    await test.step('Verify the inventory page is displayed', async () => {
      await inventoryPage.expectLoaded();
    });
  });
});
