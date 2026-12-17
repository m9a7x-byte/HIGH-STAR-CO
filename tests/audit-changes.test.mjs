import test from 'node:test';
import assert from 'node:assert/strict';
import { getStructuredAuditChanges } from '../src/lib/auditChanges.ts';

test('order audit entries compare the submitted fields and only show changed product details', () => {
    const item = { id: 1, productId: 879, productCode: 'SV-08', productDimensions: '10 × 5 سم', quantityCartons: 17, unitPriceCarton: 42.90, unitPriceMeter: 0.72 };
    const before = { id: 76, total_amount: 11068.05, agent_name: 'Agent', items: [item] };
    const after = { total_amount: 11073.15, items: [{ ...item, id: 9, unitPriceCarton: 43.20 }] };
    assert.deepEqual(getStructuredAuditChanges(JSON.stringify(before), JSON.stringify(after), 'ORDERS')?.rows, [
        { path: ['total_amount'], before: 11068.05, after: 11073.15 },
        { path: ['items', 'SV-08 · 10 × 5 سم', 'unitPriceCarton'], before: 42.90, after: 43.20 }
    ]);
});

test('bulk snapshots match records by identity across reordering and preserve removed values', () => {
    const before = [{ id: 1, prices: { VIP: { pricePerMeter: 0.51 } } }, { id: 2, label: 'Unchanged' }];
    const after = [{ id: 2, label: 'Unchanged' }, { id: 1, prices: { VIP: { pricePerMeter: 0.52 } } }];
    assert.deepEqual(getStructuredAuditChanges(JSON.stringify(before), JSON.stringify(after), 'CATALOG')?.rows, [
        { path: ['#1', 'prices', 'VIP', 'pricePerMeter'], before: 0.51, after: 0.52 }
    ]);
    assert.deepEqual(getStructuredAuditChanges(JSON.stringify({ amount: 100 }), undefined, 'AGENTS')?.rows, [
        { path: ['amount'], before: 100, after: undefined }
    ]);
    assert.equal(getStructuredAuditChanges('40', '50', 'ORDERS'), null);
    assert.equal(getStructuredAuditChanges('{old description}', 'new description', 'STAFF'), null);
});

test('stable product line IDs survive reordering and label changes', () => {
    const oldLines = [
        { id: 1, productId: 879, productCode: 'SV-08', paintColor: 'old', quantityCartons: 1 },
        { id: 2, productId: 879, productCode: 'SV-08', paintColor: 'old', quantityCartons: 2 }
    ];
    const newLines = [oldLines[1], { ...oldLines[0], paintColor: 'new' }];
    assert.deepEqual(getStructuredAuditChanges(JSON.stringify(oldLines), JSON.stringify(newLines))?.rows, [
        { path: ['SV-08', 'paintColor'], before: 'old', after: 'new' }
    ]);
});

test('untrusted deep or oversized snapshots cannot exhaust the audit view', () => {
    const nested = '{"nested":'.repeat(5_000) + '0' + '}'.repeat(5_000);
    const tooLarge = JSON.stringify({ data: 'a'.repeat(410_000) });
    for (const text of [nested, tooLarge]) {
        assert.deepEqual(getStructuredAuditChanges(undefined, text), { rows: [], truncated: true });
    }
});
