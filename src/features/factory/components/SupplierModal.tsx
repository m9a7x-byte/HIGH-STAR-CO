import { useTranslation } from 'react-i18next';

import React, { useState } from 'react';
import { Save, UserCheck, DollarSign, Wallet, Box, Globe, FileText, Calculator, ShieldCheck, TrendingDown, Edit3, AlertCircle } from 'lucide-react';
import { Button } from '../../../components/ui';
import { MaterialType, FactoryTransaction, UserRole } from '../../../types';
import { db } from '../../../lib/db';
import { getTodayDateString } from '../../../lib/dateUtils';
import { logisticsDay, logisticsTimestamp } from '../../../lib/logisticsDates';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { ModalHeader, ModernSingleDatePicker, ModalModernSelect, materialLabels, materials } from './SharedFactoryComponents';

interface SupplierModalProps {
    isOpen: boolean;
    onClose: () => void;
    onSuccess: () => void;
    transaction?: FactoryTransaction;
}

export const SupplierModal = ({ isOpen, onClose, onSuccess, transaction }: SupplierModalProps) => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const toast = useToast();

    const isEdit = !!transaction;
    const isAdmin = user?.role === UserRole.ADMIN || user?.role === UserRole.SUPER_ADMIN;
    const canSave = (isAdmin || user?.role === UserRole.SUPERVISOR) &&
        user?.permissions?.includes(isEdit ? 'EDIT_FACTORY_LOG' : 'ADD_FACTORY_SUP') &&
        (!transaction?.isLocked || isAdmin);
    const [busy, setBusy] = useState(false);
    const [date, setDate] = useState(() => transaction ? logisticsDay(transaction.date) : getTodayDateString());
    const [supplierId, setSupplierId] = useState(transaction?.supplierId?.toString() ?? '');
    const [materialType, setMaterialType] = useState<MaterialType>(transaction?.materialType || 'EPS_RAW');
    const [amount, setAmount] = useState(transaction?.amount.toString() ?? '');
    const [country, setCountry] = useState(transaction?.country || '🇹🇷 تركيا');
    const [notes, setNotes] = useState(transaction?.notes || '');
    const suppliers = db.getSuppliers();

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy || !user || !canSave) return;
        const total = Number(amount);
        const paid = isEdit ? (transaction?.paidAmount || 0) : 0; // عند التعديل نحافظ على الدفعات المسجلة
        const selectedSupplier = suppliers.find(s => String(s.id) === supplierId);

        if (!selectedSupplier) { toast.error(t('suppliers.supm_err_sup')); return; }
        if (!Number.isFinite(total) || total <= 0) { toast.error('الرجاء إدخال مبلغ فاتورة صحيح'); return; }
        if (isEdit && paid > total) {
            toast.error('لا يمكن جعل قيمة الفاتورة أقل من الواصل', `الواصل المسجل حالياً هو $${paid.toLocaleString()}`);
            return;
        }

        setBusy(true);
        try {
            const payload = {
                category: 'SUPPLIER' as const,
                date: logisticsTimestamp(date, transaction?.date),
                amount: total,
                supplierId: selectedSupplier.id,
                supplierName: selectedSupplier.name,
                materialType,
                country,
                notes,
                transactionType: 'IN' as const
            };

            if (isEdit && transaction) {
                await db.updateFactoryTransaction(user.id, transaction.id, payload, true, transaction);
                toast.success(t('suppliers.supm_tx_updated'));
            } else {
                await db.addFactoryTransaction(user.id, { ...payload, paidAmount: 0 });
                toast.success(t('suppliers.supm_tx_added'));
            }
            onSuccess();
        } catch (err: any) { toast.error(err.message || t('suppliers.supm_err_save')); }
        finally { setBusy(false); }
    };


    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-[#0e3c63]/40 backdrop-blur-md z-[200] flex items-center justify-center p-4 !mt-0">
            <form onSubmit={handleSubmit} className="bg-white rounded-[2.5rem] w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in border border-white/20 flex flex-col max-h-[95vh]">
                <ModalHeader title={isEdit ? t('suppliers.supm_edit_title') : t('suppliers.supm_add_title')} subtitle={t('suppliers.supm_subtitle')} onClose={onClose} busy={busy} />

                <div className="p-8 space-y-6 overflow-y-auto custom-scrollbar flex-1 bg-gray-50/30">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <ModalModernSelect label={t('suppliers.supm_select')} value={supplierId} options={suppliers.map(s => ({ value: s.id.toString(), label: s.name }))} onChange={setSupplierId} icon={UserCheck} disabled={busy || (transaction?.supplierId != null && (transaction.paidAmount ?? 0) > 0)} />
                        <ModernSingleDatePicker label={t('suppliers.supm_date')} value={date} onChange={setDate} />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <ModalModernSelect label={t('suppliers.supm_material')} value={materialType} options={materials.map(m => ({ value: m, label: materialLabels[m] ? t(materialLabels[m]) : m }))} onChange={setMaterialType} icon={Box} />
                        <ModalModernSelect label={t('suppliers.supm_origin')} value={country} options={[{ value: '🇮🇶 العراق', label: t('factory_modals.iraq') }, { value: '🇹🇷 تركيا', label: t('factory_modals.turkey') }, { value: '🇮🇷 ايران', label: t('factory_modals.iran') }]} onChange={setCountry} icon={Globe} />
                    </div>

                    <div className="bg-white p-6 rounded-[2.5rem] border border-blue-100 shadow-md space-y-6">
                        <div className="grid grid-cols-1 gap-6">
                            <div className="space-y-2">
                                <label className="block text-xs font-black text-gray-400 uppercase tracking-widest mr-1">{t('suppliers.supm_total')}</label>
                                <input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} className="w-full h-[60px] bg-gray-50 border-2 border-gray-100 rounded-2xl px-5 font-black text-gray-800 focus:border-[#0e3c63] outline-none" placeholder="0" required />
                            </div>
                        </div>
                        <div className="p-4 bg-blue-50 rounded-2xl border border-blue-100 flex items-center gap-3">
                            <AlertCircle size={16} className="text-blue-500 shrink-0" />
                            <span className="text-xs font-bold text-blue-700">المبلغ الكامل سينزل كدين على رصيد المورد. يمكنك التسديد من صفحة المورد.</span>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <label className="block text-xs font-black text-gray-400 uppercase tracking-widest mr-1">{t('suppliers.supm_notes')}</label>
                        <textarea value={notes} onChange={e => setNotes(e.target.value)} className="w-full p-5 bg-white border-2 border-gray-100 rounded-2xl font-bold text-gray-700 focus:border-[#0e3c63] outline-none min-h-[100px]" placeholder={t('suppliers.supm_notes_ph')} />
                    </div>
                </div>

                <div className="p-8 border-t bg-white flex gap-4 shrink-0 shadow-[0_-10px_30px_-15px_rgba(0,0,0,0.05)]">
                    <Button type="submit" disabled={busy || !canSave} className="flex-1 h-16 bg-[#0e3c63] text-white text-lg font-black rounded-2xl shadow-xl hover:bg-[#1a4d7a] transition-all">
                        {isEdit ? <Edit3 size={20} /> : <Save size={20} />} {isEdit ? t('suppliers.supm_save_edit') : t('suppliers.supm_save_new')}
                    </Button>
                    <Button type="button" disabled={busy} onClick={onClose} variant="secondary" className="px-10 h-16 rounded-2xl font-bold">إلغاء</Button>
                </div>
            </form>
        </div>
    );
};
