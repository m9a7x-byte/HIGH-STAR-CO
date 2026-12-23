import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import * as money from '../src/lib/orderMoney.ts';
import * as movements from '../src/lib/agentMovements.ts';
import * as productFamilies from '../src/lib/productFamilies.ts';
import * as pricing from '../src/lib/pricing.ts';

function service({ status = 'active', deleted_at = null, failSave = false } = {}) {
  const calls = []; let written = false;
  const user = { id: 'user', fullName: 'Test', email: 'test@example.invalid', role: 'ADMIN', status, deleted_at, agentDetails: { currentBalance: 50 } };
  const supabase = { auth: {
    getSession: async () => ({ data: { session: { user: { id: 'user' } } } }),
    getUser: async () => ({ data: { user: { id: 'user' } } }),
    signInWithPassword: async () => ({ data: { user: { id: 'user' } } }),
    signOut: async () => { calls.push('signOut'); return {}; }
  }, from(table) {
    const query = { select: () => query, eq: () => query, neq: () => query, order: () => query,
      update: payload => { written = true; calls.push({ table, payload }); return query; },
      insert: payload => { written = true; calls.push({ table, payload }); return query; },
      single: async () => ({ data: written && table === 'orders' ? { id: 50, agent_id: 'user' } : user, error: failSave && written ? new Error('save failed') : null }),
      maybeSingle: async () => ({ data: { id: 'user' }, error: failSave ? new Error('save failed') : null }),
      then: resolve => Promise.resolve({ data: [], error: failSave && written ? new Error('save failed') : null }).then(resolve)
    }; return query;
  }, rpc: async (name, args) => { calls.push({ rpc: name, args }); return { error: failSave ? new Error('save failed') : null }; } };
  const source = readFileSync(new URL('../src/lib/db.ts', import.meta.url), 'utf8').replace('this.init().catch(console.error);', '').replaceAll('import.meta.env', '({})');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const enums = new Proxy({}, { get: (_, key) => key });
  const deps = { './supabase': { supabase }, '../types': { UserRole: enums, ProductionStatus: enums, PaymentStatus: enums }, './orderMoney': money, './agentMovements': movements,
    './factoryMaterials': { legacyFactoryMaterials: [] }, './productFamilies': productFamilies, './pricing': pricing };
  const exports = {}; new Function('require', 'exports', outputText)(name => deps[name] || {}, exports);
  const db = exports.db; db.users = [user]; db.notify = () => {}; db.init = async () => {}; db.logActivity = async () => {}; db.generateUUID = () => 'session'; db.mapOrder = o => ({ ...o });
  db.fetchUsers = async () => { calls.push('fetchUsers'); db.users = [user]; };
  db.fetchOrders = async () => {}; db.fetchWalletTransactions = async () => {};
  return { db, calls, user };
}

test('inactive profiles cannot log in or restore a cached session', async () => {
  for (const options of [{ status: 'suspended' }, { deleted_at: '2026-01-01' }]) {
    const { db, calls } = service(options);
    await assert.rejects(db.login('test@example.invalid', 'password'), /موقوف|محذوف|متاح/);
    assert.ok(calls.includes('signOut'));
    assert.equal(await db.restoreSession(), null);
  }
});

test('restoration always refreshes profile and logout clears notifications across accounts', async () => {
  const { db, calls } = service();
  await db.restoreSession(); assert.ok(calls.includes('fetchUsers'));
  db.notifications = [{ id: 'private' }]; db.shownNotifications.add('private');
  await db.logout(); assert.deepEqual(db.notifications, []); assert.equal(db.shownNotifications.size, 0);
});

test('profile and notification failures propagate without showing false local success', async () => {
  const { db } = service({ failSave: true });
  await assert.rejects(db.updateProfile('user', { fullName: 'New' }), /save failed/);
  db.notifications = [{ id: '1', isRead: false }];
  await assert.rejects(db.markNotificationAsRead('1'), /save failed/);
  assert.equal(db.notifications[0].isRead, false);
});

test('a new unpaid request never writes the wallet or overwrites a cached balance', async () => {
  const { db, calls } = service();
  await db.createOrder('user', [{ productId: -1, isSpecial: true, qCartons: 1, qMeters: 0 }], 0);
  assert.equal(calls.filter(c => c?.table && c.table !== 'orders').length, 0);
  assert.equal(db.users[0].agentDetails.currentBalance, 50);
});

test('completed order edits use the atomic RPC and never perform separate wallet writes', async () => {
  const { db, calls } = service();
  db.orders = [{ id: 34, agentId: 'user', totalAmount: 100, paidAmount: 0, productionStatus: 'COMPLETED', items: [], paymentHistory: [] }];
  await db.updateOrder('user', 34, [{ productId: -1, isSpecialRequest: true, qCartons: 1, qMeters: 0, unitPriceCarton: 120, unitPriceMeter: 0 }], 0, 0, 'FIXED');
  assert.equal(calls[0].rpc, 'save_staff_order_edit');
  assert.equal(calls[0].args.p_changes.total_amount, 120);
  assert.equal(calls.some(c => c?.table), false);
});

test('manual requests insert final prices and discount once, without a second repricing update', async () => {
  const { db, calls } = service();
  await db.createOrder('user', [{ productId: -1, isSpecial: true, qCartons: 2, qMeters: 0 }], 0, true, 'Test', 'user', {
    items: [{ unitPriceCarton: 20, unitPriceMeter: 0 }], discountValue: 10, discountType: 'PERCENT'
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.total_amount, 36);
  assert.equal(calls[0].payload.sub_total_amount, 40);
  assert.equal(calls[0].payload.items[0].unitPriceCarton, 20);
});

test('manual orders preserve mixed foam quantities and prices through the database trigger', async () => {
  const { db, calls, user } = service();
  user.agentDetails.type = 'عادي';
  db.categories = [{ name: 'فلين', type: 'STYROFOAM' }];
  const item = (id, saleMode, metersPerCarton, pricePerCarton, pricePerMeter) => ({
    id, code: `FOAM-${id}`, category: 'فلين', saleMode, metersPerCarton,
    prices: { 'عادي': { pricePerCarton, pricePerMeter } }
  });
  db.products = [
    item(1, 'PIECE', 0, 20, 0),
    item(2, 'CARTON', 10, 24.04, 2.4),
    item(3, 'CARTON', 10, 19, 2.75),
    item(4, 'CARTON', 10, 20, 2)
  ];
  const foam = [
    { productId: 1, qCartons: 4, qMeters: 0 },
    { productId: 2, qCartons: 2, qMeters: 3.25 },
    { productId: 3, qCartons: 0, qMeters: 2.5 },
    { productId: 4, qCartons: 1, qMeters: 0 }
  ];
  const catalogSnapshot = Object.fromEntries(db.products.map(product => [product.id, {
    id: product.id, prices: product.prices, sale_mode: product.saleMode,
    meters_per_carton: product.metersPerCarton, category: product.category
  }]));
  const manualPricing = { discountValue: 0, discountType: 'FIXED', catalogSnapshot, items: db.products.map(product => ({
    unitPriceCarton: product.prices['عادي'].pricePerCarton, unitPriceMeter: product.prices['عادي'].pricePerMeter
  })) };
  for (const invalidPiece of [{ ...foam[0], qCartons: 2.5 }, { ...foam[0], qMeters: 1 }]) {
    await assert.rejects(db.createOrder(user.id, [invalidPiece, ...foam.slice(1)], 0, true, 'Test', user.id, manualPricing));
  }
  assert.equal(calls.length, 0);
  await db.createOrder(user.id, foam, 0, true, 'Test', user.id, manualPricing);
  const [{ payload }] = calls;
  assert.equal(payload.total_amount, 162.76);
  assert.deepEqual(payload.manual_catalog_snapshot, catalogSnapshot);

  const sql = new PGlite();
  try {
    await sql.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA private;
      CREATE TABLE products(id bigint PRIMARY KEY, meters_per_carton numeric, prices jsonb, category text);
      CREATE TABLE orders(id bigint PRIMARY KEY, items jsonb, total_amount numeric, is_manual boolean);`);
    await sql.exec(readFileSync(new URL('../supabase/migrations/20261108123547_add_foam_piece_sale_mode.sql', import.meta.url), 'utf8'));
    await sql.exec(readFileSync(new URL('../supabase/migrations/20261217112215_guard_manual_order_catalog_snapshot.sql', import.meta.url), 'utf8'));
    for (const product of db.products) {
      await sql.query('INSERT INTO products VALUES ($1,$2,$3,$4,$5)', [product.id, product.metersPerCarton, product.prices, product.category, product.saleMode]);
    }
    await sql.query('INSERT INTO orders VALUES (1,$1,$2,true,$3)', [JSON.stringify(payload.items), payload.total_amount, payload.manual_catalog_snapshot]);
    const [{ items, amount }] = (await sql.query('SELECT items,total_amount::float8 AS amount FROM orders WHERE id = 1')).rows;
    assert.equal(amount, 162.76);
    assert.deepEqual(items.map(i => [i.productSaleMode, i.productMetersPerCarton, i.quantityCartons, i.quantityMeters, i.unitPriceMeter, i.totalPrice]),
      [['PIECE', 0, 4, 0, 0, 80], ['CARTON', 10, 2, 3.25, 2.4, 55.88], ['CARTON', 10, 0, 2.5, 2.75, 6.88], ['CARTON', 10, 1, 0, 2, 20]]);
    await assert.rejects(sql.exec("UPDATE orders SET items=jsonb_set(items,'{0,quantityCartons}','4.5')"), /whole piece count/);
    await assert.rejects(sql.exec("UPDATE orders SET items=jsonb_set(items,'{0,quantityMeters}','2')"), /whole piece count/);
    await sql.exec("UPDATE products SET meters_per_carton=12 WHERE id=2; UPDATE orders SET items=jsonb_set(items,'{1,totalPrice}','50')");
    assert.equal((await sql.query("SELECT items->1->>'productMetersPerCarton' AS meters FROM orders")).rows[0].meters, '10');
  } finally {
    await sql.close();
  }
});

test('new agent orders snapshot carton rates derived from the current tier and current pack', async () => {
  const { db, calls, user } = service();
  user.agentDetails.type = 'عادي';
  db.categories = [{ name: 'T', type: 'STYROFOAM' }];
  db.products = [{ id: 41, code: 'T-01', dimensions: '15 سم', category: 'T', saleMode: 'CARTON', metersPerCarton: 24,
    prices: { 'عادي': { pricePerMeter: 1.60, pricePerCarton: 38.28 } } }];
  await db.createOrder('user', [{ productId: 41, qCartons: 1, qMeters: 2.5 }], 0);
  const [line] = calls[0].payload.items;
  assert.deepEqual([line.productMetersPerCarton, line.unitPriceMeter, line.unitPriceCarton, line.totalPrice], [24, 1.6, 38.4, 42.4]);
  db.products[0].cartonPackNeedsReview = true;
  await assert.rejects(() => db.createOrder('user', [{ productId: 41, qCartons: 1, qMeters: 0 }], 0), /تأكيد/);
  assert.equal(calls.length, 1);
  await db.createOrder('user', [{ productId: 41, qCartons: 0, qMeters: 2 }], 0);
  assert.deepEqual([calls[1].payload.items[0].unitPriceCarton, calls[1].payload.total_amount], [0, 3.2]);
});

test('quantity edits preserve the sold pack and legacy lines without a packing snapshot', async () => {
  const { db, calls } = service();
  db.categories = [{ name: 'T', type: 'STYROFOAM' }];
  db.products = [{ id: 41, code: 'SV-02', category: 'T', saleMode: 'CARTON', metersPerCarton: 32 }];
  const original = { id: 85, productId: 41, productCode: 'SV-02', productSaleMode: 'CARTON', productMetersPerCarton: 24,
    quantityCartons: 1, quantityMeters: 0, unitPriceCarton: 45.6, unitPriceMeter: 1.9, totalPrice: 45.6 };
  const legacy = { ...original, id: 86 };
  delete legacy.productMetersPerCarton;
  db.orders = [{ id: 34, agentId: 'user', totalAmount: 91.2, paidAmount: 0, productionStatus: 'PENDING_TRANSFER',
    items: [original, legacy], paymentHistory: [] }];
  await db.updateOrder('user', 34, [original, legacy].map(line => ({ ...line, qCartons: 2, qMeters: 0 })), 0, 0, 'FIXED', { expectedOrder: db.orders[0] });
  const items = calls[0].args.p_changes.items;
  assert.deepEqual(items.map(line => [line.id, line.productMetersPerCarton, line.unitPriceCarton, line.totalPrice]),
    [[85, 24, 45.6, 91.2], [86, undefined, 45.6, 91.2]]);
});
