import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = readFileSync(new URL('../supabase/migrations/20261220120034_cancel_paid_order.sql', import.meta.url), 'utf8');
const productionStatusMigration = readFileSync(new URL('../supabase/migrations/20261124125814_safe_order_status_transitions.sql', import.meta.url), 'utf8');
const cashier = '00000000-0000-0000-0000-000000000001';
const editor = '00000000-0000-0000-0000-000000000002';
const viewer = '00000000-0000-0000-0000-000000000003';
const agent = '00000000-0000-0000-0000-000000000004';
const returningAgent = '00000000-0000-0000-0000-000000000005';

test('paid cancellation preserves receipts, reconciles credit and cash, and rejects stale or repeated operations', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE ROLE anon;
      CREATE SCHEMA auth;
      CREATE SCHEMA private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT current_setting('test.viewer')::uuid $$;
      GRANT USAGE ON SCHEMA auth, private TO authenticated, anon;
      CREATE TYPE production_status AS ENUM ('PENDING_PAYMENT', 'PENDING_TRANSFER', 'WAITING', 'IN_PROGRESS', 'COMPLETED');
      CREATE TYPE payment_status AS ENUM ('PENDING', 'PARTIALLY_PAID', 'PAID', 'CANCELLED');
      CREATE TABLE profiles (id uuid PRIMARY KEY, role text, status text, deleted_at timestamptz, permissions text[], full_name text);
      CREATE TABLE orders (id integer PRIMARY KEY, agent_id uuid, production_status production_status, payment_status payment_status,
        paid_amount numeric, payment_history jsonb, agent_edit_unlocked boolean DEFAULT true, seen_by_admin boolean DEFAULT false,
        total_amount numeric DEFAULT 100, moved_to_production_at timestamptz);
      CREATE TABLE agent_details (id uuid PRIMARY KEY, current_balance numeric);
      CREATE TABLE wallet_transactions (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, agent_id uuid, amount numeric,
        type text, description text, locked boolean DEFAULT false, linked_order_id integer, payment_details jsonb);
      CREATE TABLE factory_transactions (category text, amount numeric, paid_amount numeric, payment_history jsonb, supplier_id integer);
      CREATE TABLE audit_logs (user_id uuid, user_name text, action text, context text, details text, previous_value text, new_value text);
      GRANT SELECT, UPDATE, DELETE ON orders, wallet_transactions TO authenticated;
      GRANT SELECT ON profiles TO authenticated;
      GRANT SELECT, UPDATE ON agent_details TO authenticated;
      GRANT INSERT ON wallet_transactions, audit_logs TO authenticated;
      INSERT INTO profiles VALUES
        ('${cashier}', 'ADMIN', 'active', NULL, '{DELETE_ORDERS,ADD_SAFE_TX,EDIT_PRODUCTION}', 'Cashier'),
        ('${editor}', 'SUPERVISOR', 'active', NULL, '{DELETE_ORDERS}', 'Editor'),
        ('${viewer}', 'ADMIN', 'active', NULL, '{VIEW_ORDERS}', 'Viewer');
      INSERT INTO agent_details VALUES ('${agent}', 20);
      INSERT INTO orders (id, agent_id, production_status, payment_status, paid_amount, payment_history) VALUES
        (13, '${agent}', 'PENDING_TRANSFER', 'PARTIALLY_PAID', 100, '[{"id":1,"amountAdded":35},{"id":2,"amountAdded":65}]'),
        (14, '${agent}', 'PENDING_TRANSFER', 'PARTIALLY_PAID', 80, '[{"id":3,"amountAdded":80}]'),
        (15, '${agent}', 'WAITING', 'PARTIALLY_PAID', 10, '[{"id":4,"amountAdded":10}]'),
        (16, '${agent}', 'PENDING_TRANSFER', 'PARTIALLY_PAID', 35, '[{"id":5,"amountAdded":35}]'),
        (17, '${agent}', 'PENDING_PAYMENT', 'PARTIALLY_PAID', 40, '[{"id":6,"amountAdded":40}]'),
        (18, '${agent}', 'PENDING_TRANSFER', 'PARTIALLY_PAID', 7, '[{"id":7,"amountAdded":7}]');
      INSERT INTO wallet_transactions (agent_id, amount, type, description, payment_details) VALUES
        ('${agent}', 70, 'DEPOSIT', 'تسديد موحد $70 - توزعت: #13 ($35)، #16 ($35)', NULL),
        ('${agent}', 65, 'DEPOSIT', 'تسديد موحد $65 - توزعت: #13 ($65)',
          '{"allocations":[{"orderId":"13","paymentId":2,"amount":65}]}'),
        ('${agent}', 80, 'DEPOSIT', 'دفعة للطلب #14', '{"allocations":[{"orderId":14,"paymentId":3,"amount":80}]}'),
        ('${agent}', 40, 'DEPOSIT', 'تسديد واصل لطلبية #17', NULL),
        ('${agent}', 20, 'DEPOSIT', 'دفعة للطلب #130', NULL);
    `);
    await db.exec(migration);
    const asUser = async id => {
      await db.exec('SET ROLE authenticated');
      await db.query("SELECT set_config('test.viewer', $1, false)", [id]);
    };
    const cancel = (id, mode, paid, balance = null) => db.query('SELECT public.cancel_paid_order($1, $2, $3, $4)', [id, mode, paid, balance]);
    const snapshot = async () => {
      await db.exec('RESET ROLE');
      const result = await db.query(`SELECT (SELECT current_balance FROM agent_details)::integer AS balance,
        (SELECT count(*)::integer FROM private.paid_order_cancellations) AS cancellations,
        (SELECT count(*)::integer FROM audit_logs) AS logs,
        private.paid_order_cash_on_hand()::integer AS cash`);
      return result.rows[0];
    };

    await asUser(viewer);
    await assert.rejects(cancel(13, 'credit', 100), /صلاحية إلغاء/);
    await assert.rejects(db.query("UPDATE orders SET payment_status='CANCELLED' WHERE id=13"), /استخدم إجراء/);
    await asUser(editor);
    await assert.rejects(cancel(14, 'cash', 80, 20), /صلاحية تسجيل صرف/);
    await assert.rejects(cancel(13, 'credit', 99), /تغيّر الواصل/);
    await assert.rejects(cancel(15, 'credit', 10), /أعد الطلب من الإنتاج/);
    await assert.rejects(cancel(18, 'credit', 7), /الواصل لا يطابق/);
    await cancel(13, 'credit', 100);
    await assert.rejects(cancel(13, 'credit', 100), /ملغى مسبقاً/);
    await assert.rejects(db.query("UPDATE orders SET production_status='WAITING' WHERE id=13"), /الطلب ملغى/);
    await assert.rejects(db.query("UPDATE orders SET payment_status=NULL WHERE id=13"), /الطلب ملغى/);
    await assert.rejects(db.query('DELETE FROM orders WHERE id=13'), err => ['23001', '23503'].includes(err.code));
    await assert.rejects(db.query('DELETE FROM wallet_transactions WHERE id=1'), /سجلها محفوظ/);
    assert.deepEqual(await snapshot(), { balance: 20, cancellations: 1, logs: 1, cash: 275 });

    await asUser(cashier);
    await assert.rejects(cancel(14, 'cash', 80, 21), /تغيّر رصيد الوكيل/);
    await cancel(14, 'cash', 80, 20);
    await assert.rejects(cancel(14, 'cash', 80, -60), /ملغى مسبقاً/);
    const { rows: orders } = await db.query("SELECT id, payment_status, paid_amount::int, agent_edit_unlocked FROM orders WHERE id IN (13,14,16) ORDER BY id");
    assert.deepEqual(orders, [
      { id: 13, payment_status: 'CANCELLED', paid_amount: 100, agent_edit_unlocked: false },
      { id: 14, payment_status: 'CANCELLED', paid_amount: 80, agent_edit_unlocked: false },
      { id: 16, payment_status: 'PARTIALLY_PAID', paid_amount: 35, agent_edit_unlocked: true },
    ]);
    const { rows: refunds } = await db.query("SELECT amount::int, linked_order_id, locked FROM wallet_transactions WHERE amount<0");
    assert.deepEqual(refunds, [{ amount: -80, linked_order_id: 14, locked: true }]);
    await assert.rejects(db.query('UPDATE wallet_transactions SET locked=false WHERE linked_order_id=14'), /سجلها محفوظ/);
    assert.deepEqual(await snapshot(), { balance: -60, cancellations: 2, logs: 2, cash: 195 });
    await db.exec("INSERT INTO factory_transactions (category, amount) VALUES ('SAFE_WITHDRAWAL', 170)");
    await asUser(cashier);
    await assert.rejects(cancel(17, 'cash', 40, -60), /رصيد القاصة لا يكفي/);
    assert.deepEqual(await snapshot(), { balance: -60, cancellations: 2, logs: 2, cash: 25 });
    await db.query("INSERT INTO wallet_transactions (agent_id, amount, type, linked_order_id, description) VALUES ($1, -1, 'ADJUSTMENT', 17, 'ترجيع كاش فعلي للوكيل #17')", [agent]);
    await asUser(cashier);
    await assert.rejects(cancel(17, 'credit', 40), /ترجيع نقدي سابق/);

    await db.exec('RESET ROLE');
    await db.exec(productionStatusMigration);
    await db.exec(`
      INSERT INTO agent_details VALUES ('${returningAgent}', 100);
      INSERT INTO orders (id, agent_id, production_status, payment_status, paid_amount, payment_history, total_amount) VALUES
        (26, '${returningAgent}', 'PENDING_TRANSFER', 'PAID', 100, '[{"id":26,"amountAdded":100}]', 100),
        (27, '${returningAgent}', 'WAITING', 'PENDING', 0, '[]', 70);
      INSERT INTO wallet_transactions (agent_id, amount, type, description) VALUES
        ('${returningAgent}', 100, 'DEPOSIT', 'تسديد واصل لطلبية #26');
    `);
    await asUser(cashier);
    await cancel(26, 'credit', 100);
    await db.query("SELECT public.change_order_production_status(27, 'WAITING', 70, 'COMPLETED')");
    await db.exec('RESET ROLE');
    const { rows: remainingCredit } = await db.query(`
      SELECT current_balance::int AS balance, (
        SELECT json_agg(amount::int ORDER BY id) FROM wallet_transactions WHERE agent_id = agent_details.id
      ) AS movements FROM agent_details WHERE id = $1`, [returningAgent]);
    assert.deepEqual(remainingCredit, [{ balance: 30, movements: [100, -70] }]);
  } finally {
    await db.close();
  }
});
