import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const readMigration = name => readFileSync(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
const agentId = '00000000-0000-0000-0000-000000000001';
const prices = (meter, carton, vipMeter = 1.45, vipCarton = 34.8) => ({
    عادي: { pricePerMeter: meter, pricePerCarton: carton }, VIP: { pricePerMeter: vipMeter, pricePerCarton: vipCarton }
});

test('metered cartons stay consistent through imports, edits, quote changes and ordering', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            create role anon; create role authenticated;
            create schema private; create schema auth;
            create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.user', true),'')::uuid $$;
            create function public.is_editor_v5() returns boolean language sql stable as $$ select false $$;
            create function private.current_profile_role() returns text language sql stable as $$ select 'AGENT'::text $$;
            create table public.products(id integer primary key, code text, category text, sale_mode text, meters_per_carton numeric, prices jsonb, is_active boolean default true);
            create table public.categories(name text primary key, type text);
            create table public.agent_details(id uuid primary key, agent_type text, is_frozen boolean, price_increase_percent numeric);
            create table public.orders(id integer generated always as identity primary key, agent_id uuid, items jsonb, is_manual boolean,
                production_status text default 'PENDING_PAYMENT', payment_status text default 'PENDING', paid_amount numeric default 0,
                payment_history jsonb default '[]', paid_at timestamptz, discount_value numeric default 0, discount_type text default 'FIXED',
                created_at timestamptz default now(), sub_total_amount numeric, total_amount numeric);
            insert into public.categories values ('T','STYROFOAM'),('paint','PAINT'),('glue','ADHESIVE');
        `);
        const add = (id, category, mode, pack, rate) => db.query(
            'insert into public.products(id,code,category,sale_mode,meters_per_carton,prices) values ($1,$2,$3,$4,$5,$6)',
            [id, 'T-' + id, category, mode, pack, rate]);
        const product = async id => (await db.query('select * from public.products where id=$1', [id])).rows[0];
        const rate = async id => (await product(id)).prices.عادي.pricePerCarton;
        await add(1,'T','CARTON',24,prices(1.60,38.28));
        await add(2,'T','CARTON',1,prices(1.52,59.40,1.38,54));
        await add(3,'T','CARTON',0,prices(1.87,0,1.7,0));
        const unitPrice = prices(0,13.15,0,11.5);
        await add(4,'paint','CARTON',1,unitPrice);
        await add(5,'glue','CARTON',80,unitPrice);
        await add(6,'T','PIECE',0,unitPrice);
        const line = (id, carton, meter, quantity = 1, meters = 0) => ({
            productId: id, productCode: 'T-' + id, quantityCartons: quantity, quantityMeters: meters,
            unitPriceCarton: carton, unitPriceMeter: meter, totalPrice: quantity * carton + meters * meter
        });
        const legacy = [line(2,59.4,1.52,2), line(1,38.28,1.60)];
        await db.query('insert into orders(agent_id,items,is_manual) values ($1,$2,false)', [agentId, legacy]);
        const issued = {...line(1,26,1.25,2,3),id:101,productSaleMode:'CARTON',productMetersPerCarton:20};
        const corrected = {...issued,unitPriceCarton:25,totalPrice:53.75};
        const seedInvoice = async lines => (await db.query(
            `insert into orders(agent_id,items,is_manual,discount_type,discount_value,sub_total_amount,total_amount)
             values ($1,$2,true,'PERCENT',10,$3,round($3::numeric * 0.9,2)) returning id`,
            [agentId,lines,lines.reduce((sum,item) => sum + item.totalPrice,0)])).rows[0].id;
        const issuedOrder = await seedInvoice([issued]);
        const marked = {...issued,priceAdjustmentNote:'زيادة 5%'};
        const markedOrder = await seedInvoice([marked]);
        const manual = {...issued,id:102,priceAdjustmentNote:'سعر يدوي'};
        const mixedOrder = await seedInvoice([issued,manual]);
        const paint = {...issued,productId:4,productCode:'T-4'};
        const paintOrder = await seedInvoice([paint]);
        const meterOnly = {...issued,quantityCartons:0,totalPrice:3.75};
        const meterOrder = await seedInvoice([meterOnly]);
        await db.exec(readMigration('20261217112215_guard_manual_order_catalog_snapshot.sql'));
        await db.exec(readMigration('20261223091018_enforce_foam_carton_pricing.sql'));
        await db.exec(readMigration('20261223091736_verify_new_staff_order_rates.sql'));
        await db.exec(readMigration('20261223131710_allow_historical_carton_corrections.sql'));
        await db.query("insert into agent_details values ($1,'NORMAL',false,0)",[agentId]);
        await db.exec('create trigger capture_order_product_units before insert or update of items on orders for each row execute function private.capture_order_product_units()');
        await db.exec('create trigger validate_agent_order_finance before insert or update on orders for each row execute function private.validate_agent_order_finance()');
        const repair = (id,items,subtotal,total,discount=10) => db.query(
            'update orders set items=$1,sub_total_amount=$2,total_amount=$3,discount_value=$4 where id=$5',
            [items,subtotal,total,discount,id]);
        // The historic pack and meter both differ from the current catalog. No other line
        // fields, receipt details, discount, or extension may be changed by this exception.
        for (const item of [
            {...corrected,id:102}, {...corrected,quantityCartons:3,totalPrice:78.75},
            {...corrected,unitPriceMeter:1.1,unitPriceCarton:22,totalPrice:47.3},
            {...corrected,unitPriceCarton:24.99}, {...corrected,totalPrice:53.74}
        ]) await assert.rejects(repair(issuedOrder,[item],item.totalPrice,Math.round(item.totalPrice*90)/100),{code:'P4091'});
        await assert.rejects(repair(issuedOrder,[corrected,corrected],107.50,96.75),{code:'P4091'});
        await assert.rejects(repair(mixedOrder,[manual,corrected],109.50,98.55),{code:'P4091'});
        await assert.rejects(repair(mixedOrder,[corrected,{...manual,totalPrice:50}],103.75,93.38),{code:'P4091'});
        await assert.rejects(repair(issuedOrder,[corrected],53.75,53.75,0),{code:'P4091'});
        await assert.rejects(repair(issuedOrder,[corrected],53.75,48.37),{code:'P4091'});
        await assert.rejects(repair(markedOrder,[{...corrected,priceAdjustmentNote:marked.priceAdjustmentNote}],53.75,48.38),{code:'P4091'});
        await assert.rejects(repair(paintOrder,[{...paint,unitPriceCarton:25,totalPrice:53.75}],53.75,48.38),{code:'P4091'});
        await assert.rejects(repair(meterOrder,[{...meterOnly,unitPriceCarton:25}],3.75,3.38),{code:'P4091'});
        await db.query("select set_config('test.user',$1,false)",[agentId]);
        await assert.rejects(repair(issuedOrder,[corrected],53.75,48.38),/لا يمكن للوكيل/);
        await db.query("select set_config('test.user','',false)");
        await repair(issuedOrder,[corrected],53.75,48.38);
        await repair(mixedOrder,[corrected,manual],109.50,98.55);
        assert.deepEqual((await db.query('select items from orders where id=$1',[mixedOrder])).rows[0].items,[corrected,manual]);
        assert.deepEqual((await db.query('select items,discount_value,total_amount from orders where id=$1',[issuedOrder])).rows[0],
            {items:[corrected],discount_value:'10',total_amount:'48.38'});
        assert.equal(await rate(1),38.4);
        assert.deepEqual((await db.query('select items from orders where id=1')).rows[0].items,legacy);
        assert.equal((await product(2)).carton_pack_needs_review,true);
        assert.equal((await product(3)).carton_pack_needs_review,true);
        assert.equal(await rate(2),59.4);
        for (const id of [4,5,6]) assert.deepEqual((await product(id)).prices,unitPrice);
        await db.query('update orders set items=$1 where id=1', [[line(2,59.4,1.52)]]);
        const unknownPack = (await db.query('select items from orders where id=1')).rows[0].items[0];
        assert.equal(unknownPack.productSaleMode,'CARTON');
        assert.equal(Object.hasOwn(unknownPack,'productMetersPerCarton'),false);
        await assert.rejects(db.query('update orders set items=$1 where id=1', [[line(2,59.4,1.52),line(2,59.4,1.52)]]),{code:'22023'});
        const save = (item, manual = false, snapshot = null) => db.query(
            'insert into orders(agent_id,items,is_manual,sub_total_amount,total_amount,manual_catalog_snapshot) values($1,$2,$3,$4,$4,$5) returning id',
            [agentId,[item],manual,item.totalPrice,snapshot]);
        await assert.rejects(save(line(1,38.28,1.60),true),{code:'P4091'});
        await save({...line(1,38.28,1.60),priceAdjustmentNote:'سعر يدوي'},true);
        for (const id of [2,3]) await assert.rejects(save(line(id,0,1,1),true),{code:'22023'});
        await db.query('update products set prices=prices where id=2');
        assert.equal((await product(2)).carton_pack_needs_review,true);
        const row = await product(1);
        const snapshot = {id:1,prices:row.prices,sale_mode:'CARTON',meters_per_carton:24,category:'T'};
        await save(line(1,38.4,1.60),true,{1:snapshot});
        await save(line(1,38.4,1.60),true,{1:{...snapshot,carton_pack_needs_review:false}});
        await assert.rejects(save(line(1,38.4,1.60),true,{1:{...snapshot,carton_pack_needs_review:true}}),{code:'P4091'});
        const historicLine = {...line(1,38.4,1.60),id:987,productSaleMode:'CARTON',productMetersPerCarton:24};
        const staffOrder = (await save(historicLine,true)).rows[0].id;
        const editStaff = lines => db.query('update orders set items=$1 where id=$2', [lines,staffOrder]);
        await db.query('update products set prices=$1 where id=1',[prices(2,48)]);
        // Current pack still matches. Only a fresh at-save meter check catches this quote.
        await assert.rejects(save(line(1,38.4,1.60),true),{code:'P4091'});
        await editStaff([{...historicLine,quantityCartons:2,totalPrice:76.8}]);
        await assert.rejects(editStaff([historicLine,{...historicLine,id:988}]),{code:'P4091'});
        await editStaff([historicLine,{...line(1,48,2),id:988}]);
        // Replacing an existing ID with the same product after a pack change is a new purchase.
        await db.query('update products set meters_per_carton=12 where id=1');
        await assert.rejects(editStaff([{...line(1,24,2),id:991,productSaleMode:'CARTON',productMetersPerCarton:24}]),{code:'P4091'});
        await editStaff([{...line(1,24,2),id:991,productSaleMode:'CARTON',productMetersPerCarton:12}]);
        const captured = (await db.query('select items from orders where id=$1',[staffOrder])).rows[0].items[0];
        assert.equal(captured.productMetersPerCarton,12);
        const verifiedExtra = {...captured,...line(1,26.4,2.2),priceAdjustmentNote:'زيادة 10%'};
        await assert.rejects(editStaff([{...verifiedExtra,catalogPricingSource:'catalog'}]),{code:'P4091'});
        await editStaff([verifiedExtra]);
        await db.query('update products set meters_per_carton=24 where id=1');
        await db.query('update products set prices=$1 where id=1',[prices(1.60,38.4)]);
        await db.query("update agent_details set agent_type='VIP'");
        await assert.rejects(save(line(1,38.4,1.60),true),{code:'P4091'});
        await save(line(1,34.8,1.45),true);
        await db.query("update agent_details set agent_type='NORMAL',price_increase_percent=7");
        await assert.rejects(save(line(1,38.4,1.60),true),{code:'P4091'});
        await assert.rejects(save({...line(1,38.4,1.60),priceAdjustmentNote:'زيادة 3%'},true),{code:'P4091'});
        await save({...line(1,38.4,1.60),priceAdjustmentNote:'سعر يدوي - زيادة 3%'},true);
        await save({...line(1,41.04,1.71),priceAdjustmentNote:'زيادة 7%'},true);
        await db.query("select set_config('test.user',$1,false)",[agentId]);
        // 1.60 * 1.07 => 1.71 per meter, 41.04 per carton (not independently rounded 41.09).
        await assert.rejects(save(line(1,41.09,1.71)),/أسعار المادة/);
        const existing = (await save(line(1,41.04,1.71))).rows[0].id;
        await save(line(2,0,1.63,0,1));
        await save(line(2,63.56,1.63,0,1));
        await assert.rejects(save(line(2,63.56,1.52,0,1)),/أسعار المادة/);
        await assert.rejects(save({...line(1,41.04,1.71),productSaleMode:'PIECE'}),{code:'P4091'});
        await assert.rejects(save({...line(1,41.04,1.71),productMetersPerCarton:12}),{code:'P4091'});
        await assert.rejects(save(line(2,0,1.63,1,0)),{code:'22023'});
        await db.query('update agent_details set agent_type=\'VIP\', price_increase_percent=0');
        await save(line(1,34.80,1.45));
        await db.query('update products set meters_per_carton=10 where id=1');
        await save(line(1,14.5,1.45));
        const historical = line(1,41.04,1.71,2);
        await db.query('update orders set items=$1, sub_total_amount=$2, total_amount=$2 where id=$3',[[historical],historical.totalPrice,existing]);
        await db.query('update products set prices=$1 where id=1',[prices(1.005,0,2.005,0)]);
        assert.equal(await rate(1),10.05);
        await db.query('update products set meters_per_carton=1 where id=1');
        assert.equal(await rate(1),1.01);
        await db.query('update products set meters_per_carton=36 where id=3');
        assert.equal((await product(3)).carton_pack_needs_review,false);
        assert.equal(await rate(3),67.32);
        await db.query('update products set carton_pack_needs_review=false where id=2');
        assert.equal(await rate(2),1.52);
        await add(7,'T','CARTON',20,prices(1.6,0,1.45,0));
        assert.equal(await rate(7),32);
        await assert.rejects(add(8,'T','CARTON',20,{VIP:{}}),{code:'22023'});
    } finally {
        await db.close();
    }
});
