import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const ordersUrl = '/tests/browser/index.html?view=admin&tab=orders&orderEntryPreview';

test.beforeEach(async ({ page }) => {
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
    });
});

test('sets quantities before adding each product and submits the chosen units', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(ordersUrl);
    await page.getByRole('button', { name: 'إضافة طلب يدوي' }).click();
    const dialog = page.getByRole('dialog', { name: 'إنشاء طلب يدوي جديد' });
    const search = dialog.getByPlaceholder('بحث بكود المنتج...');
    const draft = dialog.getByRole('form', { name: 'كمية المنتج' });
    const add = draft.getByRole('button', { name: 'إضافة للسلة' });
    await expect(search).toBeDisabled();
    await dialog.getByRole('button', { name: 'الكل', exact: true }).click();
    await dialog.getByText('وكيل اختبار', { exact: true }).click();
    await search.fill('TEST-1');
    await dialog.getByRole('button', { name: /منتج اختبار 1/ }).click();
    await expect(dialog.getByText('السلة فارغة، يرجى إضافة منتجات')).toBeVisible();
    const cartons = draft.getByRole('textbox', { name: 'كرتون', exact: true });
    const extraMeters = draft.getByRole('textbox', { name: 'أمتار (إضافي)', exact: true });
    await expect(cartons).toBeFocused();
    await expect(extraMeters).toHaveAttribute('inputmode', 'decimal');
    await expect(add).toBeDisabled();
    await cartons.fill('٢');
    await extraMeters.fill('٣٫٥');
    await expect(cartons).toHaveValue('2');
    await expect(extraMeters).toHaveValue('3.5');
    await draft.getByRole('button', { name: 'إلغاء الاختيار' }).click();
    await expect(draft).toBeHidden();
    await expect(search).toBeFocused();
    await dialog.getByRole('button', { name: /منتج اختبار 1/ }).click();
    await expect(cartons).toHaveValue('');
    await cartons.fill('2');
    await extraMeters.fill('3.5');
    await extraMeters.press('Enter');
    await expect(dialog.getByText('1 مادة', { exact: true })).toBeVisible();
    await search.fill('TEST-1');
    await dialog.getByRole('button', { name: /منتج اختبار 1/ }).click();
    await expect(draft).toBeHidden();
    await expect(dialog.getByText('1 مادة', { exact: true })).toBeVisible();

    const products = [
        ['فلين', 'TEST-6', 'فلين بالقطعة', 'عدد القطع', 4],
        ['لاصق', 'TEST-3', 'منتج اختبار 3', 'عدد الأكياس', 5],
        ['أصباغ', 'TEST-2', 'منتج اختبار 2', 'سطلة', 6]
    ];
    for (const [family, code, name, unit, count] of products) {
        await dialog.getByRole('button', { name: family, exact: true }).click();
        await search.fill(code);
        await dialog.getByRole('button', { name: new RegExp(name) }).click();
        const quantity = draft.getByLabel(unit, { exact: true });
        await expect(extraMeters).toHaveCount(0);
        if (unit === 'عدد القطع') {
            await expect(quantity).toHaveAttribute('inputmode', 'numeric');
            await quantity.fill('2.5');
            await add.click();
            await expect(draft).toBeVisible();
        }
        await quantity.fill(String(count));
        await add.click();
    }
    await expect(dialog.getByText('4 مادة', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'إنشاء الطلب', exact: true }).click();
    await expect(dialog).toBeHidden();
    const calls = await page.evaluate(() => window.__testCalls.filter(call => call.name === 'createOrder'));
    expect(calls).toHaveLength(1);
    expect(calls[0].args[1].map(({ productId, qCartons, qMeters }) => [productId, qCartons, qMeters])).toEqual([
        [1, 2, 3.5], [6, 4, 0], [3, 5, 0], [2, 6, 0]
    ]);
    expect(calls[0].args[6].items.map(({ totalPrice }) => totalPrice)).toEqual([47, 80, 100, 120]);

    await page.getByPlaceholder('بحث باسم الوكيل أو رقم الطلب...').fill('39');
    await page.getByRole('button', { name: 'معاينة الفاتورة' }).click();
    await expect(page.locator('#invoice-modal tfoot')).toContainText('$347.00');
});

test('downloads a paginated A4 invoice and keeps both print options usable', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(ordersUrl);
    await page.route('http://127.0.0.1:4444/pdf-letterhead.svg', route => route.fulfill({
        contentType: 'image/svg+xml',
        headers: { 'access-control-allow-origin': '*' },
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="750" height="40"><rect width="750" height="40" fill="#0e3c63"/></svg>'
    }));
    await page.evaluate(() => {
        const db = window.__fixtureDb;
        const order = db.orders.find(order => order.id === 34);
        order.items = Array.from({ length: 76 }, (_, index) => ({
            ...order.items[0], id: index + 1, productCode: `PDF-${index + 1}`, productName: `منتج اختبار ${index + 1}`
        }));
        order.totalAmount = order.subTotalAmount = 7600;
        const banner = color => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="750" height="40"><rect width="750" height="40" fill="${color}"/></svg>`)}`;
        db.vehicleConfig.printHeaderUrl = 'http://127.0.0.1:4444/pdf-letterhead.svg';
        db.vehicleConfig.printFooterUrl = banner('#f59e0b');
        window.printedModes = [];
        window.print = () => {
            window.printedModes.push(document.getElementById('invoice-modal').classList.contains('print-no-price'));
            window.dispatchEvent(new Event('afterprint'));
        };
    });
    await page.getByPlaceholder('بحث باسم الوكيل أو رقم الطلب...').fill('34');
    await page.getByRole('button', { name: 'معاينة الفاتورة' }).click();
    const invoice = page.locator('#invoice-modal');
    await invoice.getByRole('button', { name: 'طباعة بدون سعر' }).click();
    await invoice.getByRole('button', { name: 'طباعة A4' }).click();
    expect(await page.evaluate(() => window.printedModes)).toEqual([true, false]);

    const pendingDownload = page.waitForEvent('download');
    await invoice.getByRole('button', { name: 'تصدير PDF' }).click();
    const download = await pendingDownload;
    expect(download.suggestedFilename()).toBe('VOGA-Invoice-34.pdf');
    const pdfPath = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(pdfPath);
    const pdf = (await readFile(pdfPath)).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf).toMatch(/\/MediaBox \[0 0 595\.\d+ 841\.\d+\]/);
    expect([...pdf.matchAll(/\/Type \/Page\b/g)].length).toBeGreaterThan(1);
    await expect(invoice.getByRole('button', { name: 'تصدير PDF' })).toBeEnabled();
    await expect(page.locator('#invoice-pdf')).toHaveCount(0);
    expect(await page.evaluate(() => window.printedModes)).toEqual([true, false]);
});

test('mixed foam units keep separate prices, quantities and shipping measurements', async ({ page }, testInfo) => {
    await page.goto(ordersUrl);
    await page.evaluate(() => {
        const product = window.__fixtureDb.products[0];
        product.prices = { ...product.prices, 'عادي': { pricePerCarton: 24.04, pricePerMeter: 2.4 } };
    });
    await page.getByRole('button', { name: 'إضافة طلب يدوي' }).click();
    const dialog = page.getByRole('dialog', { name: 'إنشاء طلب يدوي جديد' });
    await dialog.getByRole('button', { name: 'الكل', exact: true }).click();
    await dialog.getByText('وكيل اختبار', { exact: true }).click();
    const search = dialog.getByPlaceholder('بحث بكود المنتج...');
    const draft = dialog.getByRole('form', { name: 'كمية المنتج' });

    for (const [code, name, count, meters, unit] of [
        ['TEST-1', 'منتج اختبار 1', '2', '3', 'كرتون'],
        ['TEST-7', 'فلين اختبار أمتار', '', '2.5', 'كرتون'],
        ['TEST-8', 'فلين اختبار كارتون', '1', '', 'كرتون'],
        ['TEST-6', 'فلين بالقطعة', '4', null, 'عدد القطع']
    ]) {
        await search.fill(code);
        await dialog.getByRole('button', { name: new RegExp(name) }).click();
        if (count) await draft.getByLabel(unit, { exact: true }).fill(count);
        if (meters) await draft.getByLabel('أمتار (إضافي)', { exact: true }).fill(meters);
        await draft.getByRole('button', { name: 'إضافة للسلة' }).click();
    }

    const meterInputs = dialog.getByRole('textbox', { name: 'أمتار (إضافي)', exact: true });
    await expect(meterInputs).toHaveCount(3);
    await meterInputs.first().fill('3,25');
    await expect(meterInputs.first()).toHaveValue('3.25');
    const pieceInput = dialog.getByRole('textbox', { name: 'عدد القطع', exact: true });
    await pieceInput.fill('4.5');
    await dialog.getByRole('button', { name: 'إنشاء الطلب', exact: true }).click();
    expect(await page.evaluate(() => window.__testCalls.filter(call => call.name === 'createOrder'))).toEqual([]);
    await pieceInput.fill('4');
    await dialog.getByRole('button', { name: 'إنشاء الطلب', exact: true }).click();
    await expect(dialog).toBeHidden();

    const calls = await page.evaluate(() => window.__testCalls.filter(call => call.name === 'createOrder'));
    expect(calls).toHaveLength(1);
    expect(calls[0].args[1].map(({ qCartons, qMeters }) => [qCartons, qMeters])).toEqual([[2, 3.25], [0, 2.5], [1, 0], [4, 0]]);
    expect(calls[0].args[6].items.map(({ totalPrice, productSaleMode, productMetersPerCarton, unitPriceMeter }) =>
        [totalPrice, productSaleMode, productMetersPerCarton, unitPriceMeter])).toEqual([
        [55.88, 'CARTON', 10, 2.4], [6.88, 'CARTON', 10, 2.75], [20, 'CARTON', 10, 2], [80, 'PIECE', 0, 0]
    ]);

    await page.getByPlaceholder('بحث باسم الوكيل أو رقم الطلب...').fill('39');
    await page.getByRole('button', { name: 'معاينة الفاتورة' }).click();
    const invoice = page.locator('#invoice-modal');
    const row = name => invoice.locator('tbody tr').filter({ hasText: name });
    await expect(row('منتج اختبار 1')).toContainText('$2.40');
    await expect(row('منتج اختبار 1')).toContainText('سعر الكارتون');
    await expect(row('منتج اختبار 1')).toContainText('$24.04');
    await expect(row('فلين اختبار أمتار')).toContainText('$2.75');
    await expect(row('فلين اختبار أمتار')).toContainText('$6.88');
    await expect(row('فلين بالقطعة')).toContainText('قطعة');
    await expect(invoice.locator('tfoot')).toContainText('$162.76');
    const shipping = invoice.getByRole('region', { name: 'تقدير سيارات النقل' });
    await expect(shipping.getByText('الأمتار الإضافية', { exact: true }).locator('..')).toContainText(new Intl.NumberFormat('ar').format(5.75));
    await expect(shipping.getByText('قطع الفلين', { exact: true }).locator('..')).toContainText(new Intl.NumberFormat('ar').format(4));
    await expect(invoice.getByText('مجموع أمتار الكارتونات', { exact: true }).locator('..')).toContainText(new Intl.NumberFormat('ar').format(30));

    const pendingDownload = page.waitForEvent('download');
    await invoice.getByRole('button', { name: 'تصدير PDF' }).click();
    const pdfPath = testInfo.outputPath('mixed-foam-invoice.pdf');
    await (await pendingDownload).saveAs(pdfPath);
    expect((await readFile(pdfPath)).subarray(0, 5).toString('ascii')).toBe('%PDF-');
});
