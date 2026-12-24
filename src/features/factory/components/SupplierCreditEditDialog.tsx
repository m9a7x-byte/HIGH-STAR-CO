import React, { useEffect, useRef, useState } from 'react';
import type { FactoryTransaction } from '../../../types';

interface Props {
    transaction: FactoryTransaction;
    busy: boolean;
    error: string;
    onSave: (amount: number, notes: string) => void;
    onCancel: () => void;
}

export function SupplierCreditEditDialog({ transaction, busy, error, onSave, onCancel }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [amount, setAmount] = useState(String(transaction.amount));
    const [notes, setNotes] = useState(transaction.notes || '');
    const committed = Number(transaction.supplierAllocatedAmount || 0) + Number(transaction.supplierRetainedAmount || 0);
    const minimum = Math.max(0.01, Math.round(committed * 100) / 100);
    const fieldClass = 'w-full mt-2 px-4 py-3 border border-gray-300 rounded-xl focus:border-blue-700';

    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        return () => element?.close();
    }, []);

    return (
        <dialog ref={dialog} aria-labelledby="supplier-credit-edit-title"
            className="m-auto w-[min(95vw,30rem)] max-h-[92dvh] rounded-3xl p-6 shadow-xl backdrop:bg-slate-900/60"
            onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
            <h3 id="supplier-credit-edit-title" className="mb-1 text-xl text-[#0e3c63] font-black">تعديل التسوية غير النقدية</h3>
            <p className="text-sm font-bold text-gray-600">{transaction.supplierName} · INV #{String(Number(transaction.id) % 10000).padStart(4, '0')}</p>
            <form className="mt-5 space-y-4" onSubmit={event => {
                event.preventDefault();
                if (!busy) onSave(Number(amount), notes);
            }}>
                <label className="block font-bold">مبلغ التسوية ($)
                    <input className={fieldClass} type="number" dir="ltr" step="0.01" required min={minimum}
                        aria-describedby="supplier-credit-minimum" value={amount} disabled={busy}
                        onChange={event => setAmount(event.target.value)} />
                </label>
                <p id="supplier-credit-minimum" className="text-sm text-gray-600">
                    الحد الأدنى {minimum.toLocaleString()} دولار. يشمل المبالغ الموزعة على الفواتير والمحتفظ بها.
                </p>
                <label className="block font-bold">ملاحظات
                    <textarea className={fieldClass} rows={3} value={notes} disabled={busy}
                        onChange={event => setNotes(event.target.value)} />
                </label>
                {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
                <div className="flex gap-3">
                    <button type="submit" disabled={busy} className="px-5 py-3 bg-[#0e3c63] text-white font-bold rounded-xl">حفظ التعديل</button>
                    <button type="button" disabled={busy} onClick={onCancel} className="px-5 py-3 bg-gray-100 font-bold rounded-xl">إلغاء</button>
                </div>
            </form>
        </dialog>
    );
}
