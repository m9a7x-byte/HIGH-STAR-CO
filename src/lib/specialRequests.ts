import type { OrderItem, SpecialRequestDetails } from '../types';

export const getSpecialRequestTitle = (item: Pick<OrderItem, 'isSpecialRequest' | 'specialRequestDetails'>) =>
    item.isSpecialRequest ? item.specialRequestDetails?.title : undefined;

export const getSpecialRequestUnit = (details?: SpecialRequestDetails) =>
    details?.family === 'STYROFOAM' ? (details.unit === 'METER' ? 'متر' : 'كارتون') : 'وحدة';

export const getSpecialRequestMeasurements = (details: SpecialRequestDetails | undefined, quantity: number) => {
    const isFoam = details?.family === 'STYROFOAM';
    const isMeter = isFoam && details.unit === 'METER';
    const equivalent = isFoam ? details.equivalent : undefined;
    return {
        looseMeters: isMeter ? quantity : 0,
        metersPerCarton: isMeter && equivalent ? quantity / equivalent : (!isMeter ? equivalent || 0 : 0),
        cartonMeters: isFoam && !isMeter ? quantity * (equivalent || 0) : 0,
        equivalentCartons: isMeter ? equivalent : undefined
    };
};

export const normalizeSpecialRequestDetails = (details: SpecialRequestDetails, quantity: number): SpecialRequestDetails => {
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('يرجى إدخال كمية أكبر من صفر');

    if (details.family === 'STYROFOAM') {
        const title = details.title.trim();
        if (!title || title.length > 120) throw new Error('عنوان الطلب مطلوب وبحد أقصى 120 حرفاً');
        if (details.unit !== 'CARTON' && details.unit !== 'METER') throw new Error('حدد وحدة طلب الفلين');
        const equivalent = details.equivalent;
        if (equivalent !== undefined && (!Number.isFinite(equivalent) || equivalent <= 0)) {
            throw new Error('الكمية المكافئة يجب أن تكون أكبر من صفر');
        }
        const { metersPerCarton, cartonMeters } = getSpecialRequestMeasurements(details, quantity);
        if (!Number.isFinite(metersPerCarton) || !Number.isFinite(cartonMeters)) throw new Error('الكمية المكافئة خارج النطاق');
        return { title, family: details.family, unit: details.unit, equivalent };
    }

    if (details.family !== 'ADHESIVE' && details.family !== 'PAINT') throw new Error('حدد نوع الطلب الخاص');
    return { family: details.family };
};
