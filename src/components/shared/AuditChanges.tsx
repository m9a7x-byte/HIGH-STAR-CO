import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getStructuredAuditChanges, type AuditChange } from '../../lib/auditChanges';
import { formatOrderUnitPrice } from '../../lib/orderMoney';

const fieldLabels: Record<string, string> = {
    total_amount: 'invoice.total_amount', total: 'invoice.total_amount',
    sub_total_amount: 'invoice.subtotal',
    paid_amount: 'invoice.paid_amount',
    totalPrice: 'invoice.th_total_price',
    amount: 'common.amount',
    balance: 'common.balance',
    discount_value: 'invoice.discount',
    production_status: 'activity.production_section',
    payment_status: 'activity.finance',
    items: 'activity.orders',
    productCode: 'invoice.th_code', code: 'invoice.th_code',
    productName: 'common.name', name: 'common.name',
    productDimensions: 'invoice.th_dimensions', dimensions: 'invoice.th_dimensions',
    quantityCartons: 'invoice.unit_carton',
    quantityMeters: 'invoice.th_individual_meters',
    productMetersPerCarton: 'invoice.th_meters_per_carton', meters_per_carton: 'invoice.th_meters_per_carton',
    unitPriceCarton: 'orders.price_per_carton', pricePerCarton: 'orders.price_per_carton',
    unitPriceMeter: 'invoice.loose_meter_price', pricePerMeter: 'invoice.loose_meter_price',
    prices: 'invoice.th_unit_price',
    agent_name: 'activity.role_agent',
    agent_province: 'common.province',
    description: 'activity.audit_description',
    priceAdjustmentNote: 'activity.audit_price_note'
};

const moneyFields = new Set(['total_amount', 'total', 'sub_total_amount', 'paid_amount', 'totalPrice', 'amount', 'balance',
    'unitPriceCarton', 'pricePerCarton', 'unitPriceMeter', 'pricePerMeter']);

const stateLabels: Record<string, string> = {
    WAITING: 'activity.status_waiting',
    IN_PROGRESS: 'activity.status_in_progress',
    COMPLETED: 'activity.status_completed',
    PENDING_TRANSFER: 'activity.status_pending_transfer',
    PENDING_PAYMENT: 'activity.status_pending_payment',
    PAID: 'activity.status_paid',
    PARTIALLY_PAID: 'activity.status_partially_paid',
    PENDING: 'activity.status_unpaid',
    CARTON: 'invoice.unit_carton',
    PIECE: 'invoice.unit_piece'
};

const previewCount = 4;

export function AuditChanges({ before, after, context }: { before?: string; after?: string; context?: string }) {
    const { t } = useTranslation();
    const structured = useMemo(() => getStructuredAuditChanges(before, after, context), [before, after, context]);
    const [expanded, setExpanded] = useState(false);
    if (!before && !after) return <span className="text-gray-400">—</span>;

    const label = (key: string) => Object.hasOwn(fieldLabels, key) ? t(fieldLabels[key])
        : key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ');
    const value = (entry: AuditChange['before'], field: string | undefined, isPlain: boolean) => {
        if (entry == null || entry === '') return '—';
        if (typeof entry === 'boolean') return t(entry ? 'common.yes' : 'common.no');
        if (Number.isFinite(Number(entry)) && (field ? moneyFields.has(field) : isPlain && /^-?\d+(\.\d+)?$/.test(String(entry)))) {
            return <bdi dir="ltr">${formatOrderUnitPrice(Number(entry))}</bdi>;
        }
        return typeof entry === 'string' && Object.hasOwn(stateLabels, entry) ? t(stateLabels[entry]) : <bdi>{entry}</bdi>;
    };

    const renderRow = (change: AuditChange, index: number) => (
        <div key={index}>
            {change.path.length > 0 && <p className="mb-1 text-[10px] font-bold text-slate-600 wrap-anywhere">{change.path.map(label).join(' / ')}</p>}
            <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="min-w-0 rounded-lg border border-red-100 bg-red-50 px-2 py-1 text-red-900">
                    <dt className="text-[10px] font-bold">{t('batch4.k559')}</dt>
                    <dd className="wrap-anywhere">{value(change.before, change.path.at(-1), structured === null)}</dd>
                </div>
                <div className="min-w-0 rounded-lg border border-emerald-100 bg-emerald-50 px-2 py-1 text-emerald-900">
                    <dt className="text-[10px] font-bold">{t('batch4.k560')}</dt>
                    <dd className="wrap-anywhere">{value(change.after, change.path.at(-1), structured === null)}</dd>
                </div>
            </dl>
        </div>
    );

    const visibleRows = structured?.rows ?? [{ path: [], before, after }];
    if (!visibleRows.length && !structured?.truncated) return <span className="text-xs text-slate-600">{t('activity.audit_no_changes')}</span>;
    return (
        <div className="min-w-44 space-y-2">
            {structured?.truncated && <p className="text-xs text-slate-600">{t('activity.audit_truncated')}</p>}
            {(expanded ? visibleRows : visibleRows.slice(0, previewCount)).map(renderRow)}
            {visibleRows.length > previewCount && (
                <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
                    className="text-xs font-bold text-[#0e3c63] underline focus-visible:outline-2">
                    {expanded ? t('activity.audit_fewer_changes')
                        : t('activity.audit_more_changes', { count: visibleRows.length - previewCount })}
                </button>
            )}
        </div>
    );
}
