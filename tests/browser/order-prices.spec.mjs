import { test, expect } from '@playwright/test';

const openEditor = async (page) => {
    await page.goto('/tests/browser/index.html?view=admin&tab=orders');
    await page.getByPlaceholder('بحث باسم الوكيل أو رقم الطلب...').fill('34');
    await page.getByRole('row', { name: /^#34 / }).getByRole('button', { name: 'تعديل الطلب', exact: true }).click();
    return page.getByRole('dialog', { name: 'تعديل ومراجعة الطلب المالي #34' });
};

const writes = page => page.evaluate(() => window.__testCalls.filter(call => call.name === 'updateOrder'));

test('only an explicitly confirmed meter price reaches the order save', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const dialog = await openEditor(page);
    const editMeter = dialog.getByRole('button', { name: 'تعديل سعر المتر', exact: true });
    const save = dialog.getByRole('button', { name: 'حفظ وإرسال التحديث', exact: true });
    await editMeter.click();
    let meter = dialog.getByRole('spinbutton', { name: 'سعر المتر' });
    await meter.fill('4.60');
    await expect(dialog.locator('[aria-label="سعر الكارتون"]')).toHaveText('$46');
    await expect(dialog.getByText('$230', { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
    expect(await writes(page)).toEqual([]);

    await meter.press('Escape');
    await expect(dialog.locator('[aria-label="سعر الكارتون"]')).toHaveText('$20');
    await editMeter.click();
    meter = dialog.getByRole('spinbutton', { name: 'سعر المتر' });
    await meter.fill('');
    await expect(dialog.getByRole('button', { name: 'اعتماد السعر' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'إلغاء السعر' }).click();
    await expect(editMeter).toContainText('$2');

    await editMeter.click();
    await dialog.getByRole('spinbutton', { name: 'سعر المتر' }).fill('4.60');
    await dialog.getByRole('button', { name: 'اعتماد السعر' }).click();
    await expect(dialog.locator('[aria-label="سعر الكارتون"]')).toHaveText('$46');
    expect(await writes(page)).toEqual([]);
    await save.click();
    await expect(dialog).toBeHidden();

    const calls = await writes(page);
    expect(calls).toHaveLength(1);
    expect(calls[0].args[2][0]).toMatchObject({
        unitPriceMeter: 4.6, unitPriceCarton: 46, totalPrice: 230, priceAdjustmentNote: 'سعر يدوي'
    });
    expect(calls[0].args[6].expectedOrder.items[0]).toMatchObject({ unitPriceCarton: 20, unitPriceMeter: 2 });
});

test('closing the order or saving after restoring the original price produces no write', async ({ page }) => {
    const dialog = await openEditor(page);
    const editMeter = dialog.getByRole('button', { name: 'تعديل سعر المتر', exact: true });
    const changeMeter = async (value) => {
        await editMeter.click();
        const input = dialog.getByRole('spinbutton', { name: 'سعر المتر' });
        await input.fill(value);
        await input.press('Enter');
    };

    await changeMeter('4');
    await dialog.getByRole('button', { name: 'إلغاء تعديل الطلب', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('row', { name: /^#34 / }).getByRole('button', { name: 'تعديل الطلب', exact: true }).click();
    await expect(editMeter).toContainText('$2');

    await changeMeter('3');
    await changeMeter('2');
    await dialog.getByRole('button', { name: 'حفظ وإرسال التحديث', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await writes(page)).toEqual([]);
});

test('a stale meter price on an added line leaves the draft open and preserves the original invoice', async ({ page }) => {
    await page.goto('/tests/browser/index.html?view=admin&tab=orders&orderEntryPreview=1');
    await page.getByPlaceholder('بحث باسم الوكيل أو رقم الطلب...').fill('34');
    await page.getByRole('row', { name: /^#34 / }).getByRole('button', { name: 'تعديل الطلب', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'تعديل ومراجعة الطلب المالي #34' });
    await dialog.getByPlaceholder('بحث بكود المنتج...').fill('TEST-7');
    await dialog.getByRole('button', { name: /فلين اختبار أمتار/ }).click();
    await page.evaluate(() => {
        const product = window.__fixtureDb.products.find(row => row.id === 7);
        window.__catalogPriceRows = [{ ...product, prices: { ...product.prices, 'عادي': { pricePerMeter: 3, pricePerCarton: 30 } } }];
        window.__fixtureDb.fetchProducts = async () => {};
    });
    await dialog.getByRole('button', { name: 'حفظ وإرسال التحديث', exact: true }).click();
    await expect(page.getByText(/تغيّر تسعير أو تعبئة TEST-7/)).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(await writes(page)).toEqual([]);

    await page.evaluate(() => { delete window.__catalogPriceRows; });
    await dialog.getByRole('button', { name: 'حفظ وإرسال التحديث', exact: true }).click();
    await expect(dialog).toBeHidden();
    const [call] = await writes(page);
    expect(call.args[2].find(line => line.productId === 1)).toMatchObject({ unitPriceCarton: 20, unitPriceMeter: 2, productMetersPerCarton: 10 });
    expect(call.args[2].find(line => line.productId === 7)).toMatchObject({ unitPriceCarton: 27.5, unitPriceMeter: 2.75 });
});
