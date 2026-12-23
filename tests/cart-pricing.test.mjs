import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPriceIncrease, getAdjustedProductPrices, getCatalogTierPrices, getCartProductPrices, getFoamCartonPrice, needsCartonPackReview } from '../src/lib/pricing.ts';

const categories = [{ name: 'T', type: 'STYROFOAM' }, { name: 'Glue', type: 'ADHESIVE' }, { name: 'Paint', type: 'PAINT' }];

test('agent edits retain approved custom prices and zero prices while new lines use the current catalog', () => {
  const product = { saleMode: 'CARTON', category: 'T', metersPerCarton: 10, prices: { NORMAL: { pricePerCarton: 20, pricePerMeter: 2 } } };
  const agent = { type: 'NORMAL', priceIncreasePercent: 15 };
  assert.equal(getCartProductPrices(product, agent, { unitPriceCarton: 52, unitPriceMeter: 5.2 }, true, categories).pricePerCarton, 52);
  assert.equal(getCartProductPrices(product, agent, {}, true, categories).pricePerCarton, 23);
  assert.equal(getCartProductPrices(product, agent, { unitPriceCarton: 0, unitPriceMeter: 0 }, true, categories).pricePerCarton, 0);
  assert.equal(getCartProductPrices({ ...product, saleMode: 'PIECE' }, agent, { productSaleMode: 'CARTON', unitPriceCarton: 52, unitPriceMeter: 5.2 }, false, categories).pricePerCarton, 52);
});

const foam = {
  code: 'T-01', category: 'T', saleMode: 'CARTON', metersPerCarton: 24,
  prices: {
    'عادي': { pricePerMeter: 1.6, pricePerCarton: 38.28 },
    VIP: { pricePerMeter: 1.45, pricePerCarton: 34.8 }
  }
};

test('foam cartons use the selected meter rate and current carton capacity for each tier', () => {
  assert.deepEqual(getCatalogTierPrices(foam, 'عادي', categories), { pricePerMeter: 1.6, pricePerCarton: 38.4 });
  assert.deepEqual(getCatalogTierPrices(foam, 'VIP', categories), { pricePerMeter: 1.45, pricePerCarton: 34.8 });
  assert.equal(getCatalogTierPrices({ ...foam, metersPerCarton: 32 }, 'عادي', categories).pricePerCarton, 51.2);
  const marked = getAdjustedProductPrices(foam, { type: 'VIP', priceIncreasePercent: 5 }, categories);
  assert.deepEqual(marked, { pricePerMeter: 1.52, pricePerCarton: 36.48, increasePercent: 5 });
  assert.equal(applyPriceIncrease(0.95, 10), 1.05);
  assert.equal(getFoamCartonPrice(3.335, 3), 10.01);
});

test('piece, adhesive, paint and unclassified products retain their explicit unit price', () => {
  for (const change of [{ saleMode: 'PIECE' }, { category: 'Glue' }, { category: 'Paint' }, { category: 'unknown' }]) {
    assert.equal(getCatalogTierPrices({ ...foam, ...change }, 'عادي', categories).pricePerCarton, 38.28);
  }
});

test('unverified carton packing allows meter quotes and preserves approved historical prices', () => {
  for (const change of [{ metersPerCarton: 0 }, { cartonPackNeedsReview: true }]) {
    const product = { ...foam, ...change };
    assert.equal(needsCartonPackReview(product, categories), true);
    assert.deepEqual(getCatalogTierPrices(product, 'عادي', categories), { pricePerMeter: 1.6, pricePerCarton: 0 });
    const previous = getCartProductPrices(product, { type: 'عادي' }, { unitPriceCarton: 45.6, unitPriceMeter: 1.9 }, true, categories);
    assert.deepEqual(previous, { pricePerMeter: 1.9, pricePerCarton: 45.6, increasePercent: 0 });
  }
});
