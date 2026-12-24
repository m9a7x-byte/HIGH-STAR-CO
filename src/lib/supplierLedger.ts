import type { FactoryPaymentLog, FactoryTransaction } from '../types';

export const getSupplierMovementSnapshot = (tx: FactoryTransaction) => ({
    category: tx.category, amount: tx.amount, paid: tx.paidAmount ?? 0,
    history: tx.paymentHistory ?? [], notes: tx.notes ?? '', allocated: tx.supplierAllocatedAmount ?? null,
    retained: tx.supplierRetainedAmount ?? 0, locked: tx.isLocked ?? false
});

const invoiceCategories = ['SUPPLIER', 'CUSTOMS', 'TRANSPORT_IN'];
export const isSupplierDebtInvoice = (tx: FactoryTransaction) => invoiceCategories.includes(tx.category);
export const isSupplierAccountMovement = (tx: FactoryTransaction) =>
    ['SUPPLIER_PAYMENT', 'SUPPLIER_CREDIT', 'SUPPLIER_DEPOSIT', 'SUPPLIER_WITHDRAWAL'].includes(tx.category);
export const isSupplierLedgerMovement = (tx: FactoryTransaction) =>
    tx.supplierId != null && (isSupplierDebtInvoice(tx) || isSupplierAccountMovement(tx));

export const isUnifiedSupplierPaymentLog = (log: FactoryPaymentLog) =>
    log.supplierPaymentId != null || log.notes?.trim() === 'تسديد موحد';

export function getUnifiedSupplierDebtAllocation(tx: FactoryTransaction) {
    if (tx.category === 'SUPPLIER_CREDIT') return Number(tx.supplierAllocatedAmount ?? 0);
    if (tx.category !== 'SUPPLIER_PAYMENT') return 0;
    if (tx.supplierAllocatedAmount != null) return Number(tx.supplierAllocatedAmount);
    const description = (tx.notes || '').split(' | ملاحظة:')[0];
    if (!description.startsWith('تسديد مورد موحد')) return 0;
    const match = description.match(/توزيع دين:\s*\$?([\d,]+(?:\.\d+)?)/);
    return match ? Number(match[1].replace(/,/g, '')) : 0;
}

export const getSupplierBilledDebtAmount = (tx: FactoryTransaction) => isSupplierDebtInvoice(tx) ? Number(tx.amount) : 0;
export const getSupplierDebtAmount = (tx: FactoryTransaction) => isSupplierDebtInvoice(tx)
    ? Math.max(0, Number(tx.amount) - Number(tx.paidAmount || 0)) : 0;

export function getSupplierSettledAmount(tx: FactoryTransaction) {
    if (isSupplierDebtInvoice(tx)) return Number(tx.paidAmount || 0);
    if (tx.category === 'SUPPLIER_WITHDRAWAL') return -Number(tx.amount);
    if (tx.category === 'SUPPLIER_PAYMENT' || tx.category === 'SUPPLIER_CREDIT') {
        return Number(tx.amount) - Number(tx.supplierRetainedAmount || 0);
    }
    return tx.category === 'SUPPLIER_DEPOSIT' ? Number(tx.amount) : 0;
}

export function getSupplierStandaloneInvoicePaidAmount(tx: FactoryTransaction) {
    if (!isSupplierDebtInvoice(tx)) return 0;
    const allocated = (tx.paymentHistory || []).filter(isUnifiedSupplierPaymentLog)
        .reduce((total, log) => total + Number(log.amount), 0);
    return Math.max(0, Number(tx.paidAmount || 0) - allocated);
}

export function getSupplierNetAmount(tx: FactoryTransaction) {
    if (isSupplierDebtInvoice(tx)) return -getSupplierDebtAmount(tx);
    return getSupplierSettledAmount(tx) - getUnifiedSupplierDebtAllocation(tx);
}

// Older invoices can record a paid total without a complete itemized history.
export function getSupplierInvoiceCashPayments(tx: FactoryTransaction) {
    const directLogs = (tx.paymentHistory || []).filter(log => !isUnifiedSupplierPaymentLog(log));
    const logged = directLogs.reduce((sum, log) => sum + Number(log.amount), 0);
    const unitemized = Math.round((getSupplierStandaloneInvoicePaidAmount(tx) - logged) * 100) / 100;
    if (unitemized <= 0) return directLogs;
    return [...directLogs, { id: 'unitemized', amount: unitemized, date: tx.date, addedBy: tx.withdrawnBy }];
}
