import { expect, test } from '@playwright/test';

const orders = '/tests/browser/index.html?view=admin&tab=orders';
const row = (page, id) => page.getByRole('row').filter({ hasText: '#' + id });
const deleteButton = (parent) => parent.getByRole('button', { name: 'حذف الطلب', exact: true });

test('shares confirmation, waits for deletion and refreshes the agent order list', async ({ page }) => {
  await page.goto(orders);
  await deleteButton(row(page, 34)).click();
  const dialog = page.getByRole('dialog', { name: 'حذف الطلب #34' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() => window.__testCalls.some(call => call.name === 'deleteOrder'))).toBe(false);

  await row(page, 34).getByRole('button', { name: 'وكيل اختبار' }).click();
  await page.getByRole('button', { name: /^الطلبات/ }).click();
  await page.evaluate(() => {
    const db = window.__fixtureDb;
    db.deleteOrder = async (_userId, id) => {
      await new Promise(resolve => { window.__finishDelete = resolve; });
      db.orders = db.orders.filter(order => order.id !== id);
      db.notify();
    };
  });
  await deleteButton(row(page, 34)).click();
  await deleteButton(dialog).click();
  await expect(dialog.getByRole('button', { name: 'جارٍ الحذف…' })).toBeDisabled();
  await expect(page.locator('tr').filter({ hasText: '#34' })).toHaveCount(1);
  await page.evaluate(() => window.__finishDelete());
  await expect(dialog).toBeHidden();
  await expect(row(page, 34)).toHaveCount(0);
  await expect(row(page, 38)).toBeVisible();
});

test('protects paid orders and respects the explicit delete permission in both views', async ({ page }) => {
  await page.goto(orders);
  await deleteButton(row(page, 34)).waitFor();
  await page.evaluate(() => {
    const db = window.__fixtureDb;
    db.orders = db.orders.map(order => order.id === 34 ? { ...order, paidAmount: 20 } : order);
    db.notify();
  });
  await deleteButton(row(page, 34)).click();
  const dialog = page.getByRole('dialog', { name: 'لا يمكن حذف الطلب #34' });
  await expect(dialog).toContainText('دفعات مسجّلة');
  await expect(deleteButton(dialog)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const db = window.__fixtureDb;
    db.users[0].permissions = db.users[0].permissions.filter(permission => permission !== 'DELETE_ORDERS');
    db.notify();
  });
  await expect(deleteButton(row(page, 34))).toHaveCount(0);
  await row(page, 34).getByRole('button', { name: 'وكيل اختبار' }).click();
  await page.getByRole('button', { name: /^الطلبات/ }).click();
  await expect(deleteButton(row(page, 34))).toHaveCount(0);
});
