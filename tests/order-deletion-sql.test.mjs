import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('only authorized staff can delete pending orders without a financial record', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('test.viewer') $$;
      CREATE TABLE profiles (id text PRIMARY KEY, status text, deleted_at timestamptz, permissions text[]);
      CREATE TABLE orders (id bigint PRIMARY KEY, agent_id text, production_status text, paid_amount numeric, payment_history jsonb);
      CREATE TABLE wallet_transactions (agent_id text, linked_order_id bigint, description text, payment_details jsonb);
      GRANT USAGE ON SCHEMA auth TO authenticated;
      GRANT SELECT ON profiles, orders, wallet_transactions TO authenticated;
      GRANT DELETE ON orders TO authenticated;
      ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
      CREATE POLICY order_read ON orders FOR SELECT TO authenticated USING (true);
      CREATE POLICY staff_delete ON orders FOR DELETE TO authenticated USING (true);
      INSERT INTO profiles VALUES
        ('editor', 'active', NULL, '{DELETE_ORDERS}'),
        ('agent-editor', 'active', NULL, '{EDIT_AGENTS}'),
        ('suspended', 'suspended', NULL, '{DELETE_ORDERS}');
      INSERT INTO orders VALUES
        (13, 'agent', 'PENDING_TRANSFER', 0, '[]'),
        (14, 'agent', 'PENDING_PAYMENT', NULL, NULL),
        (15, 'agent', 'PENDING_TRANSFER', 1, '[]'),
        (16, 'agent', 'PENDING_TRANSFER', 0, '[{"amountAdded":10}]'),
        (17, 'agent', 'WAITING', 0, '[]'),
        (18, 'agent', 'IN_PROGRESS', 0, '[]'),
        (19, 'agent', 'COMPLETED', 0, '[]'),
        (20, 'agent', 'PENDING_TRANSFER', 0, '[]'),
        (21, 'agent', 'PENDING_TRANSFER', 0, '[]'),
        (22, 'agent', 'PENDING_TRANSFER', 0, '[]'),
        (23, 'agent', 'PENDING_TRANSFER', 0, '[]'),
        (24, 'agent', 'PENDING_TRANSFER', 0, '[]');
      INSERT INTO wallet_transactions VALUES
        ('agent', 20, 'Linked', NULL),
        ('agent', NULL, 'تسديد واصل لطلبية #21', NULL),
        ('agent', NULL, 'دفعة إضافية للطلب #22 | بواسطة: موظف', NULL),
        ('agent', NULL, 'Allocation', '{"allocations":[{"orderId":"23"}]}'),
        ('agent', NULL, 'تسديد موحد - توزعت على 1 فاتورة: #24 ($10)', NULL),
        ('agent', NULL, 'تعديل قيمة الطلب #131 (زيادة)', NULL);
    `);
    await db.exec(readFileSync(new URL('../supabase/migrations/20261220112802_guard_order_deletion.sql', import.meta.url), 'utf8'));
    await db.exec('SET ROLE authenticated');
    const removeAs = async viewer => {
      await db.query("SELECT set_config('test.viewer', $1, false)", [viewer]);
      const { rows } = await db.query('DELETE FROM orders RETURNING id::integer');
      return rows.map(row => row.id).sort((a, b) => a - b);
    };
    assert.deepEqual(await removeAs('agent-editor'), []);
    assert.deepEqual(await removeAs('suspended'), []);
    assert.deepEqual(await removeAs('editor'), [13, 14]);
  } finally {
    await db.close();
  }
});
