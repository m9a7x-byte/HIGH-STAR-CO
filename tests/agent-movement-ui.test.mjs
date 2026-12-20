import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as movements from '../src/lib/agentMovements.ts';
import * as dates from '../src/lib/dateUtils.ts';

function harness({ canEdit = true, fail = false, orders = [], canChangeOrderStatus = true, failStatus = false } = {}) {
  let cursor = 0;
  const state = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat(Infinity) } }),
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
    useMemo: fn => fn(), useEffect: () => {}, useRef: initial => ({ current: initial })
  };
  const agent = { id: 'agent', fullName: 'وكيل', email: 'agent@example.test', agentDetails: { currentBalance: -50, permissions: {} } };
  const calls = [];
  const errors = [];
  const db = {
    users: [agent], orders,
    async updateOrderStatus(...args) { calls.push(args); if (failStatus) throw new Error('تعذر تغيير الحالة'); },
    async saveAgentMovement(...args) { calls.push(args); if (fail) throw new Error('تعذر الحفظ'); },
    async recordAgentLoss(...args) { calls.push(args); },
    getLogs: () => []
  };
  const enums = new Proxy({}, { get: (_, key) => key });
  const dependencies = {
    react: { ...react, default: react },
    'react-i18next': { useTranslation: () => ({ t: (key, fallback) => fallback || key, i18n: { resolvedLanguage: 'tr' } }) },
    '../../../lib/db': { db }, '../../../lib/agentMovements': movements, '../../../lib/dateUtils': dates,
    '../../../context/AuthContext': { useAuth: () => ({ user: { id: 'admin', fullName: 'محاسب', role: 'ADMIN' } }) },
    '../../../context/ToastContext': { useToast: () => ({ success: () => {}, error: message => errors.push(message), info: () => {} }) },
    '../../../types': { AgentType: enums, UserRole: enums, ProductionStatus: { PENDING_PAYMENT: "PENDING_PAYMENT", PENDING_TRANSFER: "PENDING_TRANSFER", WAITING: "WAITING", IN_PROGRESS: "IN_PROGRESS", COMPLETED: "COMPLETED" }, PaymentStatus: enums, UserRoleLabels: enums, ProductionStatusLabels: enums }
  };
  const fallback = new Proxy({}, { get: (_, key) => key });
  const { outputText } = ts.transpileModule(readFileSync(new URL('../src/features/admin/tabs/AgentsTab.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 }
  });
  const exports = {};
  new Function('require', 'exports', outputText)(name => dependencies[name] || fallback, exports);
  const props = {
    agents: [agent], orders: db.orders, renderDeleteOrder: () => null, selectedAgent: agent, canEdit, canChangeOrderStatus, canEditOrders: canEdit, isSuperAdmin: false, onSelectAgent: () => {}, onViewOrder: () => {},
    agentTransactions: [
      { id: 101, agentId: 'agent', amount: 150, type: 'DEPOSIT', description: 'تسديد موحد $150 - توزعت على 2 فاتورة: #1 ($100)، #2 ($50)', createdAt: '2026-11-23T10:00:00Z' },
      { id: 102, agentId: 'agent', amount: 50, type: 'DEPOSIT', description: 'إيداع سابق', createdAt: '2026-11-23T11:00:00Z' },
      { id: 103, agentId: 'agent', amount: -250, type: 'PAYMENT', description: 'شراء طلبية #1', linkedOrderId: 1, createdAt: '2026-11-23T12:00:00Z' }
    ]
  };
  return { props, calls, errors, render() { cursor = 0; return exports.AgentsTab(props); } };
}
const nodes = tree => tree && typeof tree === 'object' ? [tree, ...(tree.props?.children || []).flatMap(nodes)] : [];
const text = tree => typeof tree === 'string' || typeof tree === 'number' ? String(tree) : (tree?.props?.children || []).map(text).join('');
const control = (tree, title) => nodes(tree).find(node => node.props.title === title);
const amountInput = (tree, id) => nodes(tree).find(node => node.type === 'input' && node.props.id === id);
const enterAmount = (input, value, data) => input.props.onChange({
  currentTarget: { value, selectionStart: value.length, setSelectionRange() {} },
  nativeEvent: { inputType: 'insertText', data }
});

test('statement shows movement numbers before dates and controls for old and distributed deposits', () => {
  const app = harness();
  const tree = app.render();
  const headings = nodes(tree).filter(node => node.type === 'th').map(text);
  assert.equal(headings[0], 'رقم الحركة');
  assert.equal(headings[1], 'batch4.k273');
  for (const id of [101, 102, 103]) assert.ok(text(tree).includes(`#${id}`));
  assert.equal(nodes(tree).filter(node => node.props.title === 'تعديل الحركة').length, 2);
  const dateCells = nodes(tree).filter(node => node.type === 'td' && text(node).includes(':'));
  for (const cell of dateCells) assert.doesNotMatch(text(cell), /[٠-٩۰-۹]/);
});

test('editing previews only the balance difference and submits the original movement id', async () => {
  const app = harness();
  control(app.render(), 'تعديل الحركة').props.onClick(); // newest deposit, #102
  let tree = app.render();
  enterAmount(amountInput(tree, 'agent-wallet-amount'), '30');
  tree = app.render();
  assert.ok(text(tree).includes('$-70'));
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(app.calls, [['admin', 'agent', { transactionId: 102, amount: 30, notes: 'إيداع سابق', mode: 'deposit' }]]);
});

test('amounts are grouped in all three dialogs and submitted as numbers', async () => {
  for (const [title, mode, expectedAmount] of [
    ['تسديد / إضافة رصيد', 'settlement', 3000.5],
    ['سحب رصيد', 'withdraw', -3000.5],
    ['الخسارة', 'loss', 3000.5]
  ]) {
    const app = harness();
    const isLoss = mode === 'loss';
    const id = isLoss ? 'agent-loss-amount' : 'agent-wallet-amount';
    nodes(app.render()).find(node => node.type === 'Button' && text(node).trim() === title).props.onClick();
    const input = amountInput(app.render(), id);
    for (const [pasted, rejected] of [['3,25', true], ['٣٬٠٠٠٫٥٠', false]]) {
      let prevented = false;
      input.props.onPaste({ clipboardData: { getData: () => pasted }, preventDefault() { prevented = true; } });
      assert.equal(prevented, rejected);
    }
    enterAmount(input, '3000,', ',');
    assert.equal(amountInput(app.render(), id).props.value, '3,000.');
    enterAmount(input, '٣٠٠٠٫٥٠');
    const tree = app.render();
    assert.equal(amountInput(tree, id).props.value, '3,000.50');

    if (isLoss) {
      await nodes(tree).find(node => node.type === 'button' && text(node).includes('إضافة رصيد فقط')).props.onClick();
      assert.deepEqual(app.calls[0], ['admin', 'agent', expectedAmount, '', false]);
    } else {
      await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
      assert.equal(app.calls[0][2].amount, expectedAmount);
      assert.equal(app.calls[0][2].mode, mode);
    }
    assert.equal(app.calls.length, 1);
  }
});

test('delete failure keeps the confirmation open and shows an error for retry', async () => {
  const app = harness({ fail: true });
  control(app.render(), 'حذف الحركة').props.onClick();
  const button = nodes(app.render()).find(node => node.type === 'Button' && text(node).trim() === 'حذف الحركة');
  await button.props.onClick();
  assert.equal(app.errors[0], 'تعذر الحفظ');
  assert.ok(text(app.render()).includes('تأكيد حذف الحركة'));
  assert.equal(app.calls[0][2].remove, true);
});

test('a viewer cannot see edit and delete controls', () => {
  const tree = harness({ canEdit: false }).render();
  assert.equal(control(tree, 'تعديل الحركة'), undefined);
  assert.equal(control(tree, 'حذف الحركة'), undefined);
});


const testOrder = status => ({ id: 34, agentId: 'agent', agentName: 'وكيل اختبار', productionStatus: status, totalAmount: 11376.96, paidAmount: 0, createdAt: '2026-11-24T08:00:00Z', items: [] });
function orderTab(app) {
  nodes(app.render()).find(node => node.type === 'button' && text(node).startsWith('الطلبات')).props.onClick();
  return app.render();
}
test('agent order actions remove direct deletion and lock editing of completed orders', () => {
  const app = harness({ orders: [testOrder('COMPLETED')] }); const tree = orderTab(app);
  assert.equal(control(tree, 'حذف الطلب'), undefined);
  assert.equal(control(tree, 'تعديل الطلب'), undefined);
  assert.ok(control(tree, 'تغيير حالة الطلب'));
  assert.ok(control(tree, 'عرض الطلب'));
});
test('status dialog lists every system status and previews reversing the charge without deleting the order', async () => {
  const app = harness({ orders: [testOrder('COMPLETED')] });
  control(orderTab(app), 'تغيير حالة الطلب').props.onClick();
  let tree = app.render(); const select = nodes(tree).find(node => node.type === 'select' && node.props['aria-label'] === 'الحالة الجديدة');
  assert.ok(select, 'status selector must be present');
  assert.deepEqual(nodes(select).filter(node => node.type === 'option').map(node => node.props.value), ['PENDING_PAYMENT','PENDING_TRANSFER','WAITING','IN_PROGRESS','COMPLETED']);
  select.props.onChange({ target: { value: 'PENDING_TRANSFER' } }); tree = app.render();
  assert.ok(text(tree).includes('11,376.96'));
  assert.ok(text(tree).includes('إلغاء احتساب قيمة الطلب'));
  assert.deepEqual(app.calls, []);
  await nodes(tree).find(node => node.type === 'form' && node.props['aria-label'] === 'تغيير حالة الطلب').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(app.calls[0], ['admin',34,'production','PENDING_TRANSFER',{ productionStatus: 'COMPLETED', totalAmount: 11376.96 }]);
  assert.equal(nodes(app.render()).some(node => node.props.role === 'dialog' && node.props['aria-label'] === 'تغيير حالة الطلب'), false);
});
test('status save failure preserves the dialog and reports the real error', async () => {
  const app = harness({ orders: [testOrder('COMPLETED')], failStatus: true });
  control(orderTab(app), 'تغيير حالة الطلب').props.onClick();
  nodes(app.render()).find(node => node.type === 'select' && node.props['aria-label'] === 'الحالة الجديدة').props.onChange({target:{value:'WAITING'}});
  await nodes(app.render()).find(node => node.type === 'form' && node.props['aria-label'] === 'تغيير حالة الطلب').props.onSubmit({ preventDefault() {} });
  assert.equal(app.errors[0], 'تعذر تغيير الحالة');
  assert.ok(nodes(app.render()).find(node => node.props.role === 'dialog' && node.props['aria-label'] === 'تغيير حالة الطلب'));
});
test('agent editing permission alone cannot change order production status', () => {
  const app = harness({ orders: [testOrder('COMPLETED')], canChangeOrderStatus: false });
  assert.equal(control(orderTab(app), 'تغيير حالة الطلب'), undefined);
});

test('statement opens the exact order of this agent, never a partial id or another agent order', () => {
  const app = harness({ orders: [{ ...testOrder('WAITING'), id: 2 }, { ...testOrder('WAITING'), id: 21, agentId: 'other' }, { ...testOrder('WAITING'), id: 21 }] });
  const viewed = []; app.props.onViewOrder = order => viewed.push(order.id);
  app.props.agentTransactions = [{ id: 93, agentId: 'agent', amount: -100, description: 'شراء طلبية #21', createdAt: '2026-11-24T08:00:00Z' }];
  control(app.render(), 'عرض الطلب').props.onClick();
  assert.deepEqual(viewed, [21]);
  app.props.agentTransactions[0].description = 'شراء طلبية #999';
  assert.equal(control(app.render(), 'عرض الطلب').props.disabled, true);
});

test('invoice receipt saves through the atomic movement service with the exact order id', async () => {
  const app = harness({ orders: [testOrder('COMPLETED')] });
  control(orderTab(app), 'إضافة دفعة').props.onClick();
  let tree = app.render();
  nodes(tree).find(node => node.type === 'input' && node.props.type === 'number').props.onChange({ target: { value: '30' } });
  tree = app.render();
  await nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.deepEqual(app.calls[0], ['admin', 'agent', { mode: 'invoice', orderId: 34, amount: 30 }]);
  assert.deepEqual(app.errors, []);
});
