import { test, expect } from '@playwright/test';

for (const [tier, carton, meter] of [['normal', 38.4, 1.6], ['vip', 34.8, 1.45]]) {
  test(`agent and manual order quote the same T-01 carton for ${tier}`, async ({ page }) => {
    await page.goto(`/tests/browser/index.html?view=agent&role=agent&cartonPricing=${tier}`);
    const qty = page.getByRole('spinbutton', { name: 'كرتون T-01', exact: true });
    await expect(page.getByText(`$${carton}`, { exact: true }).first()).toBeVisible();
    await qty.fill('1');
    await expect(page.getByText('$38.28', { exact: true })).toHaveCount(0);

    await page.goto(`/tests/browser/index.html?view=admin&tab=orders&orderEntryPreview&cartonPricing=${tier}`);
    await page.getByRole('button', { name: 'إضافة طلب يدوي' }).click();
    const dialog = page.getByRole('dialog', { name: 'إنشاء طلب يدوي جديد' });
    await dialog.getByRole('button', { name: 'الكل', exact: true }).click();
    await dialog.getByText('وكيل اختبار', { exact: true }).click();
    await dialog.getByPlaceholder('بحث بكود المنتج...').fill('T-01');
    await dialog.getByRole('button', { name: /T-01/ }).click();
    const draft = dialog.getByRole('form', { name: 'كمية المنتج' });
    await draft.getByLabel('كرتون', { exact: true }).fill('1');
    await draft.getByRole('button', { name: 'إضافة للسلة' }).click();
    await dialog.getByRole('button', { name: 'إنشاء الطلب', exact: true }).click();
    await expect(dialog).toBeHidden();
    const line = await page.evaluate(() => window.__testCalls.find(call => call.name === 'createOrder').args[6].items[0]);
    expect(line).toMatchObject({ unitPriceCarton: carton, unitPriceMeter: meter, productMetersPerCarton: 24, totalPrice: carton });
  });
}

test('admin catalog and edit preview follow the meter rate and pack size', async ({ page }) => {
  await page.goto('/tests/browser/index.html?view=admin&tab=catalog&cartonPricing=normal');
  await page.getByText('T-01', { exact: true }).first().click();
  await expect(page.getByText('$38.4', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'تعديل البيانات' }).click();
  await page.locator('[name=metersPerCarton]').fill('30');
  await expect(page.getByText('48', { exact: true })).toBeVisible();
  await page.locator('[name=priceMeterNormal]').fill('1.65');
  await expect(page.getByText('49.5', { exact: true })).toBeVisible();
});
