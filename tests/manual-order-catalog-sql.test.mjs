import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migration = new URL('../supabase/migrations/20261217112215_guard_manual_order_catalog_snapshot.sql', import.meta.url);

test('the insert rejects intervening catalog changes and preserves explicitly selected prices', async () => {
    const db = new PGlite();
    const firstPrices = { 'عادي': { pricePerCarton: 42.90, pricePerMeter: 0.72 } };
    const line = { productId: 879, unitPriceCarton: 42.90, unitPriceMeter: 0.72, quantityCartons: 17 };
    const snapshot = (prices, saleMode = 'CARTON', metersPerCarton = 60) => ({
        879: { id: 879, prices, sale_mode: saleMode, meters_per_carton: metersPerCarton, category: 'SV' }
    });

    try {
        await db.exec(`
            CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA private;
            CREATE TABLE public.products (id bigint PRIMARY KEY, prices jsonb, sale_mode text, meters_per_carton numeric, category text);
            CREATE TABLE public.orders (id bigint GENERATED ALWAYS AS IDENTITY, items jsonb NOT NULL, is_manual boolean NOT NULL);
            ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
            CREATE POLICY read_catalog ON public.products FOR SELECT TO authenticated USING (true);
            CREATE POLICY edit_catalog ON public.products FOR UPDATE TO authenticated USING (true);
            GRANT SELECT, UPDATE ON public.products TO authenticated;
            GRANT SELECT, INSERT ON public.orders TO authenticated;
        `);
        await db.exec(readFileSync(migration, 'utf8'));
        await db.query("INSERT INTO public.products VALUES (879, $1, 'CARTON', 60, 'SV')", [firstPrices]);
        await db.exec('SET ROLE authenticated;');

        const save = (expected, item = line, manual = true) => db.query(
            'INSERT INTO public.orders (items, is_manual, manual_catalog_snapshot) VALUES ($1, $2, $3) RETURNING items, manual_catalog_snapshot',
            [[item], manual, expected]
        );

        await assert.rejects(save(snapshot(firstPrices), line, false), { code: '22023' });
        const secondPrices = { 'عادي': { pricePerCarton: 43.20, pricePerMeter: 0.72 } };
        await db.query('UPDATE public.products SET prices = $1 WHERE id = 879', [secondPrices]);
        await assert.rejects(save(snapshot(firstPrices)), { code: 'P4091' });
        assert.equal((await db.query('SELECT count(*)::int AS count FROM public.orders')).rows[0].count, 0);

        const kept = await save(snapshot(secondPrices));
        assert.deepEqual(kept.rows[0], { items: [line], manual_catalog_snapshot: null });
        const repriced = await save(snapshot(secondPrices), { ...line, unitPriceCarton: 43.20 });
        assert.equal(repriced.rows[0].items[0].unitPriceCarton, 43.20);

        await db.exec("UPDATE public.products SET sale_mode = 'PIECE', meters_per_carton = 0 WHERE id = 879");
        await assert.rejects(save(snapshot(secondPrices)), { code: 'P4091' });
        await assert.rejects(save(snapshot(secondPrices, 'PIECE', 0), { ...line, productId: 123 }), { code: 'P4091' });
        assert.equal((await save(null, line, false)).rows.length, 1);
        assert.equal((await save({}, { productId: -1, isSpecialRequest: true })).rows.length, 1);
    } finally {
        await db.close();
    }
});
