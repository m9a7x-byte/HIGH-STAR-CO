import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getSupplierDebtAmount, getSupplierInvoiceCashPayments, getSupplierNetAmount,
    getSupplierSettledAmount, isSupplierLedgerMovement
} from '../src/lib/supplierLedger.ts';

test('the amount shown for the unallocated advance is its receipt value', () => {
    const advance = { category: 'SUPPLIER_PAYMENT', amount: 2561, paidAmount: 0, notes: 'تسديد مورد موحد $2,561 | توزيع دين: $0' };
    assert.equal(getSupplierSettledAmount(advance), 2561);
    assert.equal(getSupplierNetAmount(advance), 2561);
    assert.equal(getSupplierDebtAmount(advance), 0);
});

test('older fractional allocations exclude user notes, and structured amounts take precedence', () => {
    const receipt = { category: 'SUPPLIER_PAYMENT', amount: 110.50, notes: 'تسديد مورد موحد $110.50 | توزيع دين: $100.25 | ملاحظة: توزيع دين: $9' };
    assert.equal(getSupplierNetAmount(receipt), 10.25);
    assert.equal(getSupplierNetAmount({ ...receipt, supplierAllocatedAmount: 10, supplierRetainedAmount: 80 }), 20.50);
    assert.equal(getSupplierNetAmount({ ...receipt, notes: 'ملاحظة: توزيع دين: $10' }), 110.50);
});

test('removing a settled invoice releases noncash supplier credit for the next purchase', () => {
    const credit = { category: 'SUPPLIER_CREDIT', supplierId: 1, amount: 1500, supplierAllocatedAmount: 1000 };
    const invoice = {
        category: 'CUSTOMS', supplierId: 1, amount: 1000, paidAmount: 1000,
        paymentHistory: [{ supplierPaymentId: '7', amount: 1000, notes: 'تسديد موحد' }]
    };
    const purchase = { category: 'SUPPLIER', supplierId: 1, amount: 1750, paidAmount: 0 };
    assert.equal(isSupplierLedgerMovement(credit), true);
    assert.equal(getSupplierSettledAmount(credit), 1500);
    assert.deepEqual(getSupplierInvoiceCashPayments(invoice), []);
    assert.equal(getSupplierNetAmount(invoice) + getSupplierNetAmount(credit), 500);
    const released = { ...credit, supplierAllocatedAmount: 0 };
    assert.equal(getSupplierNetAmount(released), 1500);
    assert.equal(getSupplierNetAmount(released) + getSupplierNetAmount(purchase), -250);
    assert.equal(getSupplierNetAmount({ ...released, supplierRetainedAmount: 1000 }), 500);
});

test('inbound invoice payments remain dated and the safe counts distributed cash only through its receipt', () => {
    const invoice = {
        category: 'TRANSPORT_IN', supplierId: 8, amount: 300, paidAmount: 150,
        date: '2026-01-01', withdrawnBy: 'A',
        paymentHistory: [
            { id: 1, amount: 40, date: '2026-02-04', addedBy: 'B' },
            { id: 2, amount: 100, date: '2026-03-01', notes: 'تسديد موحد' }
        ]
    };
    assert.equal(isSupplierLedgerMovement(invoice), true);
    assert.equal(isSupplierLedgerMovement({ ...invoice, supplierId: null }), false);
    assert.equal(getSupplierDebtAmount(invoice), 150);
    assert.deepEqual(getSupplierInvoiceCashPayments(invoice).map(p => [p.date, p.amount]), [
        ['2026-02-04', 40], ['2026-01-01', 10]
    ]);
});
