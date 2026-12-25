import { test } from '@playwright/test';
import { CartPage, type CartProduct } from '../pages/cart.page';
import { CheckoutPage } from '../pages/checkout.page';
import { InventoryPage } from '../pages/inventory.page';
import { LoginPage } from '../pages/login.page';
import { users } from '../test-data/users';

test.describe('SauceDemo checkout', () => {
  test('adds two products, checks out, and confirms the order', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const inventoryPage = new InventoryPage(page);
    const cartPage = new CartPage(page);
    const checkoutPage = new CheckoutPage(page);

    const addedProducts: CartProduct[] = [];

    await test.step('Log in with valid credentials', async () => {
      await loginPage.goto();
      await loginPage.login(users.standard);
      await inventoryPage.expectLoaded();
    });

    await test.step('Add two products to the cart', async () => {
      for (const productName of ['Sauce Labs Backpack', 'Sauce Labs Bike Light']) {
        const priceCents = await inventoryPage.addProductToCart(productName);
        addedProducts.push({ name: productName, priceCents });
      }

      await inventoryPage.expectCartBadgeCount(addedProducts.length);
    });

    await test.step('Open the cart and verify both products', async () => {
      await inventoryPage.openCart();
      await cartPage.expectProducts(addedProducts);
    });

    await test.step('Continue to checkout and enter customer information', async () => {
      await cartPage.checkout();
      await checkoutPage.fillInformation({
        firstName: 'Vinod',
        lastName: 'Ganjre',
        postalCode: '1473',
      });
      await checkoutPage.continueToOverview();
    });

    await test.step('Verify the item total on the checkout overview', async () => {
      const expectedSubtotalCents = addedProducts.reduce((total, product) => total + product.priceCents, 0);
      await checkoutPage.expectOverviewSubtotal(expectedSubtotalCents);
    });

    await test.step('Finish checkout and verify order confirmation', async () => {
      await checkoutPage.finish();
      await checkoutPage.expectOrderConfirmation();
    });
  });
});
