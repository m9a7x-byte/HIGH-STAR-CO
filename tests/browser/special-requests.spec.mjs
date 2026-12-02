import { test, expect } from '@playwright/test';

const arabicNumber = value => new Intl.NumberFormat('ar').format(value);
const ratioLabel = 'عدد الأمتار بالكارتون الواحد (اختياري)';

test.beforeEach(async ({ page }) => {
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
    });
});

test('administration calculates both directions from meters per carton and saves the ratio', async ({ page }) => {
    await page.goto('/tests/browser/index.html?view=admin&tab=orders');
    await page.getByPlaceholder('بحث باسم الوكيل أو رقم الطلب...').fill('34');
    await page.getByRole('button', { name: 'تعديل الطلب', exact: true }).click();
    const order = page.getByRole('dialog', { name: 'تعديل ومراجعة الطلب المالي #34' });
    await order.getByRole('button', { name: 'طلب خاص', exact: true }).click();
    const form = page.getByRole('dialog', { name: 'إضافة طلب خاص' });
    await form.getByLabel('عنوان الطلب').fill('فلين اختبار');
    await form.getByLabel('عدد الكراتين').fill('20');
    const ratio = form.getByLabel(ratioLabel, { exact: true });
    await ratio.fill('10');
    await expect(form.locator('output')).toHaveText(`المجموع ${arabicNumber(200)} متر`);

    await form.getByRole('combobox', { name: 'الوحدة', exact: true }).selectOption('METER');
    await expect(ratio).toHaveValue('10');
    await form.getByLabel('عدد الأمتار', { exact: true }).fill('200');
    await expect(form.locator('output')).toHaveText(`المجموع ${arabicNumber(20)} كارتون`);
    await form.getByRole('button', { name: 'حفظ البند' }).click();
    await order.getByRole('button', { name: 'حفظ وإرسال التحديث' }).click();
    await expect(order).toBeHidden();
    const payload = await page.evaluate(() => window.__testCalls.find(call => call.name === 'updateOrder')?.args[2]);
    expect(payload.find(item => item.isSpecialRequest)).toMatchObject({
        qCartons: 200, qMeters: 0, specialRequestDetails: { unit: 'METER', metersPerCarton: 10 }
    });
});

test('agent sees the calculated cartons and sends the ratio with the meter quantity', async ({ page }) => {
    await page.goto('/tests/browser/index.html?view=agent&role=agent&specialRequests');
    await page.getByRole('button', { name: /طلب خاص/ }).first().click();
    const form = page.getByRole('dialog', { name: 'إضافة طلب خاص' });
    await form.getByRole('combobox', { name: 'الوحدة', exact: true }).selectOption('METER');
    await form.getByLabel('عنوان الطلب').fill('فلين الوكيل');
    await form.getByLabel('عدد الأمتار', { exact: true }).fill('200');
    await form.getByLabel(ratioLabel, { exact: true }).fill('10');
    await expect(form.locator('output')).toHaveText(`المجموع ${arabicNumber(20)} كارتون`);
    await form.getByRole('button', { name: 'حفظ البند' }).click();
    await page.getByRole('button', { name: 'تأكيد وإرسال الطلب' }).click();
    const payload = await page.evaluate(() => window.__testCalls.find(call => call.name === 'createOrder')?.args[1]);
    expect(payload[0]).toMatchObject({ qCartons: 200, qMeters: 0, specialRequestDetails: { unit: 'METER', metersPerCarton: 10 } });
});

test('invoice preview shows all three vehicle estimates and keeps them out of print', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tests/browser/index.html?view=window&page=InvoiceModal&shippingPreview');
    const estimate = page.getByRole('region', { name: 'تقدير سيارات النقل' });
    await expect(estimate).toBeVisible();
    for (const [label, count] of [['أتيكو', 5], ['حاوية', 4], ['تريلة', 3]]) {
        await expect(estimate.locator('dl > div').filter({ hasText: label }).locator('dd')).toHaveText(arabicNumber(count));
    }
    await expect(estimate).toContainText('توجد بنود تحتاج حساب شحن منفصل');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('section[aria-label="تقدير سيارات النقل"]')).toBeHidden();
    await expect(page.getByText('فلين بالمتر', { exact: true })).toBeVisible();
});
