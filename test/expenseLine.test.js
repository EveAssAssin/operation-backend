// 市場部自動入帳：簡訊群發／DM 印製（services/expenseService postSms、postDm，2026-12-26）
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');
const rows = []; const closed = new Set();
const q = (table) => { const f = []; let op = 'sel', val, one = false; const o = { select: () => o, order: () => o, eq: (k, v) => { f.push((r) => r[k] === v); return o; }, is: (k) => { f.push((r) => r[k] == null); return o; }, in: (k, v) => { f.push((r) => v.includes(r[k])); return o; },
  insert: (v) => { op = 'ins'; val = v; return o; }, update: (v) => { op = 'upd'; val = v; return o; }, single: () => { one = true; return o; },
  then: (a, b) => Promise.resolve().then(() => { if (table === 'departments') return { data: [{ store_erpid: '120089', store_name: '林口店', report_kind: 'store' }] };
    if (op === 'ins') { const r = { id: rows.length + 1, ...val }; rows.push(r); return { data: r, error: null }; } const hit = rows.filter((r) => f.every((g) => g(r))); if (op === 'upd') hit.forEach((r) => Object.assign(r, val)); return { data: one ? hit[0] : hit, error: null }; }).then(a, b) }; return o; };
const orig = Module._load;
Module._load = function (r) {
  if (r === '../config/supabase') return { from: q };
  if (r === './ledgerPost') return { isClosed: async (s, ym) => closed.has(ym), openYm: async (s, ym) => (closed.has(ym) ? '2027-01' : ym) };
  if (r === './ledgerSubjects') return { all: async () => [{ id: 's1', name: '簡訊發送', ledger_code: 'ad_budget', is_active: true }, { id: 's2', name: 'DM 印製', ledger_code: 'planning_goods', is_active: true }] };
  if (r === './monthlyReport') return {};
  return orig.apply(this, arguments);
};
const X = require('../src/services/expenseService');
const live = () => rows.filter((r) => !r.void_at);
const dm = { ref: 'market-dm:7', store_erpid: '120089', ym: '2026-12', qty: 500, amount: 930, by: '市場', note: 'x' };
test('DM：入企劃品；同一張再送＝改金額不變兩筆；關帳順延；不合理的擋掉', async () => {
  const r = await X.postDm(dm); assert.equal(r.report_ym, '2026-12'); assert.deepEqual([live()[0].ledger_code, live()[0].subject_id, live()[0].amount], ['planning_goods', 's2', 930]);
  await X.postDm({ ...dm, amount: 800 }); assert.equal(live().length, 1); assert.equal(live()[0].amount, 800);
  for (const b of [{ amount: 0 }, { amount: 1.5 }, { qty: 0 }, { store_erpid: '9' }, { ref: 'x' }, { ym: '2026-13' }]) await assert.rejects(X.postDm({ ...dm, ...b }));
  closed.add('2026-12'); await assert.rejects(X.postDm(dm), /已關帳/); const s = await X.postDm({ ...dm, ref: 'market-dm:8' }); assert.equal(s.report_ym, '2027-01'); assert.match(s.shifted, /改列 2027-01/); closed.clear();
});
test('簡訊：照舊，則數×單價', async () => { rows.length = 0; const r = await X.postSms({ ref: 'market-sms:3', store_erpid: '120089', ym: '2026-12', count: 101, unit: 1.5, by: 'a', note: 'n' }); assert.equal(r.amount, 151.5); assert.equal(live()[0].ledger_code, 'ad_budget'); assert.match(live()[0].reason, /^簡訊發送｜101 則 × 1.5 元｜n/); });
