// 月報關帳審核：總經理帶明細；店長／股東版不能帶（廠商、憑證都不行）
const test = require('node:test'); const assert = require('node:assert');
const f = require.resolve('../src/config/supabase'); require.cache[f] = { id: f, filename: f, loaded: true, exports: {} };
const { managerView, lineTitle } = require('../src/routes/storeReportExternal')._test;
const snap = { store: 'A', ym: '2026-10', totals: {}, left: [{ name: '營運支出', total: 100, rows: [{ name: '電費', amount: 100, lines: [
  { source: 'opex', ref_id: 'x', source_name: '營運費用', ref_title: '｜電費｜', amount: 99.6, voucher_ref: { type: 'opex', id: 'x' }, vouchers: [] },
  { source: 'bill', ref_id: 'y', ref_title: '廠商｜帳', amount: 0.4, voucher_ref: {}, vouchers: [{ name: 'a', url: 'u', kind: 'image' }, { name: 'b', url: null }] }] }] }], right: [] };
test('沒寫說明的用會計科目當名稱', () => {
  const f = (o) => lineTitle({ source: 'fixed', source_name: '固定金額', subject_set: true, ...o });
  assert.equal(f({ ref_title: '', subject_name: '加盟金' }), '加盟金'); assert.equal(f({ ref_title: '114年', subject_name: '營所稅' }), '營所稅｜114年');
  assert.equal(f({ ref_title: '｜營業稅', source: 'manual_adjust', subject_name: '營業稅' }), '營業稅'); assert.equal(f({ ref_title: '', subject_set: false, subject_name: '預設' }), '固定金額');
});
test('總經理有明細、店長沒有', () => {
  const [a, b] = managerView(snap, {}, { lines: true }).left[0].rows[0].lines;
  assert.equal(a.title, '電費'); assert.equal(a.amount, 100); assert.equal(a.no_voucher, true);
  assert.deepEqual(b.vouchers, [{ name: 'a', url: 'u', kind: 'image' }]); assert.equal(b.no_voucher, false);
  assert.deepEqual(managerView(snap, {}).left[0].rows, [{ name: '電費', amount: 100 }]);
});
