import test from 'node:test';
import assert from 'node:assert/strict';
import { logisticsDay, logisticsTimestamp } from '../src/lib/logisticsDates.ts';

test('editing a supplier invoice after Baghdad midnight retains its business day and exact timestamp', () => {
    const original = '2026-12-21T22:08:00.123Z';
    assert.equal(logisticsDay(original), '2026-12-22');
    assert.equal(logisticsTimestamp('2026-12-22', original), original);
});

test('changing a shipment day preserves its Baghdad time across a month boundary', () => {
    assert.equal(logisticsTimestamp('2027-01-01', '2026-12-21T22:08:00.000Z'), '2026-12-31T22:08:00.000Z');
});
