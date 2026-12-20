import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, Tooltip } from '../../../components/ui';
import { Order, ProductionStatus } from '../../../types';

export const OrderDeleteButton = ({ onClick }: { onClick: () => void }) => {
    const { t } = useTranslation();
    const label = t('orders.delete_order');

    return (
        <Tooltip content={label}>
            <button type="button" onClick={onClick} aria-label={label} className="w-10 h-10 flex items-center justify-center text-red-500 bg-white border border-gray-100 rounded-xl hover:bg-red-50 shadow-sm transition-all">
                <Trash2 size={20} aria-hidden="true" />
            </button>
        </Tooltip>
    );
};

export type PaidOrderCancellationMode = 'credit' | 'cash';

export const OrderDeleteDialog = ({ order, balance, canRefundCash, busy, error, onClose, onConfirm }: {
    order: Order;
    balance: number | null;
    canRefundCash: boolean;
    busy: boolean;
    error: string;
    onClose: () => void;
    onConfirm: (mode?: PaidOrderCancellationMode) => void;
}) => {
    const { t, i18n } = useTranslation();
    const dialogRef = useRef<HTMLDialogElement>(null);
    const [mode, setMode] = useState<PaidOrderCancellationMode>();
    const beforeProduction = order.productionStatus === ProductionStatus.PENDING_TRANSFER || order.productionStatus === ProductionStatus.PENDING_PAYMENT;
    const paid = Number(order.paidAmount || 0);
    const hasPayments = paid !== 0 || (order.paymentHistory?.length ?? 0) > 0;
    const canSettle = beforeProduction && paid > 0;
    const canConfirm = beforeProduction && !hasPayments;
    const cashAvailable = canRefundCash && balance !== null;
    const formatAmount = (amount: number) => new Intl.NumberFormat(i18n.language, { style: 'currency', currency: 'USD' }).format(amount);

    useEffect(() => {
        const dialog = dialogRef.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);

    return (
        <dialog ref={dialogRef} aria-labelledby="order-delete-title" aria-describedby="order-delete-message"
            onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
            className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg rounded-3xl bg-white p-0 shadow-2xl backdrop:bg-[#0e3c63]/70 backdrop:backdrop-blur-sm">
            <div className="bg-gradient-to-br from-red-600 to-red-800 p-6 text-center text-white">
                <Trash2 size={32} className="mx-auto mb-3" aria-hidden="true" />
                <h3 id="order-delete-title" className="text-xl font-black">{t(canSettle ? 'orders.cancel_paid_order' : canConfirm ? 'orders.delete_order' : 'orders.cannot_delete_order')} <bdi>#{order.id}</bdi></h3>
                <p className="mt-1 text-sm font-bold text-red-100">{order.agentName}</p>
            </div>
            <div className="space-y-5 p-6">
                <p id="order-delete-message" className="text-sm font-bold text-gray-700">
                    {!beforeProduction ? `${t('orders.order_in_production')} ${t('orders.remove_from_production_first')}` : canSettle ? t('orders.cancel_paid_description') : hasPayments ? t('orders.delete_has_payments') : t('admin.delete_order_warning')}
                </p>
                <p className="flex justify-between gap-3 text-sm font-bold text-gray-600">
                    {t(canSettle ? 'orders.cancel_paid_amount' : 'admin.total_amount_label')} <bdi className="text-[#0e3c63]">{formatAmount(canSettle ? paid : order.totalAmount || 0)}</bdi>
                </p>
                {canSettle && (
                    <fieldset disabled={busy} className="space-y-3">
                        <legend className="mb-2 text-sm font-black">{t('orders.cancel_payout_method')}</legend>
                        <label className="flex items-start gap-3 rounded-xl border p-3">
                            <input type="radio" name="order-cancellation-mode" value="credit" checked={mode === 'credit'} onChange={() => setMode('credit')} className="mt-1" />
                            <span className="text-sm"><strong>{t('orders.cancel_keep_credit')}</strong><span className="mt-1 block text-gray-600">{t('orders.cancel_keep_credit_help')}</span></span>
                        </label>
                        <label className="flex items-start gap-3 rounded-xl border p-3">
                            <input type="radio" name="order-cancellation-mode" value="cash" disabled={!cashAvailable} checked={mode === 'cash'} onChange={() => setMode('cash')} className="mt-1" />
                            <span className="text-sm"><strong>{t('orders.cancel_refund_cash')}</strong><span className="mt-1 block text-gray-600">{t(cashAvailable ? 'orders.cancel_refund_cash_help' : canRefundCash ? 'orders.cancel_balance_unavailable' : 'orders.cancel_refund_permission')}</span></span>
                        </label>
                        {mode === 'cash' && balance !== null && <p className="rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-900">{t(balance < paid ? 'orders.cancel_projected_debt' : 'orders.cancel_projected_balance', { amount: formatAmount(Math.abs(balance - paid)) })}</p>}
                    </fieldset>
                )}
                {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
                <div className="flex flex-wrap justify-end gap-3">
                    <button type="button" autoFocus onClick={onClose} disabled={busy} className="rounded-xl border border-gray-200 bg-gray-50 px-5 py-3 text-sm font-bold text-gray-700 enabled:hover:bg-gray-100 disabled:opacity-50">{t(canSettle ? 'orders.cancel_close' : 'batch4.k156')}</button>
                    {canConfirm && <Button onClick={() => onConfirm()} disabled={busy} variant="danger">{t(busy ? 'orders.deleting_order' : 'orders.delete_order')}</Button>}
                    {canSettle && <Button onClick={() => onConfirm(mode)} disabled={busy || !mode || (mode === 'cash' && !cashAvailable)} variant="danger">{t(busy ? 'orders.cancel_in_progress' : mode === 'cash' ? 'orders.cancel_confirm_cash' : 'orders.cancel_confirm_credit')}</Button>}
                </div>
            </div>
        </dialog>
    );
};
