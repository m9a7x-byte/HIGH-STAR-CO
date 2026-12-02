import { useState, type FormEvent } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { OrderItem, SpecialRequestDetails } from '../../types';
import type { ProductFamily } from '../../lib/productFamilies';
import { calculateLineTotal } from '../../lib/orderMoney';
import { getSpecialRequestMeasurements, normalizeSpecialRequestDetails } from '../../lib/specialRequests';
import { Button } from '../ui';

interface Draft {
    id: string;
    family: ProductFamily;
    unit: 'CARTON' | 'METER';
    title: string;
    note: string;
    quantity: string;
    metersPerCarton: string;
    price: string;
}

export type EditableSpecialRequest = Pick<OrderItem, 'quantityCartons' | 'unitPriceCarton' | 'specialRequestNote' | 'specialRequestDetails'>;

const makeDraft = (family: ProductFamily, item?: EditableSpecialRequest): Draft => {
    const details = item?.specialRequestDetails;
    const { metersPerCarton } = getSpecialRequestMeasurements(details, item?.quantityCartons ?? 0);
    return {
        id: Math.random().toString(),
        family: details?.family ?? family,
        unit: details?.family === 'STYROFOAM' ? details.unit : 'CARTON',
        title: details?.title ?? '',
        note: item?.specialRequestNote ?? '',
        quantity: item ? String(item.quantityCartons) : '',
        metersPerCarton: metersPerCarton > 0 ? String(metersPerCarton) : '',
        price: String(item?.unitPriceCarton ?? 0)
    };
};

const fieldClass = 'w-full rounded-xl border-2 border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-800 outline-none focus:border-amber-500';

const draftPriceTotal = (quantity: number, price: number) => {
    if (!(quantity > 0) || price < 0) return null;
    const total = calculateLineTotal(quantity, price);
    return Number.isFinite(total) ? total : null;
};

export const SpecialRequestEditor = ({ family, item, allowPrice = false, lockBillingUnit = false, requireMeterCartons = false, onClose, onSave }: {
    family: ProductFamily;
    item?: EditableSpecialRequest;
    allowPrice?: boolean;
    lockBillingUnit?: boolean;
    requireMeterCartons?: boolean;
    onClose: () => void;
    onSave: (items: OrderItem[]) => void;
}) => {
    const { t, i18n } = useTranslation();
    const locale = i18n.resolvedLanguage === 'tkm' ? 'tk' : i18n.resolvedLanguage;
    const quantityFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
    const priceFormat = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const [rows, setRows] = useState(() => [makeDraft(family, item)]);
    const [error, setError] = useState('');
    const update = (id: string, fields: Partial<Draft>) => {
        setError('');
        setRows(current => current.map(row => row.id === id ? { ...row, ...fields } : row));
    };

    const convertedQuantity = (row: Draft) => {
        const quantity = Number(row.quantity);
        const metersPerCarton = Number(row.metersPerCarton);
        if (!(quantity > 0 && metersPerCarton > 0)) return null;
        const { cartonMeters, equivalentCartons } = getSpecialRequestMeasurements({
            family: 'STYROFOAM', title: row.title, unit: row.unit, metersPerCarton
        }, quantity);
        const total = row.unit === 'METER' ? equivalentCartons ?? 0 : cartonMeters;
        if (!Number.isFinite(total) || total <= 0) return null;
        return t(row.unit === 'METER' ? 'special_request.total_cartons' : 'special_request.total_meters', {
            quantity: quantityFormat.format(total)
        });
    };

    const formattedPrice = (row: Draft) => {
        const total = draftPriceTotal(Number(row.quantity), Number(row.price));
        return total === null ? '—' : `$${priceFormat.format(total)}`;
    };

    const submit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        event.stopPropagation();
        try {
            const items = rows.map(row => {
                const quantity = Number(row.quantity);
                const price = Number(row.price);
                const note = row.note.trim();
                const totalPrice = draftPriceTotal(quantity, price);
                if (totalPrice === null) throw new Error();
                const details: SpecialRequestDetails = row.family === 'STYROFOAM'
                    ? { family: row.family, title: row.title, unit: row.unit, metersPerCarton: row.metersPerCarton === '' ? undefined : Number(row.metersPerCarton) }
                    : { family: row.family };

                return {
                    id: row.id,
                    productId: -1,
                    productCode: 'طلب خاص',
                    productDimensions: 'أبعاد مخصصة',
                    quantityCartons: quantity,
                    quantityMeters: 0,
                    unitPriceCarton: price,
                    unitPriceMeter: 0,
                    totalPrice,
                    isSpecialRequest: true,
                    specialRequestNote: note || undefined,
                    specialRequestDetails: normalizeSpecialRequestDetails(details, quantity)
                };
            });
            onSave(items);
        } catch {
            setError(t('special_request.invalid_values'));
        }
    };

    return (
        <div className="fixed inset-0 z-[1100] flex items-center justify-center bg-[#0e3c63]/60 p-3 backdrop-blur-sm">
            <form role="dialog" aria-modal="true" aria-labelledby="special-request-heading" onSubmit={submit} onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.stopPropagation();
                    onClose();
                }
            }} className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border-t-8 border-amber-500 bg-white shadow-2xl">
                <header className="flex items-center justify-between gap-3 p-4 sm:px-6">
                    <h3 id="special-request-heading" className="text-xl font-black text-gray-800">{t(item ? 'special_request.edit' : 'special_request.add')}</h3>
                    <button type="button" onClick={onClose} aria-label={t('special_request.cancel')} className="rounded-xl p-2 text-gray-500 hover:bg-gray-100"><X size={20} /></button>
                </header>
                <div className="space-y-3 overflow-y-auto px-4 pb-4 sm:px-6">
                    {lockBillingUnit && <p className="text-sm font-bold text-amber-800">{t('special_request.approved_unit')}</p>}
                    {rows.map(row => (
                        <div key={row.id} className="space-y-3 rounded-2xl border border-gray-200 bg-slate-50 p-3 sm:p-4">
                            <div className="flex items-end gap-3">
                                <label className="flex-1 text-xs font-bold text-gray-700">
                                    {t('special_request.family')}
                                    <select aria-label={t('special_request.family')} disabled={lockBillingUnit} className={fieldClass} value={row.family} onChange={event => update(row.id, { family: event.target.value as ProductFamily, metersPerCarton: '', price: '0' })}>
                                        <option value="STYROFOAM">{t('special_request.foam')}</option>
                                        <option value="ADHESIVE">{t('special_request.adhesive')}</option>
                                        <option value="PAINT">{t('special_request.paint')}</option>
                                    </select>
                                </label>
                                {rows.length > 1 && <button type="button" aria-label={t('special_request.remove')} onClick={() => setRows(current => current.filter(item => item.id !== row.id))} className="rounded-xl p-2 text-red-600 hover:bg-red-50"><Trash2 size={18} /></button>}
                            </div>
                            {row.family === 'STYROFOAM' && (
                                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                                    <label className="text-xs font-bold text-gray-700">
                                        {t('special_request.title')}
                                        <input className={fieldClass} maxLength={120} required value={row.title} onChange={event => update(row.id, { title: event.target.value })} />
                                    </label>
                                    <label className="text-xs font-bold text-gray-700">
                                        {t('special_request.unit')}
                                        <select aria-label={t('special_request.unit')} disabled={lockBillingUnit} className={fieldClass} value={row.unit} onChange={event => update(row.id, { unit: event.target.value === 'METER' ? 'METER' : 'CARTON', price: '0' })}>
                                            <option value="CARTON">{t('invoice.unit_carton')}</option>
                                            <option value="METER">{t('invoice.unit_meter')}</option>
                                        </select>
                                    </label>
                                </div>
                            )}
                            <label className="block text-xs font-bold text-gray-700">
                                {t('special_request.note')}
                                <textarea className={fieldClass} rows={2} value={row.note} onChange={event => update(row.id, { note: event.target.value })} />
                            </label>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <label className="text-xs font-bold text-gray-700">
                                    {t(row.family !== 'STYROFOAM' ? 'special_request.quantity' : row.unit === 'CARTON' ? 'special_request.carton_quantity' : 'special_request.meter_quantity')}
                                    <input className={fieldClass} type="number" min="0" step="any" required value={row.quantity} onChange={event => update(row.id, { quantity: event.target.value })} />
                                </label>
                                {row.family === 'STYROFOAM' && (
                                    <div>
                                        <label className="text-xs font-bold text-gray-700">
                                            {t(row.unit === 'METER' && requireMeterCartons ? 'special_request.required_meters_per_carton' : 'special_request.meters_per_carton')}
                                            <input className={fieldClass} type="number" min="0" step="any" required={row.unit === 'METER' && requireMeterCartons} value={row.metersPerCarton} onChange={event => update(row.id, { metersPerCarton: event.target.value })} />
                                        </label>
                                        <output aria-label={t(row.unit === 'METER' ? 'special_request.carton_quantity' : 'special_request.meter_quantity')} className="mt-1 block text-sm font-bold text-[#0e3c63]">{convertedQuantity(row)}</output>
                                    </div>
                                )}
                                {allowPrice && (
                                    <>
                                        <label className="text-xs font-bold text-gray-700">
                                            {t(row.family !== 'STYROFOAM' ? 'special_request.unit_price' : row.unit === 'CARTON' ? 'special_request.carton_price' : 'special_request.meter_price')}
                                            <input className={fieldClass} type="number" min="0" step="any" value={row.price} onChange={event => update(row.id, { price: event.target.value })} />
                                        </label>
                                        <output aria-label={t('special_request.line_total')} className="flex items-center justify-between gap-2 self-end rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-sm font-bold text-emerald-800">
                                            <span>{t('special_request.line_total')}</span>
                                            <bdi dir="ltr" className="font-black tabular-nums">{formattedPrice(row)}</bdi>
                                        </output>
                                    </>
                                )}
                            </div>
                        </div>
                    ))}
                    {error && <p role="alert" className="text-sm font-bold text-red-700">{error}</p>}
                </div>
                <footer className="flex flex-wrap justify-end gap-2 border-t border-gray-100 p-4 sm:px-6">
                    {!item && <button type="button" onClick={() => setRows(current => [...current, makeDraft(family)])} className="me-auto inline-flex items-center gap-1 rounded-xl px-2 font-bold text-amber-700 hover:bg-amber-50"><Plus size={16} /> {t('special_request.add_row')}</button>}
                    <button type="button" onClick={onClose} className="rounded-xl px-3 font-bold text-gray-600 hover:bg-gray-100">{t('special_request.cancel')}</button>
                    <Button type="submit" className="bg-amber-500 text-white hover:bg-amber-600">{t('special_request.save')}</Button>
                </footer>
            </form>
        </div>
    );
};
