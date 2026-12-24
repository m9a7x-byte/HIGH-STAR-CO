import { test, expect } from '@playwright/test';

async function openSupplier(page, { locked = false, permissions = ['EDIT_FACTORY_LOG', 'DELETE_FACTORY_SUP'] } = {}) {
    await page.goto('/tests/browser/index.html?view=factory');
    await page.waitForFunction(() => Boolean(window.__fixtureDb));
    await page.evaluate(async ({ locked, permissions }) => {
        const db = window.__fixtureDb;
        const actor = db.users.find(user => user.id === 'fixture-admin');
        actor.role = 'SUPERVISOR';
        actor.permissions = ['ACCESS_FACTORY', 'VIEW_FACTORY_SUP', ...permissions];
        db.suppliersStatus = db.factoryTransactionsStatus = 'ready';
        db.factoryTransactions = [{
            id: 50, supplierId: 'supplier-test', category: 'SUPPLIER_CREDIT', amount: 100.50,
            supplierAllocatedAmount: 75, supplierRetainedAmount: 10.25, isLocked: locked,
            notes: 'تسوية اختبار', date: new Date().toISOString()
        }];
        db.removeSupplierMovement = Object.getPrototypeOf(db).removeSupplierMovement;
        const { supabase } = await import('/tests/browser/supabase.mjs');
        window.creditCalls = [];
        supabase.rpc = async (name, args) => {
            window.creditCalls.push({ name, ...args });
            return { error: window.creditError ? { message: window.creditError } : null };
        };
        db.notify();
    }, { locked, permissions });
    await page.getByRole('button', { name: 'الموردين', exact: true }).click();
    await page.getByRole('heading', { name: 'مورد اختبار' }).click();
    return page.getByRole('row').filter({ hasText: 'INV #0050' });
}

test('editor validates committed amounts and preserves the draft after a server error', async ({ page }) => {
    const row = await openSupplier(page);
    await row.getByRole('button', { name: 'تعديل التسوية غير النقدية' }).click();
    const dialog = page.getByRole('dialog', { name: 'تعديل التسوية غير النقدية' });
    const amount = dialog.getByRole('spinbutton');
    const save = dialog.getByRole('button', { name: 'حفظ التعديل' });
    await amount.fill('85');
    await save.click();
    expect(await page.evaluate(() => window.creditCalls)).toEqual([]);
    await amount.fill('86.50');
    await dialog.getByLabel('ملاحظات').fill('مرجع مصحح');
    await page.evaluate(() => { window.creditError = 'تغيّرت التسوية'; });
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText('تغيّرت التسوية');
    await expect(amount).toHaveValue('86.50');
    await page.evaluate(() => { window.creditError = ''; });
    await save.click();
    await expect(dialog).toBeHidden();
    const [payload, retry] = await page.evaluate(() => window.creditCalls);
    expect(payload).toEqual({
        name: 'manage_supplier_credit', p_tx_id: 50, p_supplier_id: 'supplier-test', p_action: 'EDIT',
        p_amount: 86.5, p_notes: 'مرجع مصحح', p_expected: { category: 'SUPPLIER_CREDIT', amount: 100.5, paid: 0,
            history: [], notes: 'تسوية اختبار', allocated: 75, retained: 10.25, locked: false }
    });
    expect(retry).toEqual(payload);
});

test('accountant chooses between returning noncash credit and cancelling it', async ({ page }) => {
    const row = await openSupplier(page);
    const remove = row.getByRole('button', { name: 'حذف الحركة' });
    await remove.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('75 دولار');
    await expect(dialog).toContainText('90.25');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await page.evaluate(() => window.creditCalls)).toEqual([]);
    for (const label of [/حذف مع إرجاع المبلغ/, /إلغاء التسوية دون إرجاع رصيد/]) {
        await remove.click();
        await dialog.getByRole('button', { name: label }).click();
        await expect(dialog).toBeHidden();
    }
    const calls = await page.evaluate(() => window.creditCalls);
    expect(calls.map(call => call.p_action)).toEqual(['RETURN_TO_SUPPLIER', 'KEEP_AMOUNT']);
    expect(calls.every(call => call.name === 'manage_supplier_credit' && call.p_tx_id === 50 && call.p_amount === null)).toBe(true);
});

for (const [scenario, options] of [['locked credit', { locked: true }], ['read-only accountant', { permissions: [] }]]) {
    test(scenario + ' disables both actions', async ({ page }) => {
        const row = await openSupplier(page, options);
        for (const button of await row.getByRole('button').all()) await expect(button).toBeDisabled();
        await expect(row.getByRole('button')).toHaveCount(2);
    });
}
