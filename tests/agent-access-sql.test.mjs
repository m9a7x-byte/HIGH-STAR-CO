import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('agents cannot create money, forge paid invoices or send broadcasts; valid requests still notify staff', async () => {
  const db = new PGlite();
  const agent = '00000000-0000-0000-0000-000000000001', admin = '00000000-0000-0000-0000-000000000002';
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT current_setting('request.jwt.claim.sub',true)::uuid$$;
      CREATE TABLE profiles(id uuid PRIMARY KEY,role text,permissions text[],status text,deleted_at timestamptz,full_name text DEFAULT 'وكيل حقيقي',province text DEFAULT 'بغداد');
      CREATE FUNCTION private.current_profile_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$SELECT coalesce((SELECT role FROM public.profiles WHERE id=auth.uid() AND status='active' AND deleted_at IS NULL),'USER')$$;
      CREATE FUNCTION public.is_editor_v5() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT private.current_profile_role() IN ('SUPER_ADMIN','ADMIN','SUPERVISOR')$$;
      CREATE TABLE agent_details(id uuid PRIMARY KEY,current_balance numeric,agent_type text,is_frozen boolean,price_increase_percent numeric);
      CREATE TABLE products(id bigint PRIMARY KEY,prices jsonb,is_active boolean);
      CREATE TABLE wallet_transactions(id bigint GENERATED ALWAYS AS IDENTITY,agent_id uuid,amount numeric,payment_details jsonb);
      CREATE TABLE notifications(id bigint GENERATED ALWAYS AS IDENTITY,user_id uuid,title text,message text,type text,related_entity_id text,related_entity_type text);
      CREATE TABLE orders(id bigint GENERATED ALWAYS AS IDENTITY,agent_id uuid,agent_name text DEFAULT 'وكيل',agent_province text,is_manual boolean DEFAULT false,manual_by text,seen_by_admin boolean DEFAULT false,production_status text,payment_status text,paid_amount numeric DEFAULT 0,payment_history jsonb DEFAULT '[]',paid_at timestamptz,discount_value numeric DEFAULT 0,discount_type text DEFAULT 'FIXED',created_at timestamptz DEFAULT now(),items jsonb,total_amount numeric,sub_total_amount numeric,agent_edit_unlocked boolean DEFAULT false);
      ALTER TABLE agent_details ENABLE ROW LEVEL SECURITY; ALTER TABLE wallet_transactions ENABLE ROW LEVEL SECURITY; ALTER TABLE notifications ENABLE ROW LEVEL SECURITY; ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
      CREATE POLICY access_select ON agent_details FOR SELECT TO authenticated USING(id=auth.uid() OR is_editor_v5());
      CREATE POLICY access_update ON agent_details FOR UPDATE TO authenticated USING(id=auth.uid() OR is_editor_v5());
      CREATE POLICY access_select ON wallet_transactions FOR SELECT TO authenticated USING(agent_id=auth.uid() OR is_editor_v5());
      CREATE POLICY access_insert ON wallet_transactions FOR INSERT TO authenticated WITH CHECK(agent_id=auth.uid() OR is_editor_v5());
      CREATE POLICY access_select ON notifications FOR SELECT TO authenticated USING(user_id=auth.uid());
      CREATE POLICY access_insert ON notifications FOR INSERT TO authenticated WITH CHECK(true);
      CREATE POLICY access_orders ON orders FOR ALL TO authenticated USING(agent_id=auth.uid() OR is_editor_v5()) WITH CHECK(agent_id=auth.uid() OR is_editor_v5());
      GRANT USAGE ON SCHEMA public,private,auth TO authenticated; GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
      CREATE FUNCTION public.notify_admins_of_new_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$BEGIN INSERT INTO public.notifications(user_id,title) VALUES('${admin}','طلب جديد'); RETURN NEW; END$$;
      CREATE TRIGGER on_new_order_notify_admins AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION public.notify_admins_of_new_order();
      INSERT INTO profiles(id,role,permissions,status,deleted_at) VALUES('${agent}','AGENT','{}','active',NULL),('${admin}','ADMIN','{EDIT_SETTINGS,VIEW_ORDERS}','active',NULL),('00000000-0000-0000-0000-000000000003','ADMIN','{VIEW_ORDERS}','suspended',NULL);
      INSERT INTO agent_details VALUES('${agent}',50,'NORMAL',false,0);
      INSERT INTO products VALUES(1,'{"عادي":{"pricePerCarton":20,"pricePerMeter":2}}',true);
      INSERT INTO notifications(user_id,title) VALUES('${agent}','خاص'),('${admin}','خاص');
    `);
    await db.exec(readFileSync(new URL('../supabase/migrations/20261125081311_harden_agent_finance_and_notifications.sql', import.meta.url), 'utf8'));
    await db.exec(readFileSync(new URL('../supabase/migrations/20261125082405_agent_request_ownership_guards.sql', import.meta.url), 'utf8'));
    await db.exec(`SELECT set_config('request.jwt.claim.sub','${agent}',false); SET ROLE authenticated;`);
    assert.equal((await db.query('UPDATE agent_details SET current_balance=999 RETURNING id')).rows.length, 0);
    await assert.rejects(db.query('INSERT INTO wallet_transactions(agent_id,amount) VALUES($1,999)', [agent]), /row-level security/);
    await assert.rejects(db.query('INSERT INTO notifications(user_id,title) VALUES($1,$2)', [admin, 'غير مصرح']), /row-level security/);
    assert.equal((await db.query('DELETE FROM notifications WHERE user_id=$1 RETURNING id', [admin])).rows.length, 0);
    assert.equal((await db.query('DELETE FROM notifications WHERE user_id=$1 RETURNING id', [agent])).rows.length, 1);
    const line = { productId: 1, productCode: 'TEST', productSaleMode: 'CARTON', quantityCartons: 2, quantityMeters: 0, unitPriceCarton: 20, unitPriceMeter: 2, totalPrice: 40 };
    const insert = (paid = 0, total = 40, item = line) => db.query("INSERT INTO orders(agent_id,production_status,payment_status,paid_amount,items,total_amount,sub_total_amount) VALUES($1,'PENDING_TRANSFER','PENDING',$2,$3,$4,$4) RETURNING id", [agent, paid, [item], total]);
    const result = await insert();
    assert.equal(result.rows.length, 1);
    const normalized = await db.query("INSERT INTO orders(agent_id,agent_name,is_manual,manual_by,agent_edit_unlocked,production_status,payment_status,items,total_amount,sub_total_amount) VALUES($1,'اسم مزيف',true,'موظف',true,'PENDING_TRANSFER','PENDING',$2,40,40) RETURNING agent_name,is_manual,manual_by,agent_edit_unlocked", [agent, [line]]);
    assert.deepEqual(normalized.rows[0], { agent_name: 'وكيل حقيقي', is_manual: false, manual_by: null, agent_edit_unlocked: false });
    await assert.rejects(insert(100), /دفعة/);
    await assert.rejects(insert(0, 1), /مجموع/);
    await assert.rejects(insert(0, 2, { ...line, unitPriceCarton: 1, totalPrice: 2 }), /أسعار/);
    await assert.rejects(db.query("UPDATE orders SET paid_amount=10 WHERE id=$1", [result.rows[0].id]), /الدفعات/);
    await db.exec('RESET ROLE');
    assert.equal((await db.query("SELECT count(*) AS n FROM notifications WHERE title='طلب جديد'")).rows[0].n, 2);
    assert.equal(Number((await db.query('SELECT current_balance FROM agent_details')).rows[0].current_balance), 50);
    await db.exec(`SELECT set_config('request.jwt.claim.sub','${admin}',false); SET ROLE authenticated;`);
    const pricedSpecial = {
      id: 'priced', productId: -1, productCode: 'طلب خاص (إنتاج)', isSpecialRequest: true,
      specialRequestDetails: { family: 'STYROFOAM', title: 'Foam panel', unit: 'CARTON' },
      quantityCartons: 2, quantityMeters: 0, unitPriceCarton: 20, unitPriceMeter: 0, totalPrice: 40
    };
    await db.query('UPDATE orders SET items=$1, agent_edit_unlocked=true WHERE id=$2', [[pricedSpecial], result.rows[0].id]);
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [agent]);
    await db.exec('SET ROLE authenticated');
    const newSpecial = {
      ...pricedSpecial, id: 'new', productCode: 'طلب خاص 52317e31-1894-4b21-bca3-d413cc2388d1',
      specialRequestDetails: { family: 'STYROFOAM', title: 'Foam strip', unit: 'METER', metersPerCarton: 12.5 },
      specialRequestNote: 'Preview only',
      quantityCartons: 25, unitPriceCarton: 0, totalPrice: 0
    };
    const updateItems = items => db.query('UPDATE orders SET items=$1 WHERE id=$2 RETURNING items,total_amount', [items, result.rows[0].id]);
    await assert.rejects(updateItems([pricedSpecial, { ...newSpecial, productCode: pricedSpecial.productCode }]), /السعر المعتمد/);
    const accepted = (await updateItems([pricedSpecial, newSpecial])).rows[0];
    assert.deepEqual(accepted.items[1].specialRequestDetails, newSpecial.specialRequestDetails);
    assert.equal(accepted.items[1].specialRequestNote, 'Preview only');
    assert.equal(Number(accepted.total_amount), 40);
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [admin]);
    await db.exec('SET ROLE authenticated');
    assert.equal((await db.query('UPDATE agent_details SET current_balance=50 RETURNING id')).rows.length, 1);
    await db.query('INSERT INTO notifications(user_id,title) VALUES($1,$2)', [agent, 'مصرح']);
    await assert.rejects(db.query('INSERT INTO wallet_transactions(agent_id,amount,payment_details) VALUES($1,$2,$3)', [agent, 100, { reversal: { kind: 'order_charge_reversal' } }]), /القيد العكسي/);
  } finally { await db.close(); }
});
