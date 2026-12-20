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

test('shows both settlement options and respects the explicit delete permission in both views', async ({ page }) => {
  await page.goto(orders);
  await deleteButton(row(page, 34)).waitFor();
  await page.evaluate(() => {
    const db = window.__fixtureDb;
    db.orders = db.orders.map(order => order.id === 34 ? { ...order, paidAmount: 20 } : order);
    db.notify();
  });
  await deleteButton(row(page, 34)).click();
  const dialog = page.getByRole('dialog', { name: 'إلغاء الطلب وتسوية الواصل #34' });
  await expect(dialog).toContainText('تبقى الدفعات الأصلية محفوظة');
  await expect(deleteButton(dialog)).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'تأكيد الإلغاء وإبقاء الرصيد' })).toBeDisabled();
  await expect(dialog.getByRole('radio', { name: /ترجيع نقدي من القاصة/ })).toBeEnabled();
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

test('previews debt, records a single cash request and shows the canceled order in the agent profile', async ({ page }) => {
  await page.goto(orders);
  await deleteButton(row(page, 34)).waitFor();
  await page.evaluate(() => {
    const db = window.__fixtureDb;
    db.users.find(user => user.id === 'fixture-agent').agentDetails.currentBalance = 5;
    db.orders = db.orders.map(order => order.id === 34 ? { ...order, paidAmount: 20 } : order);
    db.cancelPaidOrder = async (order, mode, balance) => {
      window.__testCalls.push({ name: 'cancelPaidOrder', args: [order.id, order.paidAmount, mode, balance] });
      db.orders = db.orders.map(item => item.id === order.id ? { ...item, paymentStatus: 'CANCELLED' } : item);
      db.notify();
    };
    db.notify();
  });
  await row(page, 34).getByRole('button', { name: 'وكيل اختبار' }).click();
  await page.getByRole('button', { name: /^الطلبات/ }).click();
  await deleteButton(row(page, 34)).click();
  const dialog = page.getByRole('dialog', { name: 'إلغاء الطلب وتسوية الواصل #34' });
  await dialog.getByRole('radio', { name: /ترجيع نقدي من القاصة/ }).check();
  await expect(dialog.getByText(/دين الوكيل بعد الصرف.*15/)).toBeVisible();
  await dialog.getByRole('button', { name: 'تأكيد الإلغاء والصرف النقدي' }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, 34)).toContainText(/ملغ/);
  await expect(deleteButton(row(page, 34))).toHaveCount(0);
  expect(await page.evaluate(() => window.__testCalls.filter(call => call.name === 'cancelPaidOrder'))).toEqual([
    { name: 'cancelPaidOrder', args: [34, 20, 'cash', 5] },
  ]);
});

test('keeps the advance for a later order when cash permission is absent', async ({ page }) => {
  await page.goto(orders);
  await deleteButton(row(page, 34)).waitFor();
  await page.evaluate(() => {
    const db = window.__fixtureDb;
    const admin = db.users.find(user => user.id === 'fixture-admin');
    admin.permissions = admin.permissions.filter(permission => permission !== 'ADD_SAFE_TX');
    db.orders = db.orders.map(order => order.id === 34 ? { ...order, paidAmount: 20 } : order);
    db.cancelPaidOrder = async (order, mode) => {
      window.__testCalls.push({ name: 'cancelPaidOrder', args: [order.id, mode] });
      db.orders = db.orders.map(item => item.id === order.id ? { ...item, paymentStatus: 'CANCELLED' } : item);
      db.notify();
    };
    db.notify();
  });
  await deleteButton(row(page, 34)).click();
  const dialog = page.getByRole('dialog', { name: 'إلغاء الطلب وتسوية الواصل #34' });
  await expect(dialog.getByRole('radio', { name: /ترجيع نقدي من القاصة/ })).toBeDisabled();
  await dialog.getByRole('radio', { name: /إبقاء الواصل برصيد الوكيل/ }).check();
  await dialog.getByRole('button', { name: 'تأكيد الإلغاء وإبقاء الرصيد' }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, 34)).toContainText(/ملغ/);
  expect(await page.evaluate(() => window.__testCalls.filter(call => call.name === 'cancelPaidOrder'))).toEqual([
    { name: 'cancelPaidOrder', args: [34, 'credit'] },
  ]);
});
