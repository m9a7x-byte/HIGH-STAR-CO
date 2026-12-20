import React, { useEffect, useRef } from 'react';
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

export const OrderDeleteDialog = ({ order, busy, failed, onClose, onConfirm }: {
    order: Order;
    busy: boolean;
    failed: boolean;
    onClose: () => void;
    onConfirm: () => void;
}) => {
    const { t } = useTranslation();
    const dialogRef = useRef<HTMLDialogElement>(null);
    const inProduction = order.productionStatus === ProductionStatus.WAITING || order.productionStatus === ProductionStatus.IN_PROGRESS;
    const hasPayments = Number(order.paidAmount || 0) !== 0 || (order.paymentHistory?.length ?? 0) > 0;
    const canConfirm = !inProduction && !hasPayments;

    useEffect(() => {
        const dialog = dialogRef.current;
        dialog?.showModal();
        return () => dialog?.close();
    }, []);

    return (
        <dialog ref={dialogRef} aria-labelledby="order-delete-title" aria-describedby="order-delete-message"
            onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
            className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg rounded-3xl bg-white p-0 shadow-2xl backdrop:bg-[#0e3c63]/70 backdrop:backdrop-blur-sm">
            <div className="bg-gradient-to-br from-red-600 to-red-800 p-8 text-center text-white">
                <Trash2 size={32} className="mx-auto mb-3" aria-hidden="true" />
                <h3 id="order-delete-title" className="text-xl font-black">{t(canConfirm ? 'orders.delete_order' : 'orders.cannot_delete_order')} <bdi>#{order.id}</bdi></h3>
                <p className="mt-1 text-sm font-bold text-red-100">{order.agentName}</p>
            </div>
            <div className="space-y-5 p-6">
                <p id="order-delete-message" className="text-sm font-bold text-gray-700">
                    {inProduction ? `${t('orders.order_in_production')} ${t('orders.remove_from_production_first')}` : hasPayments ? t('orders.delete_has_payments') : t('admin.delete_order_warning')}
                </p>
                <p className="flex justify-between gap-3 text-sm font-bold text-gray-600">
                    {t('admin.total_amount_label')} <bdi className="text-[#0e3c63]">${(order.totalAmount || 0).toLocaleString()}</bdi>
                </p>
                {failed && <p role="alert" className="text-sm font-bold text-red-700">{t('orders.delete_order_failed')}</p>}
                <div className="flex flex-wrap justify-end gap-3">
                    <button type="button" autoFocus onClick={onClose} disabled={busy} className="rounded-xl border border-gray-200 bg-gray-50 px-5 py-3 text-sm font-bold text-gray-700 enabled:hover:bg-gray-100 disabled:opacity-50">{t('batch4.k156')}</button>
                    {canConfirm && <Button onClick={onConfirm} disabled={busy} variant="danger">{t(busy ? 'orders.deleting_order' : 'orders.delete_order')}</Button>}
                </div>
            </div>
        </dialog>
    );
};
