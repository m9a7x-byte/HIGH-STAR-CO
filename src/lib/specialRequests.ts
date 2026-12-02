import type { OrderItem, SpecialRequestDetails } from '../types';

export const getSpecialRequestTitle = (item: Pick<OrderItem, 'isSpecialRequest' | 'specialRequestDetails'>) =>
    item.isSpecialRequest ? item.specialRequestDetails?.title : undefined;

export const getSpecialRequestUnit = (details?: SpecialRequestDetails) =>
    details?.family === 'STYROFOAM' ? (details.unit === 'METER' ? 'متر' : 'كارتون') : 'وحدة';

export const getSpecialRequestMeasurements = (details: SpecialRequestDetails | undefined, quantity: number) => {
    const foam = details?.family === 'STYROFOAM' ? details : undefined;
    const isMeter = foam?.unit === 'METER';
    const legacyEquivalent = foam?.equivalent;
    // Old meter lines stored the resulting carton count, while old carton lines stored the ratio.
    const metersPerCarton = foam?.metersPerCarton ?? (legacyEquivalent
        ? (isMeter ? quantity / legacyEquivalent : legacyEquivalent)
        : 0);
    return {
        looseMeters: isMeter ? quantity : 0,
        metersPerCarton,
        cartonMeters: foam?.unit === 'CARTON' ? quantity * metersPerCarton : 0,
        equivalentCartons: isMeter && metersPerCarton > 0
            ? (foam.metersPerCarton === undefined ? legacyEquivalent : quantity / metersPerCarton)
            : undefined
    };
};

export const normalizeSpecialRequestDetails = (details: SpecialRequestDetails, quantity: number): SpecialRequestDetails => {
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('يرجى إدخال كمية أكبر من صفر');

    if (details.family === 'STYROFOAM') {
        const title = details.title.trim();
        if (!title || title.length > 120) throw new Error('عنوان الطلب مطلوب وبحد أقصى 120 حرفاً');
        if (details.unit !== 'CARTON' && details.unit !== 'METER') throw new Error('حدد وحدة طلب الفلين');
        const conversion = details.metersPerCarton ?? details.equivalent;
        if (conversion !== undefined && (!Number.isFinite(conversion) || conversion <= 0)) {
            throw new Error('قيمة الأمتار في الكارتون يجب أن تكون أكبر من صفر');
        }
        const { metersPerCarton, cartonMeters, equivalentCartons } = getSpecialRequestMeasurements(details, quantity);
        const converted = details.unit === 'METER' ? equivalentCartons : cartonMeters;
        if (conversion !== undefined && (!Number.isFinite(metersPerCarton) || !converted || !Number.isFinite(converted))) {
            throw new Error('الكمية المكافئة خارج النطاق');
        }
        const conversionData = details.metersPerCarton !== undefined
            ? { metersPerCarton: details.metersPerCarton }
            : { equivalent: details.equivalent };
        return { title, family: details.family, unit: details.unit, ...conversionData };
    }

    if (details.family !== 'ADHESIVE' && details.family !== 'PAINT') throw new Error('حدد نوع الطلب الخاص');
    return { family: details.family };
};
