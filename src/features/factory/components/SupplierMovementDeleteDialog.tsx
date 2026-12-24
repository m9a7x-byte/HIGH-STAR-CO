import React, { useEffect, useRef } from 'react';
import { Banknote, RefreshCcw, Trash2, X } from 'lucide-react';
import type { FactoryTransaction } from '../../../types';
import { getSupplierDebtAmount, getSupplierSettledAmount } from '../../../lib/supplierLedger';
import carbonFibre from '../../../assets/patterns/carbon-fibre.png';

export type DeleteTxMode = 'RETURN_TO_SUPPLIER' | 'KEEP_AMOUNT';

interface Props {
    transaction: FactoryTransaction;
    onConfirm: (mode: DeleteTxMode) => void;
    onCancel: () => void;
    busy: boolean;
    error?: string;
}

export function SupplierMovementDeleteDialog({ transaction, onConfirm, onCancel, busy, error }: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const cancel = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        cancel.current?.focus();
        return () => element?.close();
    }, []);
    const received = Math.max(0, getSupplierSettledAmount(transaction));
    const withdrawal = transaction.category === 'SUPPLIER_WITHDRAWAL';
    const credit = transaction.category === 'SUPPLIER_CREDIT';
    return (
        <dialog ref={dialog} aria-labelledby="supplier-delete-title"
            onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}
            className="fixed inset-0 m-0 h-dvh w-full max-h-none max-w-none bg-transparent backdrop:bg-[#0e3c63]/60 backdrop:backdrop-blur-md flex items-center justify-center p-4 animate-fade-in">
            <div className="max-h-[95dvh] overflow-y-auto bg-white rounded-[2.5rem] w-full max-w-xl shadow-2xl border border-white/30">
                <div className="p-8 bg-gradient-to-br from-slate-900 to-[#0e3c63] text-white relative overflow-hidden">
                    <div className="absolute inset-0 opacity-10" style={{ backgroundImage: `url(${carbonFibre})` }}></div>
                    <div className="relative z-10 flex items-start gap-4">
                        <div className="w-16 h-16 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center shadow-xl">
                            <Trash2 size={30} />
                        </div>
                        <div>
                            <p className="text-[10px] font-black text-blue-100 uppercase tracking-[0.25em] mb-2">إجراء حذف الحركة</p>
                            <h3 id="supplier-delete-title" className="text-2xl font-black">اختيار طريقة الحذف</h3>
                            <p className="text-sm text-blue-100 font-bold mt-2">{transaction.notes || transaction.supplierName || 'حركة مورد'} • INV #{(Number(transaction.id) % 10000).toString().padStart(4, '0')}</p>
                        </div>
                    </div>
                </div>

                <div className="p-8 space-y-5">
                    <div className="grid grid-cols-3 gap-3">
                        <div className="bg-blue-50 border border-blue-100 rounded-2xl p-4">
                            <p className="text-[9px] font-black text-blue-500 uppercase tracking-widest mb-1">قيمة</p>
                            <p className="font-mono font-black text-lg text-[#0e3c63]" dir="ltr">${(transaction.amount || 0).toLocaleString()}</p>
                        </div>
                        <div className="bg-red-50 border border-red-100 rounded-2xl p-4">
                            <p className="text-[9px] font-black text-red-500 uppercase tracking-widest mb-1">الدين</p>
                            <p className="font-mono font-black text-lg text-red-600" dir="ltr">${getSupplierDebtAmount(transaction).toLocaleString()}</p>
                        </div>
                        <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4">
                            <p className="text-[9px] font-black text-emerald-500 uppercase tracking-widest mb-1">الواصل</p>
                            <p className="font-mono font-black text-lg text-emerald-600" dir="ltr">${received.toLocaleString()}</p>
                        </div>
                    </div>

                    {credit && <p className="text-sm font-bold text-gray-700">
                        إلغاء التسوية يعيد مبلغ التوزيع ({Number(transaction.supplierAllocatedAmount || 0).toLocaleString()} دولار) إلى الدين على الفواتير المرتبطة. رصيد الصندوق يبقى كما هو.
                    </p>}
                    {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
                    <div className="space-y-3">
                        {received > 0 && <button disabled={busy}
                            onClick={() => onConfirm('RETURN_TO_SUPPLIER')}
                            className="w-full min-h-16 p-4 rounded-2xl bg-red-600 hover:bg-red-700 text-white shadow-xl shadow-red-100 border-b-4 border-red-800 active:scale-[0.98] transition-all flex items-center justify-between gap-4 text-right"
                        >
                            <span className="flex items-center gap-3">
                                <RefreshCcw size={22} className="shrink-0" />
                                <span>
                                    <span className="block font-black text-sm">حذف مع إرجاع المبلغ للمورد</span>
                                    <span className="block text-[10px] text-red-100 font-bold mt-1">{credit ? 'يُسجّل المبلغ رصيداً غير نقدي متاحاً في حساب المورد' : 'يبقى الواصل رصيداً مستقلاً للمورد'}</span>
                                </span>
                            </span>
                            <span className="font-mono font-black text-lg" dir="ltr">${received.toLocaleString()}</span>
                        </button>}

                        <button disabled={busy}
                            onClick={() => onConfirm('KEEP_AMOUNT')}
                            className="w-full min-h-16 p-4 rounded-2xl bg-white hover:bg-gray-50 text-gray-800 border-2 border-gray-200 active:scale-[0.98] transition-all flex items-center justify-between gap-4 text-right"
                        >
                            <span className="flex items-center gap-3">
                                <Banknote size={22} className="text-emerald-600 shrink-0" />
                                <span>
                                    <span className="block font-black text-sm">{credit ? 'إلغاء التسوية دون إرجاع رصيد' : received > 0 ? 'حذف مع الاحتفاظ بالمبلغ' : 'إلغاء الحركة'}</span>
                                    <span className="block text-[10px] text-gray-400 font-bold mt-1">{withdrawal ? 'يُعكس السحب في حساب المورد' : received > 0 ? 'يُلغى الواصل ولا يبقى رصيداً للمورد' : 'تُلغى الحركة من حساب المورد'}</span>
                                </span>
                            </span>
                            <span className="font-mono font-black text-lg text-emerald-600" dir="ltr">${(withdrawal ? transaction.amount : received).toLocaleString()}</span>
                        </button>

                        <button disabled={busy}
                            ref={cancel} onClick={onCancel}
                            className="w-full h-14 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-500 font-black text-sm transition-all flex items-center justify-center gap-2"
                        >
                            <X size={18} /> إلغاء
                        </button>
                    </div>
                </div>
            </div>
        </dialog>
    );
}
