const test = require('node:test');
const assert = require('node:assert');
// 假資料庫：大里 2026-10（總實收 1,049,029、API 52,835、總支出 930,078）
const T = {
  ledger_accounts: [
    ...['receipt_total', 'glasses_receipt', 'contact_receipt', 'api_pay'].map((code) => ({ code, name: code, kind: 'revenue', group_code: 'revenue', auto_source: 'manual' })),
    { code: 'rent', name: '房租', kind: 'expense', group_code: 'opex', auto_source: 'manual' },
    { code: 'contact_vendor', name: '藥拋', kind: 'expense', group_code: 'contact', auto_source: 'manual', ratio_group: '藥拋' }],
  departments: [{ store_erpid: '120096', store_name: '大里店' }],
  ledger_lines: [['receipt_total', 1049029], ['api_pay', 52835], ['stored_value', 57000], ['rent', 830078], ['contact_vendor', 100000]].map(([ledger_code, amount], i) => ({ store_erpid: '120096', ledger_code, amount, source: 'manual_value', ref_id: `t${i}` })),
};
const q = (name) => { const p = new Proxy(function () {}, { get: (_, k) => {
  if (k === 'then') return (ok) => ok({ data: T[name] || [], error: null });
  if (k === 'maybeSingle' || k === 'single') return async () => ({ data: (T[name] || [])[0] || null, error: null });
  return () => p; } }); return p; };
const fake = (id, exports) => { const f = require.resolve(id); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
fake('../src/config/supabase', { from: q, rpc: q });
const MR = require('../src/services/monthlyReport');
test('總盈餘＝總實收−總支出：API 支付、儲值收款都不加；眼鏡＋藥拋＝總', async () => {
  const cashflow = { apipay: 52835, total: 0, by: [], book: { glasses: 800000, contact: 200000, total: 1000000, split: true } };
  const { totals: t } = await MR.build('2026-10', '120096', { market: { stores: { 120096: { cashflow } }, cats: {} }, aimin: { byStore: {} }, planning: { byStore: {}, issues: [] }, storehouse: { byStore: {} }, contracts: [], sales: { stores: { 120096: { total: 1036543, contact_lens: 147475, care: 785 } } }, salary: { byStore: {} } });
  assert.strictEqual(t.total_in, 1049029); assert.strictEqual(t.total_out, 930078); assert.strictEqual(t.profit, 118951);
  assert.strictEqual(t.contact_in, 148260); assert.strictEqual(t.glasses_in, 900769);   // 會計的拆法：藥拋＝隱眼業績、眼鏡＝總實收−藥拋
  assert.strictEqual(t.glasses_in + t.contact_in, t.total_in); assert.strictEqual(t.glasses_profit + t.contact_profit, t.profit);
  assert.strictEqual(t.contact_profit, t.contact_in - t.contact_out);
});
