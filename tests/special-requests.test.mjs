import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLineTotal } from '../src/lib/orderMoney.ts';
import { toOrderUpdateItem } from '../src/lib/orderItems.ts';
import { getCatalogCartCounts } from '../src/lib/productFamilies.ts';
import { getRequiredVehicles, getVehicleFillPercentage, isShippingLoadOverCapacity } from '../src/lib/shipping.ts';
import { getSpecialRequestMeasurements, getSpecialRequestTitle, getSpecialRequestUnit, normalizeSpecialRequestDetails } from '../src/lib/specialRequests.ts';

test('carton and meter requests price the selected quantity once', () => {
    const carton = normalizeSpecialRequestDetails({ title: ' Foam panel ', family: 'STYROFOAM', unit: 'CARTON', metersPerCarton: 12.5 }, 4);
    const meter = normalizeSpecialRequestDetails({ title: 'Foam strip', family: 'STYROFOAM', unit: 'METER', metersPerCarton: 12.5 }, 50);
    assert.equal(carton.title, 'Foam panel');
    assert.equal(getSpecialRequestMeasurements(carton, 4).cartonMeters, 50);
    assert.deepEqual(getSpecialRequestMeasurements(meter, 50), {
        looseMeters: 50, metersPerCarton: 12.5, cartonMeters: 0, equivalentCartons: 4
    });
    assert.equal(calculateLineTotal(4, 20), 80);
    assert.equal(calculateLineTotal(50, 1.6), 80);
});

test('the saved meters per carton recalculates the equivalent when the ordered quantity changes', () => {
    const details = normalizeSpecialRequestDetails({ title: 'Foam', family: 'STYROFOAM', unit: 'METER', metersPerCarton: 10 }, 200);
    assert.equal(getSpecialRequestMeasurements(details, 200).equivalentCartons, 20);
    assert.equal(getSpecialRequestMeasurements(details, 205).equivalentCartons, 20.5);
    assert.equal(getSpecialRequestMeasurements({ ...details, unit: 'CARTON' }, 20).cartonMeters, 200);
    assert.equal(getCatalogCartCounts({ '-1': { c: 205, specialRequestDetails: details } }, [], []).totalCartons, 20.5);
});

test('fractional carton conversions filling a vehicle exactly do not require another vehicle', () => {
    const details = { family: 'STYROFOAM', title: 'Foam', unit: 'METER', metersPerCarton: 0.29 };
    const load = getSpecialRequestMeasurements(details, 40.6).equivalentCartons;
    assert.ok(load > 140);
    assert.equal(isShippingLoadOverCapacity(load, 140), false);
    assert.equal(getRequiredVehicles(load, 140), 1);
    assert.equal(getVehicleFillPercentage(load, 140, 1), 100);
    assert.equal(getRequiredVehicles(140.01, 140), 2);
});

test('vehicle fill uses the combined capacity of all required vehicles', () => {
    assert.equal(getRequiredVehicles(719, 140), 6);
    assert.equal(getVehicleFillPercentage(719, 140, 6).toFixed(1), '85.6');
    assert.equal(getVehicleFillPercentage(719, 180, 4).toFixed(1), '99.9');
    assert.equal(getVehicleFillPercentage(719, 240, 3).toFixed(1), '99.9');
    assert.equal(getVehicleFillPercentage(0, 140, 0), 0);
});

test('optional conversion, legacy quantities and different material families retain their units', () => {
    const unmeasured = normalizeSpecialRequestDetails({ title: 'Foam', family: 'STYROFOAM', unit: 'METER' }, 10);
    assert.equal(getSpecialRequestMeasurements(unmeasured, 10).looseMeters, 10);
    assert.equal(getSpecialRequestMeasurements(unmeasured, 10).equivalentCartons, undefined);
    assert.equal(getSpecialRequestUnit(), 'وحدة');
    assert.equal(getSpecialRequestTitle({ isSpecialRequest: true }), undefined);
    assert.deepEqual(getSpecialRequestMeasurements({ ...unmeasured, equivalent: 3 }, 50), {
        looseMeters: 50, metersPerCarton: 50 / 3, cartonMeters: 0, equivalentCartons: 3
    });
    assert.equal(getSpecialRequestMeasurements({ ...unmeasured, unit: 'CARTON', equivalent: 12.5 }, 4).cartonMeters, 50);
    assert.deepEqual(getCatalogCartCounts({
        '-1': { c: 3, isSpecial: true },
        '-2': { c: 100, specialRequestDetails: { ...unmeasured, equivalent: 5 } },
        '-3': { c: 2, specialRequestDetails: { family: 'PAINT' } },
        '-4': { c: 4, specialRequestDetails: { family: 'ADHESIVE' } },
    }, [], []), { totalCartons: 8, totalBags: 4, totalBuckets: 2, totalPieces: 0 });
});

test('payment and order update payloads keep title, private note and conversion', () => {
    const details = { title: 'Foam', family: 'STYROFOAM', unit: 'CARTON', metersPerCarton: 2.5 };
    const item = {
        id: 1, productId: -1, productCode: 'Special', productDimensions: '-', quantityCartons: 4,
        quantityMeters: 0, unitPriceCarton: 10, unitPriceMeter: 0, totalPrice: 40, isSpecialRequest: true,
        specialRequestNote: 'Internal note', specialRequestDetails: details
    };
    assert.deepEqual(toOrderUpdateItem(item), { ...item, qCartons: 4, qMeters: 0 });
});

test('rejects empty titles and invalid quantities for categorized requests', () => {
    const foam = { title: 'Foam', family: 'STYROFOAM', unit: 'CARTON' };
    assert.throws(() => normalizeSpecialRequestDetails({ ...foam, title: ' ' }, 2));
    assert.throws(() => normalizeSpecialRequestDetails({ ...foam, equivalent: 0 }, 2));
    assert.throws(() => normalizeSpecialRequestDetails({ ...foam, equivalent: Infinity }, 2));
    assert.throws(() => normalizeSpecialRequestDetails({ ...foam, metersPerCarton: 0 }, 2));
    assert.throws(() => normalizeSpecialRequestDetails({ ...foam, unit: 'METER', metersPerCarton: Number.MIN_VALUE }, 200));
    assert.throws(() => normalizeSpecialRequestDetails({ family: 'PAINT' }, 0));
    assert.deepEqual(normalizeSpecialRequestDetails({ family: 'ADHESIVE' }, 2), { family: 'ADHESIVE' });
});
