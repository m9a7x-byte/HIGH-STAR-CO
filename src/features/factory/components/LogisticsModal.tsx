import { useTranslation } from 'react-i18next';


import React, { useState } from 'react';
import { Save, Truck, MapPin, Globe, ShoppingCart, Weight, Box, ShieldCheck, AlertCircle, X, UserCheck, DollarSign, Wallet, Calculator, TrendingDown, User, Edit3, Map, Lock, Users } from 'lucide-react';
import { Button } from '../../../components/ui';
import { FactoryCategory, MaterialType, UserRole, FactoryTransaction } from '../../../types';
import { db } from '../../../lib/db';
import { useAuth } from '../../../context/AuthContext';
import { useToast } from '../../../context/ToastContext';
import { ModalHeader, ModernSingleDatePicker, ModalModernSelect, materialLabels, materials } from './SharedFactoryComponents';
import { getTodayDateString } from '../../../lib/dateUtils';
import { logisticsDay, logisticsTimestamp } from '../../../lib/logisticsDates';

interface LogisticsModalProps {
    isOpen: boolean;
    onClose: () => void;
    category: FactoryCategory;
    onSuccess: () => void;
    transaction?: FactoryTransaction;
}

export const LogisticsModal = ({ isOpen, onClose, category, onSuccess, transaction }: LogisticsModalProps) => {
    const { t } = useTranslation();
    const { user } = useAuth();
    const toast = useToast();

    const isEdit = !!transaction;
    const isAdmin = user?.role === UserRole.ADMIN || user?.role === UserRole.SUPER_ADMIN;
    const canSave = (isAdmin || user?.role === UserRole.SUPERVISOR) &&
        user?.permissions?.includes(isEdit ? 'EDIT_FACTORY_LOG' : 'ADD_FACTORY_LOG') &&
        (!transaction?.isLocked || isAdmin);
    const [busy, setBusy] = useState(false);
    const [date, setDate] = useState(() => transaction ? logisticsDay(transaction.date) : getTodayDateString());
    const [amount, setAmount] = useState(transaction?.amount.toString() ?? '');
    const [notes, setNotes] = useState(transaction?.notes ?? '');
    const [materialType, setMaterialType] = useState<MaterialType>(transaction?.materialType ?? 'EPS_RAW');
    const [source, setSource] = useState(transaction?.source || '🇮🇶 العراق');
    const suppliers = db.getSuppliers();
    const [supplierId, setSupplierId] = useState(() => {
        if (transaction?.supplierId != null) return String(transaction.supplierId);
        const legacyName = transaction?.brokerName || transaction?.supplierName;
        const matches = suppliers.filter(s => s.name === legacyName);
        return matches.length === 1 ? String(matches[0].id) : '';
    });
    const [agentId, setAgentId] = useState(transaction?.agentId?.toString() ?? '');
    const [province, setProvince] = useState(transaction?.province ?? '');

    const isOutbound = category === 'TRANSPORT_OUT';
    const provinceDisplay = (val: string) => {
        const key = 'provinces.' + val;
        const translated = t(key);
        return translated !== key ? translated : val;
    };
    const isCustoms = category === 'CUSTOMS';
    const isInbound = category === 'TRANSPORT_IN' || category === 'SUPPLIER';

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy || !user || !canSave) return;
        const totalValue = Number(amount);
        // الشحنات الصادرة والواردة: تسدد فوراً من القاصة مباشرة
        // الكمرك فقط: paidAmount = 0 (المبلغ ينزل كدين على المورد/المخلص)
        const paid = isEdit ? (transaction?.paidAmount || 0) : (isCustoms ? 0 : totalValue);

        if (!Number.isFinite(totalValue) || totalValue <= 0) { toast.error('الرجاء إدخال مبلغ فاتورة صحيح'); return; }
        if (isEdit && paid > totalValue) {
            toast.error('لا يمكن جعل قيمة الفاتورة أقل من الواصل', `الواصل المسجل حالياً هو $${paid.toLocaleString()}`);
            return;
        }

        const selectedSupplier = isOutbound ? undefined : suppliers.find(s => String(s.id) === supplierId);
        if (!isOutbound && !selectedSupplier) { toast.error(t('suppliers.supm_err_sup')); return; }
        if (isOutbound && !agentId) { toast.error(t('batch4.k331')); return; }

        setBusy(true);
        try {
            const payload = {
                category,
                date: logisticsTimestamp(date, transaction?.date),
                amount: totalValue,
                notes,
                materialType: !isOutbound ? materialType : undefined,
                transactionType: isInbound ? 'IN' : 'OUT',
                source: isOutbound ? province : source,
                supplierId: selectedSupplier?.id,
                supplierName: selectedSupplier?.name,
                agentId: agentId || undefined,
                province: isOutbound ? province : undefined,
                brokerName: isCustoms ? selectedSupplier?.name : undefined, // يتم تخزين اسم المورد في حقل المخلص
            };

            if (isEdit && transaction) {
                await db.updateFactoryTransaction(user.id, transaction.id, payload, true, transaction);
                toast.success(t('batch4.k643'));
            } else {
                await db.addFactoryTransaction(user.id, { ...payload, paidAmount: paid });
                toast.success(t('batch4.k644'));
            }
            onSuccess();
        } catch (err: any) { toast.error(err.message || t('logistics.logm_err_save')); }
        finally { setBusy(false); }
    };

    if (!isOpen) return null;

    const modalTitle = isEdit ? t('logistics.logm_edit') : (isCustoms ? t('logistics.logm_customs') : isInbound ? t('logistics.logm_inbound') : t('logistics.logm_outbound'));

    return (
        <div className="fixed inset-0 bg-[#0e3c63]/40 backdrop-blur-md z-[200] flex items-center justify-center p-4 !mt-0">
            <form onSubmit={handleSubmit} className="bg-white rounded-[2.5rem] w-full max-w-2xl shadow-2xl overflow-hidden animate-fade-in border border-white/20 flex flex-col max-h-[95vh]">
                <ModalHeader title={modalTitle} subtitle={t('logistics.logm_subtitle')} busy={busy} onClose={onClose} />

                <div className="p-8 space-y-6 overflow-y-auto custom-scrollbar flex-1 bg-gray-50/30">

                    {isOutbound ? (
                        <div className="flex flex-col gap-6 animate-fade-in">
                            <div className="w-full">
                                <ModernSingleDatePicker label={t('batch4.k273')} value={date} onChange={setDate} />
                            </div>

                            <div className="w-full">
                                <ModalModernSelect
                                    label={t('batch4.k645')}
                                    value={agentId}
                                    options={db.users.filter(u => u.role === UserRole.AGENT).map(u => ({ value: u.id.toString(), label: u.fullName }))}
                                    onChange={id => {
                                        setAgentId(id);
                                        setProvince(db.users.find(u => String(u.id) === id)?.province ?? '');
                                    }}
                                    icon={User}
                                />
                            </div>

                            <div className="space-y-2">
                                <label className="block text-xs font-black text-gray-400 mr-1 uppercase tracking-widest">{t('batch4.k646')}</label>
                                <div className={`w-full h-[60px] flex items-center px-5 bg-white border-2 rounded-2xl transition-all font-black text-gray-800 shadow-sm ${province ? 'border-emerald-100 bg-emerald-50/20' : 'border-gray-100 opacity-60'}`}>
                                    <MapPin size={20} className={`ml-3 ${province ? 'text-emerald-500' : 'text-gray-300'}`} />
                                    {province ? provinceDisplay(province) : t('logistics.logm_province_wait')}
                                </div>
                            </div>

                            <div className="space-y-2">
                                <label className="block text-xs font-black text-gray-400 mr-1 uppercase tracking-widest">{t('batch4.k647')}</label>
                                <div className="relative">
                                    <input
                                        type="number"
                                        step="0.01"
                                        value={amount}
                                        onChange={e => setAmount(e.target.value)}
                                        className="w-full h-[60px] bg-white border-2 border-gray-100 rounded-2xl px-5 font-black text-gray-800 focus:border-[#0e3c63] outline-none shadow-sm transition-all"
                                        placeholder="0"
                                        required
                                    />
                                    <DollarSign size={18} className="absolute left-5 top-1/2 -translate-y-1/2 text-[#0e3c63]" />
                                </div>
                            </div>

                            <div className="space-y-2">
                                <label className="block text-xs font-black text-gray-400 mr-1 uppercase tracking-widest">{t('batch4.k648')}</label>
                                <textarea
                                    value={notes}
                                    onChange={e => setNotes(e.target.value)}
                                    className="w-full p-5 bg-white border-2 border-gray-100 rounded-2xl font-bold outline-none focus:border-[#0e3c63] shadow-sm min-h-[120px]"
                                    placeholder={t('batch4.k649')}
                                />
                            </div>
                        </div>
                    ) : (
                        <>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <ModernSingleDatePicker label={t('batch4.k273')} value={date} onChange={setDate} />
                                <ModalModernSelect
                                    label={isCustoms ? t('logistics.logm_broker') : t('logistics.logm_select_sup')}
                                    value={supplierId}
                                    options={suppliers.map(s => ({ value: s.id.toString(), label: s.name }))}
                                    onChange={setSupplierId}
                                    disabled={busy || (transaction?.supplierId != null && (transaction.paidAmount ?? 0) > 0)}
                                    icon={isCustoms ? Users : UserCheck}
                                />
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <ModalModernSelect label={t('batch4.k628')} value={materialType} options={materials.map(m => ({ value: m, label: materialLabels[m] ? t(materialLabels[m]) : m }))} onChange={setMaterialType} icon={Box} />
                                <ModalModernSelect label={t('batch4.k650')} value={source} options={[{ value: '🇮🇶 العراق', label: t('batch4.k651') }, { value: '🇹🇷 تركيا', label: t('batch4.k652') }, { value: '🇮🇷 ايران', label: t('batch4.k653') }]} onChange={setSource} icon={Globe} />
                            </div>

                            <div className="bg-white p-6 rounded-[2.5rem] border border-blue-100 shadow-md space-y-6">
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <div className="space-y-2">
                                        <label className="block text-xs font-black text-gray-400 mr-1 uppercase">{t('batch4.k654')}</label>
                                        <div className="relative">
                                            <input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} className="w-full h-[60px] bg-gray-50 border-2 border-gray-100 rounded-2xl px-5 font-black text-gray-800 focus:border-[#0e3c63] outline-none shadow-inner" placeholder="0" required />
                                            <DollarSign size={18} className="absolute left-5 top-1/2 -translate-y-1/2 text-[#0e3c63]" />
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <div className="space-y-2">
                                <label className="block text-xs font-black text-gray-400 mr-1 uppercase">{t('batch4.k648')}</label>
                                <textarea value={notes} onChange={e => setNotes(e.target.value)} className="w-full p-5 bg-white border-2 border-gray-100 rounded-2xl font-bold outline-none focus:border-[#0e3c63]" placeholder={t('batch4.k657')} />
                            </div>
                        </>
                    )}
                </div>

                <div className="p-8 border-t bg-white flex gap-4 shadow-[0_-10px_30px_-15px_rgba(0,0,0,0.05)]">
                    <Button type="submit" disabled={busy || !canSave} className={`flex-1 h-16 bg-[#0e3c63] text-white text-lg font-black rounded-2xl shadow-xl hover:bg-[#1a4d7a]`}>
                        {isEdit ? <Edit3 size={20} /> : <Save size={20} />} {isEdit ? t('logistics.logm_save_edit') : t('logistics.logm_confirm')}
                    </Button>
                    <button type="button" disabled={busy} onClick={onClose} className="px-10 h-16 rounded-2xl font-bold text-gray-500 border border-gray-200 hover:bg-gray-50 transition-colors">{t('batch4.k156')}</button>
                </div>
            </form>
        </div>
    );
};
