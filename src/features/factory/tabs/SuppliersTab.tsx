import React, { useState, useMemo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Users, Plus, Search, MapPin, Phone, ExternalLink, History as HistoryIcon, AlertCircle, TrendingDown, Wallet, ArrowLeft, Box, ShieldCheck, Trash2, Edit3, Trash, AlertOctagon, XCircle, ArrowUpRight } from 'lucide-react';
import { logisticsDay } from '../../../lib/logisticsDates';
import { formatDate } from '../../../lib/dateUtils';
import { Card, Badge, Button, Input, DateRangePicker } from '../../../components/ui';
import { PhoneInput } from '../../../components/ui/PhoneInput';

import { SupplierMovementDeleteDialog, type DeleteTxMode } from '../components/SupplierMovementDeleteDialog';
import { SupplierCreditEditDialog } from '../components/SupplierCreditEditDialog';
import { isSupplierLedgerMovement, isSupplierDebtInvoice, isSupplierAccountMovement, getSupplierStandaloneInvoicePaidAmount,
    getSupplierBilledDebtAmount, getSupplierDebtAmount, getSupplierSettledAmount, getSupplierNetAmount } from '../../../lib/supplierLedger';
import type { PermissionKey } from '../../../lib/permissions';
import { db } from '../../../lib/db';
import { Supplier, FactoryTransaction, UserRole } from '../../../types';
import { materialLabels } from '../components/SharedFactoryComponents';
import { useToast } from '../../../context/ToastContext';
import { useAuth } from '../../../context/AuthContext';
import carbonFibre from '../../../assets/patterns/carbon-fibre.png';

interface SuppliersTabProps {
    refreshTrigger: number;
    onOpenModal: (category: any, metadata?: any) => void;
}

const formatSignedMoney = (value: number) => `${value < 0 ? '-' : value > 0 ? '+' : ''}$${Math.abs(value).toLocaleString()}`;

export const SuppliersTab = ({ refreshTrigger, onOpenModal }: SuppliersTabProps) => {
    const { t: translate } = useTranslation();
    const { user } = useAuth();
    const toast = useToast();
    const isAdmin = user?.role === UserRole.ADMIN || user?.role === UserRole.SUPER_ADMIN;
    const hasPerm = (key: PermissionKey) => (isAdmin || user?.role === UserRole.SUPERVISOR) && user?.permissions?.includes(key);
    const [searchTerm, setSearchTerm] = useState('');
    const [showAddModal, setShowAddModal] = useState(false);
    const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
    const [viewingSupplierId, setViewingSupplierId] = useState<Supplier['id'] | null>(null);
    const [statusFilter, setStatusFilter] = useState<'ALL' | 'PAID' | 'DEBT'>('ALL');
    const [supplierBalanceFilter, setSupplierBalanceFilter] = useState<'ALL' | 'DEBT' | 'CREDIT'>('ALL');
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');

    // مفتاح محلي لإجبار الواجهة على التحديث عند تغيير البيانات
    const [localRefresh, setLocalRefresh] = useState(0);
    const forceUpdate = () => setLocalRefresh(prev => prev + 1);

    // الاشتراك في تغييرات قاعدة البيانات لضمان المزامنة اللحظية
    useEffect(() => {
        const unsubscribe = db.subscribe(forceUpdate);
        return () => unsubscribe();
    }, []);

    // حالات نافذة الحذف الآمن
    const [deleteModal, setDeleteModal] = useState<{ isOpen: boolean, supplier: Supplier | null }>({
        isOpen: false,
        supplier: null
    });

    // حالات نافذة العمليات المالية (تسديد ذكي / سحب)
    const [balanceModal, setBalanceModal] = useState<{ isOpen: boolean, type: 'PAYMENT' | 'WITHDRAWAL' }>({ isOpen: false, type: 'PAYMENT' });
    const [balanceAmount, setBalanceAmount] = useState('');
    const [balanceNote, setBalanceNote] = useState('');
    const [busy, setBusy] = useState(false);
    const pending = React.useRef(false);
    const paymentRequest = React.useRef('');
    const beginWrite = () => {
        if (pending.current) return false;
        pending.current = true;
        setBusy(true);
        return true;
    };
    const endWrite = () => { pending.current = false; setBusy(false); };
    const [deleteTxModal, setDeleteTxModal] = useState<FactoryTransaction | null>(null);
    const [editCredit, setEditCredit] = useState<FactoryTransaction | null>(null);
    const [movementError, setMovementError] = useState('');

    const suppliers = useMemo(() => db.getSuppliers(), [refreshTrigger, localRefresh]);

    const viewingSupplier = suppliers.find(s => String(s.id) === String(viewingSupplierId));

    // حساب الرصيد الحقيقي لكل مورد من الحركات المالية
    const supplierBalances = useMemo(() => {
        const balances: Record<string, number> = {};
        for (const tx of db.getFactoryTransactions()) {
            if (!isSupplierLedgerMovement(tx)) continue;
            const sid = String(tx.supplierId);
            balances[sid] = Math.round(((balances[sid] || 0) + getSupplierNetAmount(tx)) * 100) / 100;
        }
        return balances;
    }, [suppliers, refreshTrigger, localRefresh]);

    const supplierStats = useMemo(() => {
        let totalDebt = 0;
        let totalCredit = 0;
        let debtCount = 0;
        let creditCount = 0;

        suppliers.forEach(supplier => {
            const balance = supplierBalances[String(supplier.id)] || 0;
            if (balance < 0) {
                totalDebt += Math.abs(balance);
                debtCount++;
            } else if (balance > 0) {
                totalCredit += balance;
                creditCount++;
            }
        });

        return {
            totalDebt,
            totalCredit,
            debtCount,
            creditCount,
            total: suppliers.length
        };
    }, [supplierBalances, suppliers.length]);

    const filteredSuppliers = useMemo(() => {
        return suppliers.filter(s => {
            const balance = supplierBalances[String(s.id)] || 0;
            const matchesSearch =
                s.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                (s.phone && s.phone.includes(searchTerm));
            const matchesBalance =
                supplierBalanceFilter === 'ALL' ||
                (supplierBalanceFilter === 'DEBT' ? balance < 0 : balance > 0);

            return matchesSearch && matchesBalance;
        });
    }, [suppliers, searchTerm, supplierBalances, supplierBalanceFilter]);

    const isDateInRange = (date: string) => {
        if (!fromDate && !toDate) return true;
        const day = logisticsDay(date);
        return (!fromDate || day >= fromDate) && (!toDate || day <= toDate);
    };

    const supplierDateFilteredTxs = useMemo(() => {
        if (!viewingSupplier) return [];
        return db.getFactoryTransactions().filter(t =>
            String(t.supplierId) === String(viewingSupplier.id) &&
            isSupplierLedgerMovement(t) &&
            isDateInRange(t.date)
        );
    }, [viewingSupplier, refreshTrigger, localRefresh, fromDate, toDate]);

    const supplierSummary = useMemo(() => {
        const paidMovements = supplierDateFilteredTxs.filter(t => (isSupplierAccountMovement(t) && getSupplierSettledAmount(t) !== 0) || getSupplierStandaloneInvoicePaidAmount(t) > 0);
        const debtMovements = supplierDateFilteredTxs.filter(t => getSupplierBilledDebtAmount(t) > 0);
        const paid = paidMovements.reduce((sum, t) => sum + (isSupplierAccountMovement(t) ? getSupplierSettledAmount(t) : getSupplierStandaloneInvoicePaidAmount(t)), 0);
        const debt = debtMovements.reduce((sum, t) => sum + getSupplierBilledDebtAmount(t), 0);
        const net = fromDate || toDate
            ? Math.round((paid - debt) * 100) / 100
            : supplierBalances[String(viewingSupplier?.id)] || 0;

        return {
            paid,
            debt,
            net,
            paidCount: paidMovements.length,
            debtCount: debtMovements.length,
            totalCount: supplierDateFilteredTxs.length
        };
    }, [supplierDateFilteredTxs, supplierBalances, viewingSupplier?.id, fromDate, toDate]);

    const supplierTxs = useMemo(() => {
        let txs = supplierDateFilteredTxs;
        if (statusFilter === 'PAID') txs = txs.filter(t => (isSupplierAccountMovement(t) && getSupplierSettledAmount(t) !== 0) || getSupplierStandaloneInvoicePaidAmount(t) > 0);
        if (statusFilter === 'DEBT') txs = txs.filter(t => getSupplierBilledDebtAmount(t) > 0);
        return txs;
    }, [supplierDateFilteredTxs, statusFilter]);

    const netCardTheme = useMemo(() => {
        if (supplierSummary.net < 0) {
            return {
                active: 'bg-red-600 text-white border-red-600 shadow-xl',
                idle: 'bg-red-50 border-red-100 hover:border-red-300 text-red-700',
                labelActive: 'text-red-100',
                labelIdle: 'text-red-700',
                subActive: 'text-red-100',
                subIdle: 'text-red-500'
            };
        }
        if (supplierSummary.net > 0) {
            return {
                active: 'bg-emerald-600 text-white border-emerald-600 shadow-xl',
                idle: 'bg-emerald-50 border-emerald-100 hover:border-emerald-300 text-emerald-700',
                labelActive: 'text-emerald-100',
                labelIdle: 'text-emerald-700',
                subActive: 'text-emerald-100',
                subIdle: 'text-emerald-500'
            };
        }
        return {
            active: 'bg-[#0e3c63] text-white border-[#0e3c63] shadow-xl',
            idle: 'bg-indigo-50 border-indigo-100 hover:border-indigo-300 text-[#0e3c63]',
            labelActive: 'text-indigo-100',
            labelIdle: 'text-indigo-700',
            subActive: 'text-indigo-100',
            subIdle: 'text-indigo-500'
        };
    }, [supplierSummary.net]);

    const getMaterialDisplay = (tx: FactoryTransaction) => {
        if (tx.category === 'SUPPLIER_CREDIT') return tx.notes || 'تسوية حساب المورد';
        if (tx.category === 'SUPPLIER_PAYMENT') return tx.notes || 'تسديد مورد';
        if (tx.category === 'SUPPLIER_DEPOSIT') return tx.notes || 'إيداع رصيد مورد';
        if (tx.category === 'SUPPLIER_WITHDRAWAL') return tx.notes || 'سحب رصيد مورد';
        if (tx.category === 'CUSTOMS') return tx.notes || 'رسوم كمرك';
        if (tx.category === 'TRANSPORT_IN' && !tx.materialType) return tx.notes || 'شحنة واردة';
        if (tx.materialType && materialLabels[tx.materialType]) return translate(materialLabels[tx.materialType]);
        return tx.materialType || 'مواد أولية';
    };

    const getMovementUser = (tx: FactoryTransaction) => {
        const latestPayment = tx.paymentHistory?.slice().sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())[0];

        if (statusFilter === 'PAID' && latestPayment) {
            return { name: latestPayment.addedBy, label: 'آخر تسديد' };
        }

        if (isSupplierAccountMovement(tx)) {
            return { name: tx.withdrawnBy || 'نظام المصنع', label: 'منفذ الحركة' };
        }

        return {
            name: tx.withdrawnBy || latestPayment?.addedBy || 'نظام المصنع',
            label: latestPayment ? `آخر تسديد: ${latestPayment.addedBy}` : 'منشئ الفاتورة'
        };
    };

    const handleSaveSupplier = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const fields = { name: String(fd.get('name') || '').trim(), phone: String(fd.get('phone') || ''), address: String(fd.get('address') || '').trim() };
        if (!fields.name) { toast.error('أدخل اسم المورد'); return; }
        if (!user || !beginWrite()) return;
        try {
            if (editingSupplier) await db.updateSupplier(user.id, editingSupplier.id, fields);
            else await db.addSupplier(user.id, fields);
            toast.success(editingSupplier ? 'تم تحديث بيانات المورد بنجاح' : 'تمت إضافة المورد الجديد بنجاح');
            setEditingSupplier(null);
            setShowAddModal(false);
        } catch (err: any) {
            toast.error('تعذر حفظ المورد', err.message);
        } finally { endWrite(); }
    };

    const handleOpenDelete = (e: React.MouseEvent, supplier: Supplier) => {
        e.stopPropagation();
        setDeleteModal({ isOpen: true, supplier });
    };

    const executeDelete = async () => {
        if (!deleteModal.supplier || !user || !beginWrite()) return;
        try {
            const supplierIdToDelete = deleteModal.supplier.id;
            await db.deleteSupplier(user.id, supplierIdToDelete);
            toast.success('تم حذف المورد نهائياً من سجلات المصنع');

            // تحديث الحالات المحلية فوراً
            if (viewingSupplier?.id === supplierIdToDelete) {
                setViewingSupplierId(null);
            }

            setDeleteModal({ isOpen: false, supplier: null });
            forceUpdate();
        } catch (err: any) {
            toast.error('فشل الحذف', err.message);
        } finally { endWrite(); }
    };

    const handleBalanceAction = async () => {
        if (!viewingSupplier || !balanceAmount) return;
        const amt = Number(balanceAmount);
        if (!Number.isFinite(amt) || amt <= 0 || Number(amt.toFixed(2)) !== amt) { toast.error('الرجاء إدخال مبلغ صحيح'); return; }
        if (!user || !beginWrite()) return;
        try {
            const result = await db.settleSupplierPayment(user.id, viewingSupplier.id, amt, balanceNote, paymentRequest.current, balanceModal.type);
            if (balanceModal.type === 'PAYMENT') {
                if (result.paid > 0 && result.remainder > 0) {
                    toast.success('تم التسديد وإضافة الرصيد', `تم تسديد $${result.paid.toLocaleString()} وإضافة $${result.remainder.toLocaleString()} للحساب`);
                } else if (result.paid > 0) {
                    toast.success('تم دفع الدين على أقدم الفواتير', `تم توزيع المبلغ على ${result.invoices} فاتورة`);
                } else {
                    toast.success('تمت إضافة الرصيد للحساب', `تمت إضافة $${result.remainder.toLocaleString()}`);
                }
                setStatusFilter('PAID');
            } else {
                toast.success('تم السحب بنجاح');
                setStatusFilter('ALL');
            }
            setBalanceModal({ isOpen: false, type: 'PAYMENT' });
            setBalanceAmount(''); setBalanceNote('');
            forceUpdate();
        } catch (err: any) { toast.error('تعذر تنفيذ العملية', err.message); } finally { endWrite(); }
    };

    const handleOpenDeleteTx = (tx: FactoryTransaction) => {
        setMovementError('');
        setDeleteTxModal(tx);
    };

    const saveCredit = async (amount: number, notes: string) => {
        if (!editCredit || !user || !beginWrite()) return;
        setMovementError('');
        try {
            await db.manageSupplierCredit(editCredit, 'EDIT', amount, notes);
            setEditCredit(null);
            toast.success('تم تعديل تسوية المورد');
        } catch (err: any) {
            setMovementError(err.message || 'تعذر تعديل تسوية المورد');
        } finally { endWrite(); }
    };

    const executeDeleteTx = async (mode: DeleteTxMode) => {
        if (!deleteTxModal || !user || !beginWrite()) return;
        try {
            await db.removeSupplierMovement(user.id, deleteTxModal, mode);
            toast.success(mode === 'RETURN_TO_SUPPLIER' ? 'تم حذف الحركة وإرجاع المبلغ للمورد' : 'تم إلغاء الحركة');
            setDeleteTxModal(null);
        } catch (err: any) {
            setMovementError(err.message || 'تعذر حذف الحركة');
        } finally { endWrite(); }
    };

    if ([db.suppliersStatus, db.factoryTransactionsStatus].includes('error')) {
        return <Card className="p-8 text-center">
            <p role="alert">تعذر تحميل كشف الموردين.</p>
            <Button onClick={() => Promise.all([db.fetchSuppliers(), db.fetchFactoryTransactions()])}>إعادة المحاولة</Button>
        </Card>;
    }
    if (db.suppliersStatus === 'loading' || db.factoryTransactionsStatus === 'loading') {
        return <Card className="p-8 text-center">جاري تحميل كشف الموردين…</Card>;
    }

    if (viewingSupplier) {
        return (
            <div className="space-y-6 animate-fade-in">
                {/* Profile Header */}
                <div className="flex flex-col md:flex-row justify-between items-center gap-4 bg-white p-6 rounded-[2.5rem] border border-gray-100 shadow-xl relative overflow-hidden">
                    <div className="absolute top-0 right-0 w-64 h-64 bg-blue-50/50 rounded-full blur-3xl -mr-32 -mt-32"></div>
                    <div className="flex items-center gap-6 relative z-10">
                        <button onClick={() => setViewingSupplierId(null)} className="p-3 bg-gray-50 text-gray-500 rounded-2xl hover:bg-[#0e3c63] hover:text-white transition-all transform hover:translate-x-1">
                            <ArrowLeft size={24} />
                        </button>
                        <div className="w-20 h-20 bg-blue-50 text-[#0e3c63] rounded-3xl flex items-center justify-center font-black text-3xl shadow-inner border border-blue-100">
                            {viewingSupplier.name.charAt(0)}
                        </div>
                        <div>
                            <h2 className="text-3xl font-black text-gray-800">{viewingSupplier.name}</h2>
                            <span className="text-[10px] font-mono text-gray-300 font-bold mt-1 bg-gray-50 px-3 py-1 rounded-lg border border-gray-100">ID: {viewingSupplier.id}</span>
                            <div className="flex items-center gap-4 mt-2 text-sm text-gray-400 font-bold">
                                <span className="flex items-center gap-1.5"><Phone size={14} /> {viewingSupplier.phone || '-'}</span>
                                <span className="w-1 h-1 bg-gray-300 rounded-full"></span>
                                <span className="flex items-center gap-1.5"><MapPin size={14} /> {viewingSupplier.address || '-'}</span>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 w-full md:w-auto relative z-10">
                        <button
                            onClick={() => setStatusFilter('DEBT')}
                            className={`p-5 rounded-[1.5rem] min-w-[170px] border-2 text-right transition-all ${statusFilter === 'DEBT' ? 'bg-red-600 text-white border-red-600 shadow-xl' : 'bg-red-50 border-red-100 hover:border-red-300 text-red-700'}`}
                        >
                            <span className={`block text-[10px] font-black uppercase tracking-widest mb-1 ${statusFilter === 'DEBT' ? 'text-red-100' : 'text-red-600'}`}>إجمالي الفواتير</span>
                            <h3 className="text-2xl font-black font-mono" dir="ltr">${supplierSummary.debt.toLocaleString()}</h3>
                            <span className={`text-[10px] font-black mt-2 inline-block ${statusFilter === 'DEBT' ? 'text-red-100' : 'text-red-500'}`}>{supplierSummary.debtCount.toLocaleString()} حركة</span>
                        </button>
                        <button
                            onClick={() => setStatusFilter('PAID')}
                            className={`p-5 rounded-[1.5rem] min-w-[170px] border-2 text-right transition-all ${statusFilter === 'PAID' ? 'bg-emerald-600 text-white border-emerald-600 shadow-xl' : 'bg-emerald-50 border-emerald-100 hover:border-emerald-300 text-emerald-700'}`}
                        >
                            <span className={`block text-[10px] font-black uppercase tracking-widest mb-1 ${statusFilter === 'PAID' ? 'text-emerald-100' : 'text-emerald-600'}`}>المسدد إلها</span>
                            <h3 className="text-2xl font-black font-mono" dir="ltr">${supplierSummary.paid.toLocaleString()}</h3>
                            <span className={`text-[10px] font-black mt-2 inline-block ${statusFilter === 'PAID' ? 'text-emerald-100' : 'text-emerald-500'}`}>{supplierSummary.paidCount.toLocaleString()} حركة</span>
                        </button>
                        <button
                            onClick={() => setStatusFilter('ALL')}
                            className={`p-5 rounded-[1.5rem] min-w-[220px] border-2 text-right transition-all ${statusFilter === 'ALL' ? netCardTheme.active : netCardTheme.idle}`}
                        >
                            <span className={`block text-[10px] font-black uppercase tracking-widest mb-1 ${statusFilter === 'ALL' ? netCardTheme.labelActive : netCardTheme.labelIdle}`}>{fromDate || toDate ? 'صافي الحركات للفترة' : 'الصافي بين الدين والمسدد'}</span>
                            <h3 className="text-2xl font-black font-mono" dir="ltr">
                                {formatSignedMoney(supplierSummary.net)}
                            </h3>
                            <span className={`text-[10px] font-black mt-2 inline-block ${statusFilter === 'ALL' ? netCardTheme.subActive : netCardTheme.subIdle}`}>
                                {supplierSummary.net < 0 ? 'يطلبنا فلوس' : supplierSummary.net > 0 ? 'نطلبه فلوس' : 'لا نطلبه ولا يطلبنا'} • {supplierSummary.totalCount.toLocaleString()} حركة
                            </span>
                        </button>
                    </div>
                </div>

                {/* Balance Action Buttons */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <button disabled={!hasPerm('ADD_FACTORY_SUP')} onClick={() => { paymentRequest.current = crypto.randomUUID(); setBalanceModal({ isOpen: true, type: 'PAYMENT' }); setBalanceAmount(''); setBalanceNote(''); }} className="p-5 rounded-[2rem] bg-emerald-50 border-2 border-emerald-100 hover:border-emerald-300 transition-all flex items-center gap-4 group hover:shadow-lg">
                        <div className="p-3 bg-emerald-500 text-white rounded-2xl shadow-md group-hover:scale-110 transition-transform"><Wallet size={22} /></div>
                        <div className="text-right"><p className="text-xs font-black text-emerald-700">تسديد / إضافة رصيد</p><p className="text-[10px] text-emerald-500 font-bold mt-1">يسدد الدين أولاً والزائد يصير رصيد</p></div>
                    </button>
                    <button disabled={!hasPerm('ADD_FACTORY_SUP')} onClick={() => { paymentRequest.current = crypto.randomUUID(); setBalanceModal({ isOpen: true, type: 'WITHDRAWAL' }); setBalanceAmount(''); setBalanceNote(''); }} className="p-5 rounded-[2rem] bg-amber-50 border-2 border-amber-100 hover:border-amber-300 transition-all flex items-center gap-4 group hover:shadow-lg">
                        <div className="p-3 bg-amber-500 text-white rounded-2xl shadow-md group-hover:scale-110 transition-transform"><ArrowUpRight size={22} /></div>
                        <div className="text-right"><p className="text-xs font-black text-amber-700">سحب رصيد</p><p className="text-[10px] text-amber-500 font-bold mt-1">يسجل الحركة حتى لو الرصيد صفر</p></div>
                    </button>
                </div>

                {/* Filters Bar */}
                <div className="bg-white p-3 rounded-[2rem] border border-gray-100 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="flex flex-wrap p-1.5 rounded-2xl bg-gray-50 border border-gray-100 gap-2">
                        <button onClick={() => setStatusFilter('ALL')} className={`px-5 py-2.5 rounded-xl text-xs font-black transition-all ${statusFilter === 'ALL' ? 'bg-[#0e3c63] text-white shadow-md' : 'text-gray-400 hover:bg-white'}`}>الكل</button>
                        <button onClick={() => setStatusFilter('PAID')} className={`px-5 py-2.5 rounded-xl text-xs font-black transition-all ${statusFilter === 'PAID' ? 'bg-emerald-600 text-white shadow-md' : 'text-gray-400 hover:bg-white'}`}>المسدد</button>
                        <button onClick={() => setStatusFilter('DEBT')} className={`px-5 py-2.5 rounded-xl text-xs font-black transition-all ${statusFilter === 'DEBT' ? 'bg-red-600 text-white shadow-md' : 'text-gray-400 hover:bg-white'}`}>الفواتير</button>
                    </div>
                    <DateRangePicker from={fromDate} to={toDate} onChangeFrom={setFromDate} onChangeTo={setToDate} />
                </div>

                {/* Supply Record Table */}
                <Card className="p-0 overflow-hidden border border-gray-100 shadow-2xl rounded-[3rem]">
                    <div className="overflow-x-auto min-h-[450px]">
                        <table className="w-full text-right text-sm">
                            <thead className="bg-gray-50 text-gray-400 font-black uppercase text-[10px] tracking-[0.2em] border-b">
                                <tr>
                                    <th className="p-6 pr-10">التاريخ</th>
                                    <th className="p-6">المادة الموردة / نوع الحركة</th>
                                    <th className="p-6 text-left">قيمة ($)</th>
                                    <th className="p-6 text-left">الدين ($)</th>
                                    <th className="p-6 text-left">المسدد ($)</th>
                                    <th className="p-6 text-center">حالة الحركة</th>
                                    <th className="p-6">المستخدم</th>
                                    <th className="p-6 text-center">إجراء</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50 bg-white">
                                {supplierTxs.length === 0 ? (
                                    <tr><td colSpan={8} className="p-32 text-center text-gray-400 font-black italic opacity-30 flex flex-col items-center gap-4">
                                        <HistoryIcon size={64} />
                                        <p className="text-xl">لا توجد سجلات مطابقة للفلترة</p>
                                    </td></tr>
                                ) : supplierTxs.map((tx) => {
                                    const invoiceValue = tx.amount || 0;
                                    const debtAmount = getSupplierDebtAmount(tx);
                                    const isDebtInvoice = isSupplierDebtInvoice(tx);
                                    const paidAmount = getSupplierSettledAmount(tx);
                                    const isAccountBalanceMovement = isSupplierAccountMovement(tx);
                                    const isFullyPaid = isDebtInvoice && debtAmount === 0 && paidAmount > 0;
                                    const isPaidOnly = !isDebtInvoice && paidAmount > 0 && debtAmount === 0;
                                    const isDebtOnly = debtAmount > 0 && paidAmount === 0;
                                    const mayChangeInvoice = !tx.isLocked || isAdmin;
                                    const isCredit = tx.category === 'SUPPLIER_CREDIT';
                                    const unlockedCredit = isCredit && tx.isLocked === false;
                                    const canEditFinance = ((isDebtInvoice && mayChangeInvoice) || unlockedCredit) && hasPerm('EDIT_FACTORY_LOG');
                                    const canDelete = isDebtInvoice ? mayChangeInvoice && hasPerm('DELETE_FACTORY_LOG') : (!isCredit || unlockedCredit) && hasPerm('DELETE_FACTORY_SUP');
                                    const movementUser = getMovementUser(tx);
                                    return (
                                        <tr key={tx.id} className="hover:bg-blue-50/20 transition-all group">
                                            <td className="p-6 pr-10">
                                                <div className="font-mono font-black text-gray-800 text-sm">{formatDate(tx.date)}</div>
                                                <div className="text-[10px] text-gray-400 font-bold mt-1 uppercase">INV #{(Number(tx.id) % 10000).toString().padStart(4, '0')}</div>
                                            </td>
                                            <td className="p-6">
                                                <div className="font-black text-[#0e3c63] flex items-center gap-2">
                                                    <Box size={14} className="text-blue-300" />
                                                    {getMaterialDisplay(tx)}
                                                </div>
                                            </td>
                                            <td className="p-6 text-left font-mono font-black text-[#0e3c63] text-lg">{invoiceValue > 0 ? `$${invoiceValue.toLocaleString()}` : '-'}</td>
                                            <td className="p-6 text-left font-mono font-black text-gray-700 text-lg">{debtAmount > 0 ? `$${debtAmount.toLocaleString()}` : '-'}</td>
                                            <td className={`p-6 text-left font-mono font-black text-lg ${paidAmount < 0 ? 'text-amber-600' : 'text-emerald-600'}`}>{paidAmount !== 0 ? formatSignedMoney(paidAmount) : '-'}</td>
                                            <td className="p-6 text-center">
                                                {isAccountBalanceMovement ? (
                                                    <div className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-blue-50 text-blue-600 rounded-xl border border-blue-100 font-black text-[10px] shadow-sm">
                                                        <Wallet size={12} /> {tx.category === 'SUPPLIER_CREDIT' ? 'تسوية غير نقدية' : 'حركة رصيد'}
                                                    </div>
                                                ) : (isFullyPaid || isPaidOnly) ? (
                                                    <div className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100 font-black text-[10px] shadow-sm">
                                                        <ShieldCheck size={12} /> مسدد
                                                    </div>
                                                ) : isDebtOnly ? (
                                                    <div className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-red-50 text-red-600 rounded-xl border border-red-100 font-black text-[10px] shadow-sm">
                                                        <AlertCircle size={12} /> دين
                                                    </div>
                                                ) : (
                                                    <div className="inline-flex items-center gap-1.5 px-4 py-1.5 bg-amber-50 text-amber-600 rounded-xl border border-amber-100 font-black text-[10px] shadow-sm">
                                                        <AlertCircle size={12} /> جزئي
                                                    </div>
                                                )}
                                            </td>
                                            <td className="p-6">
                                                <div className="font-black text-gray-700 text-xs">{movementUser.name}</div>
                                                <div className="text-[10px] text-gray-400 font-bold mt-1">{movementUser.label}</div>
                                            </td>
                                            <td className="p-6 text-center">
                                                <div className="flex items-center justify-center gap-2">
                                                    <button
                                                        onClick={() => {
                                                            if (isCredit) {
                                                                setMovementError('');
                                                                setEditCredit(tx);
                                                            } else onOpenModal(tx.category, { tx });
                                                        }}
                                                        disabled={!canEditFinance}
                                                        className={`p-2.5 rounded-xl border transition-all ${canEditFinance ? 'bg-white text-blue-600 border-gray-200 hover:bg-blue-50 hover:shadow-md' : 'bg-gray-50 text-gray-200 border-gray-100 cursor-not-allowed'}`}
                                                        title={isCredit ? 'تعديل التسوية غير النقدية' : !isDebtInvoice ? 'حركة مالية مباشرة' : canEditFinance ? 'تعديل مبلغ الفاتورة وبياناتها' : 'تعديل الفاتورة غير متاح'}
                                                    >
                                                        <Edit3 size={18} />
                                                    </button>
                                                    <button
                                                        disabled={!canDelete} onClick={() => handleOpenDeleteTx(tx)}
                                                        className="p-2.5 bg-white text-red-500 border border-gray-200 rounded-xl hover:bg-red-500 hover:text-white transition-all shadow-sm"
                                                        title={isCredit && !unlockedCredit ? 'تسوية غير نقدية محفوظة في سجل المورد' : 'حذف الحركة'}
                                                    >
                                                        <Trash2 size={18} />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </Card>

                {/* Balance Action Modal */}
                {balanceModal.isOpen && (
                    <div className="fixed inset-0 bg-[#0e3c63]/50 backdrop-blur-md z-[800] flex items-center justify-center p-4 !mt-0 animate-fade-in">
                        <div className="bg-white rounded-[2.5rem] w-full max-w-md shadow-2xl overflow-hidden border-t-[12px] border-[#0e3c63]">
                            <div className="p-8 text-center">
                                <div className={`w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-lg ${balanceModal.type === 'PAYMENT' ? 'bg-emerald-500' : 'bg-amber-500'}`}>
                                    {balanceModal.type === 'PAYMENT' ? <Wallet size={28} className="text-white" /> : <ArrowUpRight size={28} className="text-white" />}
                                </div>
                                <h3 className="text-xl font-black text-gray-800">{balanceModal.type === 'PAYMENT' ? 'تسديد ذكي / إضافة رصيد' : 'سحب رصيد'}</h3>
                                <p className="text-sm text-gray-400 font-bold mt-1">
                                    {balanceModal.type === 'PAYMENT' ? 'يسدد الدين المفتوح أولاً، والزائد يتحول إلى رصيد موجب' : viewingSupplier?.name}
                                </p>
                            </div>
                            <div className="p-8 pt-0 space-y-5">
                                <div>
                                    <label className="text-xs font-black text-gray-500 uppercase block mb-2">المبلغ ($)</label>
                                    <input type="number" disabled={busy} step="0.01" value={balanceAmount} onChange={e => setBalanceAmount(e.target.value)} placeholder="0" className="w-full h-16 text-center text-3xl font-black font-mono bg-gray-50 border-2 border-gray-200 rounded-2xl focus:border-[#0e3c63] outline-none" />
                                </div>
                                <div>
                                    <label className="text-xs font-black text-gray-500 uppercase block mb-2">ملاحظات (اختياري)</label>
                                    <input type="text" disabled={busy} value={balanceNote} onChange={e => setBalanceNote(e.target.value)} placeholder="وصف العملية..." className="w-full h-14 px-4 bg-gray-50 border border-gray-200 rounded-2xl focus:border-[#0e3c63] outline-none text-sm font-bold" />
                                </div>
                            </div>
                            <div className="p-8 pt-0 flex gap-3">
                                <Button disabled={busy} onClick={handleBalanceAction} className={`flex-1 h-14 text-white rounded-2xl shadow-xl font-black ${balanceModal.type === 'PAYMENT' ? 'bg-emerald-600' : 'bg-amber-600'}`}>تنفيذ العملية</Button>
                                <button disabled={busy} onClick={() => setBalanceModal({ isOpen: false, type: 'PAYMENT' })} className="px-8 h-14 rounded-2xl font-bold text-gray-500 hover:bg-gray-50">إلغاء</button>
                            </div>
                        </div>
                    </div>
                )}

                {editCredit && <SupplierCreditEditDialog transaction={editCredit} onSave={saveCredit} onCancel={() => setEditCredit(null)} busy={busy} error={movementError} />}
                {deleteTxModal && <SupplierMovementDeleteDialog transaction={deleteTxModal} onConfirm={executeDeleteTx} onCancel={() => setDeleteTxModal(null)} busy={busy} error={movementError} />}
            </div>
        );
    }

    return (
        <div className="space-y-6 animate-fade-in">
            {/* Toolbar */}
            <div className="bg-white p-4 rounded-[2rem] shadow-sm border border-gray-100 flex flex-col xl:flex-row justify-between items-center gap-4">
                <div className="px-2">
                    <h3 className="font-black text-gray-800 text-xl flex items-center gap-3">
                        <Users size={24} className="text-[#0e3c63]" />
                        إدارة الموردين
                    </h3>
                </div>
                <div className="flex flex-col md:flex-row items-center gap-3 w-full xl:w-auto">
                    <div className="relative flex-1 md:w-80">
                        <input
                            className="w-full h-[54px] pl-4 pr-11 bg-gray-50 border border-gray-200 rounded-2xl focus:border-[#0e3c63] outline-none text-sm font-bold shadow-inner"
                            placeholder="بحث باسم المورد أو الهاتف..."
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                        />
                        <Search className="absolute right-4 top-[18px] text-gray-400" size={18} />
                    </div>
                    <Button disabled={!hasPerm('ADD_FACTORY_SUP')} onClick={() => setShowAddModal(true)} className="h-[54px] px-8 bg-[#0e3c63] text-white rounded-2xl shadow-lg font-black shrink-0 active:scale-95 transition-all">
                        <Plus size={20} /> إضافة مورد جديد
                    </Button>
                </div>
            </div>

            {/* Summary Stats Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <button
                    type="button"
                    onClick={() => setSupplierBalanceFilter('DEBT')}
                    className={`bg-white rounded-[2rem] border p-6 shadow-sm relative overflow-hidden text-right transition-all hover:shadow-lg active:scale-[0.99] ${supplierBalanceFilter === 'DEBT' ? 'border-red-300 ring-4 ring-red-50' : 'border-red-100'}`}
                >
                    <div className="absolute top-0 left-0 w-24 h-24 bg-red-50 rounded-full -ml-8 -mt-8 blur-2xl"></div>
                    <div className="relative z-10 flex items-center justify-between">
                        <div>
                            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">مجموع الديون</p>
                            <h4 className="text-3xl font-black font-mono text-red-600" dir="ltr">-${supplierStats.totalDebt.toLocaleString()}</h4>
                            <p className="text-[10px] font-bold text-red-400 mt-1">{supplierStats.debtCount} موردين</p>
                        </div>
                        <div className="p-4 bg-red-50 text-red-500 rounded-2xl">
                            <TrendingDown size={24} />
                        </div>
                    </div>
                </button>
                <button
                    type="button"
                    onClick={() => setSupplierBalanceFilter('CREDIT')}
                    className={`bg-white rounded-[2rem] border p-6 shadow-sm relative overflow-hidden text-right transition-all hover:shadow-lg active:scale-[0.99] ${supplierBalanceFilter === 'CREDIT' ? 'border-blue-300 ring-4 ring-blue-50' : 'border-blue-100'}`}
                >
                    <div className="absolute top-0 left-0 w-24 h-24 bg-blue-50 rounded-full -ml-8 -mt-8 blur-2xl"></div>
                    <div className="relative z-10 flex items-center justify-between">
                        <div>
                            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">مجموع الأرصدة</p>
                            <h4 className="text-3xl font-black font-mono text-blue-600" dir="ltr">+${supplierStats.totalCredit.toLocaleString()}</h4>
                            <p className="text-[10px] font-bold text-blue-400 mt-1">{supplierStats.creditCount} موردين</p>
                        </div>
                        <div className="p-4 bg-blue-50 text-blue-500 rounded-2xl">
                            <Wallet size={24} />
                        </div>
                    </div>
                </button>
                <button
                    type="button"
                    onClick={() => setSupplierBalanceFilter('ALL')}
                    className={`bg-white rounded-[2rem] border p-6 shadow-sm relative overflow-hidden text-right transition-all hover:shadow-lg active:scale-[0.99] ${supplierBalanceFilter === 'ALL' ? 'border-emerald-300 ring-4 ring-emerald-50' : 'border-emerald-100'}`}
                >
                    <div className="absolute top-0 left-0 w-24 h-24 bg-emerald-50 rounded-full -ml-8 -mt-8 blur-2xl"></div>
                    <div className="relative z-10 flex items-center justify-between">
                        <div>
                            <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-2">عدد الموردين</p>
                            <h4 className="text-3xl font-black font-mono text-emerald-600" dir="ltr">{supplierStats.total.toLocaleString()}</h4>
                            <p className="text-[10px] font-bold text-emerald-400 mt-1">إجمالي الموردين المسجلين</p>
                        </div>
                        <div className="p-4 bg-emerald-50 text-emerald-500 rounded-2xl">
                            <Users size={24} />
                        </div>
                    </div>
                </button>
            </div>

            {/* Suppliers Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                {filteredSuppliers.map(s => {
                    const balance = supplierBalances[String(s.id)] || 0;
                    const isSupplierOwed = balance < 0;
                    const isWeAreOwed = balance > 0;
                    const balanceBoxClass = isSupplierOwed ? 'bg-red-50/50 border-red-100' : isWeAreOwed ? 'bg-blue-50/50 border-blue-100' : 'bg-emerald-50/50 border-emerald-100';
                    const balanceTextClass = isSupplierOwed ? 'text-red-500' : isWeAreOwed ? 'text-blue-600' : 'text-emerald-500';
                    const balanceAmountClass = isSupplierOwed ? 'text-red-700' : isWeAreOwed ? 'text-blue-700' : 'text-emerald-700';
                    const balanceLabel = isSupplierOwed ? 'يطلبنا فلوس' : isWeAreOwed ? 'نطلبه فلوس' : 'لا نطلبه ولا يطلبنا';
                    return (
                        <div
                            key={s.id}
                            onClick={() => { setStatusFilter('ALL'); setFromDate(''); setToDate(''); setViewingSupplierId(s.id); }}
                            className="bg-white rounded-[2.5rem] border border-gray-100 p-8 flex flex-col hover:shadow-2xl transition-all cursor-pointer group relative overflow-hidden shadow-sm hover:border-blue-200"
                        >
                            <div className="flex justify-between items-start mb-6">
                                <div className="w-16 h-16 bg-blue-50 text-[#0e3c63] rounded-2xl flex items-center justify-center font-black text-2xl group-hover:scale-110 transition-transform shadow-inner border border-blue-100">
                                    {s.name.charAt(0)}
                                </div>
                                <div className="flex gap-2">
                                    <button
                                        disabled={!hasPerm('EDIT_FACTORY_SUP')} onClick={(e) => { e.stopPropagation(); setEditingSupplier(s); }}
                                        className="p-2.5 bg-gray-50 text-gray-400 hover:bg-[#0e3c63] hover:text-white rounded-xl transition-all shadow-sm"
                                        title="تعديل بيانات المورد"
                                    >
                                        <Edit3 size={16} />
                                    </button>
                                    <button
                                        disabled={!hasPerm('DELETE_FACTORY_SUP')} onClick={(e) => handleOpenDelete(e, s)}
                                        className="p-2.5 bg-red-50 text-red-400 hover:bg-red-500 hover:text-white rounded-xl transition-all shadow-sm"
                                        title="حذف المورد"
                                    >
                                        <Trash size={16} />
                                    </button>
                                </div>
                            </div>

                            <h4 className="font-black text-gray-900 text-xl mb-1 truncate">{s.name}</h4>
                            <p className="text-gray-400 text-xs font-bold mb-6 flex items-center gap-1.5"><MapPin size={14} className="text-red-400" /> {s.address || 'العراق'}</p>

                            <div className={`mt-auto p-5 rounded-[1.8rem] flex justify-between items-center border-2 transition-all ${balanceBoxClass}`}>
                                <div>
                                    <p className={`text-[9px] font-black uppercase tracking-wider mb-1 ${balanceTextClass}`}>{balanceLabel}</p>
                                    <p className={`font-mono font-black text-2xl ${balanceAmountClass}`} dir="ltr">{formatSignedMoney(balance)}</p>
                                </div>
                                <div className="p-2 bg-white rounded-xl text-gray-300 group-hover:text-[#0e3c63] transition-colors shadow-sm">
                                    <ExternalLink size={18} />
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Add/Edit Supplier Modal */}
            {(showAddModal || editingSupplier) && (
                <div className="fixed inset-0 bg-[#0e3c63]/40 backdrop-blur-md z-[700] flex items-center justify-center p-4 !mt-0">
                    <form onSubmit={handleSaveSupplier} className="bg-white rounded-[2.5rem] w-full max-w-lg shadow-2xl overflow-hidden animate-fade-in border-t-[12px] border-[#0e3c63]">
                        <div className="p-8 text-center border-b border-gray-50">
                            <h3 className="text-2xl font-black text-gray-800">{editingSupplier ? 'تعديل بيانات المورد' : 'تسجيل مورد جديد'}</h3>
                            <p className="text-sm font-bold text-gray-400 mt-1 uppercase tracking-widest">{editingSupplier ? 'Update Vendor Details' : 'Register New Material Vendor'}</p>
                        </div>
                        <div className="p-8 space-y-5 bg-gray-50/30">
                            <Input required name="name" label="اسم الشركة / المورد" defaultValue={editingSupplier?.name} placeholder="مثلاً: شركة البتروكيماويات..." />
                            <PhoneInput name="phone" label="رقم الهاتف للتواصل" value={editingSupplier?.phone} placeholder="770 123 4567" key={editingSupplier ? editingSupplier.id : 'new'} />
                            <Input name="address" label="العنوان / المنشأ" defaultValue={editingSupplier?.address} placeholder="المدينة، الدولة..." />
                        </div>
                        <div className="p-8 border-t bg-white flex gap-4">
                            <Button disabled={busy} type="submit" className="flex-1 h-14 bg-[#0e3c63] text-white rounded-2xl shadow-xl font-black">حفظ البيانات</Button>
                            <button disabled={busy} type="button" onClick={() => { setShowAddModal(false); setEditingSupplier(null); }} className="px-10 h-14 rounded-2xl font-bold text-gray-500 hover:bg-gray-50">إلغاء</button>
                        </div>
                    </form>
                </div>
            )}

            {/* نافذة الحذف الآمن - Safe Delete Modal */}
            {deleteModal.isOpen && deleteModal.supplier && (
                <div className="fixed inset-0 bg-[#0e3c63]/70 backdrop-blur-md z-[900] flex items-center justify-center p-4 animate-fade-in">
                    <div className="bg-white rounded-[3rem] w-full max-w-lg shadow-2xl overflow-hidden border border-white/20">
                        {db.getFactoryTransactions().some(tx => String(tx.supplierId) === String(deleteModal.supplier?.id)) ? (
                            // حالة الحذف المحظور (يوجد دين)
                            <div className="flex flex-col">
                                <div className="bg-gradient-to-br from-amber-500 to-orange-700 p-10 text-white text-center relative overflow-hidden">
                                    <div className="absolute top-0 left-0 w-full h-full opacity-20" style={{ backgroundImage: `url(${carbonFibre})` }}></div>
                                    <div className="relative z-10">
                                        <div className="w-20 h-20 bg-white/20 rounded-3xl flex items-center justify-center mx-auto mb-6 shadow-xl backdrop-blur-md border border-white/20">
                                            <AlertOctagon size={42} className="text-white animate-pulse" />
                                        </div>
                                        <h3 className="text-2xl font-black mb-2">لا يمكن الحذف حالياً</h3>
                                        <p className="text-orange-100 text-sm font-bold opacity-80">نظام الحماية المالية مفعل لهذا المورد</p>
                                    </div>
                                </div>
                                <div className="p-8 space-y-6">
                                    <div className="bg-red-50 rounded-[2rem] p-8 border-2 border-dashed border-red-200 text-center">
                                        <p className="text-xs font-black text-red-400 uppercase tracking-widest mb-2">رصيد المورد</p>
                                        <h4 className="text-5xl font-black font-mono text-red-600 tracking-tighter" dir="ltr">
                                            {formatSignedMoney(supplierBalances[String(deleteModal.supplier.id)] || 0)}
                                        </h4>
                                    </div>
                                    <p className="text-gray-500 text-center font-bold leading-relaxed px-4">
                                        لهذا المورد حركات مسجّلة. يبقى ملفه مرتبطاً بها حتى عندما يكون رصيده صفراً.
                                    </p>
                                    <div className="space-y-3">
                                        <Button
                                            disabled={busy} onClick={() => setDeleteModal({ isOpen: false, supplier: null })}
                                            className="w-full h-16 bg-[#0e3c63] text-white rounded-2xl font-black text-lg shadow-xl active:scale-95 transition-all"
                                        >
                                            رجوع
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        ) : (
                            // حالة الحذف المسموح (الرصيد صفر أو إيجابي)
                            <div className="flex flex-col">
                                <div className="bg-gradient-to-br from-red-600 to-red-800 p-10 text-white text-center relative overflow-hidden">
                                    <div className="absolute top-0 left-0 w-full h-full opacity-20" style={{ backgroundImage: `url(${carbonFibre})` }}></div>
                                    <div className="relative z-10">
                                        <div className="w-20 h-20 bg-white/20 rounded-3xl flex items-center justify-center mx-auto mb-6 shadow-xl backdrop-blur-md border border-white/20">
                                            <Trash2 size={42} className="text-white" />
                                        </div>
                                        <h3 className="text-2xl font-black mb-2">تأكيد حذف المورد</h3>
                                        <p className="text-red-100 text-sm font-bold opacity-80">سيتم إزالة كافة بيانات المورد من النظام</p>
                                    </div>
                                </div>
                                <div className="p-8 space-y-8">
                                    <div className="bg-gray-50 rounded-3xl p-6 border border-gray-100 flex items-center gap-5">
                                        <div className="w-16 h-16 bg-white rounded-2xl flex items-center justify-center text-[#0e3c63] font-black text-2xl shadow-sm border border-gray-100">
                                            {deleteModal.supplier.name.charAt(0)}
                                        </div>
                                        <div>
                                            <span className="text-[10px] font-black text-gray-400 uppercase block mb-1">اسم المورد:</span>
                                            <span className="font-black text-gray-800 text-lg">{deleteModal.supplier.name}</span>
                                            <div className="flex items-center gap-2 mt-1">
                                                <Badge color="green" className="text-[9px]">الحساب مصفى</Badge>
                                                <span className="text-[10px] font-mono text-gray-400">ID: {deleteModal.supplier.id}</span>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="space-y-3">
                                        <Button disabled={busy}
                                            onClick={executeDelete}
                                            className="w-full h-16 bg-red-600 hover:bg-red-700 text-white rounded-2xl font-black text-lg flex items-center justify-center gap-3 shadow-xl border-b-4 border-red-800 active:scale-95 transition-all"
                                        >
                                            <XCircle size={22} /> حذف نهائي للمورد
                                        </Button>
                                        <button
                                            disabled={busy} onClick={() => setDeleteModal({ isOpen: false, supplier: null })}
                                            className="w-full h-14 bg-gray-50 text-gray-500 hover:bg-gray-100 rounded-2xl font-black text-sm transition-all border border-gray-200"
                                        >
                                            إلغاء التراجع
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};
