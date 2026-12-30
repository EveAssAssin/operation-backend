// 諮詢頻道出款送審入帳前的檢查（2026-12-29）。node test/flowPayout.test.js
process.env.SUPABASE_URL = 'http://127.0.0.1:1'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; process.env.SUPABASE_SERVICE_KEY = 'x';
const assert = require('assert'); const F = require('../src/services/flowPayout'); const { check } = F._test;
const ok = { ref: 'flow:1', amount: 12000, report_ym: '2026-12', subject_id: 's', payout_date: '2026-12-31', alloc: [{ store_erpid: '1', amount: 4000 }, { store_erpid: '2', amount: 8000 }] };
assert.strictEqual(check(ok).total, 12000);
for (const [k, v, re] of [['ref', 'x', /ref/], ['amount', 0, /金額/], ['amount', 100.5, /金額/], ['report_ym', '2026-13', /月份/], ['subject_id', '', /科目/], ['payout_date', '', /出款日/], ['alloc', [], /門市/],
  ['alloc', [{ store_erpid: '1', amount: 11999 }], /不一樣/], ['alloc', [{ store_erpid: '1', amount: 6000 }, { store_erpid: '1', amount: 6000 }], /一列/], ['alloc', [{ store_erpid: '1', amount: 13000 }, { store_erpid: '2', amount: -1000 }], /大於 0/]]) assert.throws(() => check({ ...ok, [k]: v }), re, k);
const p = { name: '範例', bank_code: '806', branch_code: '', account_no: '1234-5678-90', account_name: '範例' };
assert.strictEqual(F.checkPayee(p).account_no, '1234567890'); assert.throws(() => F.checkPayee({ ...p, bank_code: '80' }), /3 碼/); assert.throws(() => F.checkPayee({ ...p, account_no: '123' }), /帳號/); assert.throws(() => F.checkPayee({ ...p, account_name: '' }), /戶名/);
// 整條走一次（記憶體假資料庫）：第一次、重按、分段失敗後接著做、付款不再動月報、入帳後不能退回
const supabase = require('../src/config/supabase'); let seq = 0; let failBill = false;
const DB = { billing_sources: [{ id: 'S1', name: '範例印刷行', short_name: '範例', is_active: true, source_type: 'vendor', allowed_subject_ids: [] }], vendor_bank_accounts: [{ id: 'B1', source_id: 'S1', bank_code: '806', account_no: '1234567890', is_default: true }],
  company_bank_accounts: [{ id: 'C1', label: '元大', is_active: true }], ledger_subjects: [{ id: 'J1', name: '企劃品', ledger_code: 'planning_goods', is_active: true, is_default: true }], ledger_accounts: [{ code: 'planning_goods', kind: 'expense' }],
  departments: [{ store_erpid: '1', store_name: '中科', report_kind: 'store', is_active: true }, { store_erpid: '2', store_name: '大里', report_kind: 'store', is_active: true }], store_month_reports: [{ store_erpid: '2', ym: '2026-12', status: 'closed' }], report_settings: [], vendor_payment_requests: [], vendor_payment_allocations: [], bills: [], bill_allocations: [], vendor_payment_files: [] };
supabase.from = (t) => { const T = DB[t] = DB[t] || []; const f = []; let op = 'select'; let v = null; let one = false; let lim = 1e9;
  const run = () => { if (op === 'insert' && t === 'bills' && failBill) return { data: null, error: { message: '模擬失敗' } };
    let r; if (op === 'insert') { r = [].concat(v).map((x) => ({ id: `${t}${++seq}`, ...x })); T.push(...r); } else { r = T.filter((x) => f.every((g) => g(x))); if (op === 'update') r.forEach((x) => Object.assign(x, v)); if (op === 'delete') DB[t] = T.filter((x) => !r.includes(x)); }
    r = r.slice(0, lim).map((x) => ({ ...x })); return { data: one ? r[0] || null : r, error: one === 'must' && !r[0] ? { message: 'no rows' } : null }; };
  const q = { select: () => q, order: () => q, range: () => q, limit: (n) => { lim = n; return q; }, eq: (k, x) => { f.push((r) => r[k] === x); return q; }, neq: (k, x) => { f.push((r) => r[k] !== x); return q; }, in: (k, xs) => { f.push((r) => xs.includes(r[k])); return q; }, not: () => q, like: (k, x) => { f.push((r) => String(r[k] || '').startsWith(x.replace('%', ''))); return q; }, lte: () => q,
    insert: (x) => { op = 'insert'; v = x; return q; }, update: (x) => { op = 'update'; v = x; return q; }, delete: () => { op = 'delete'; return q; }, single: () => { one = 'must'; return q; }, maybeSingle: () => { one = true; return q; }, then: (a, b) => Promise.resolve(run()).then(a, b) }; return q; };
(async () => {
  const d = new Date(Date.now() + 5 * 86400e3).toISOString().slice(0, 10);
  const b = { ...ok, subject_id: 'J1', payout_date: d, payout_bank_id: 'C1', payee: { bank_id: 'B1', source_id: 'S1' }, title: '新年 DM', by: '會計', submitter: '甲' };
  failBill = true; await assert.rejects(F.post(b), /再按一次/); assert.strictEqual(DB.bill_allocations.length, 0); failBill = false;
  const r = await F.post(b); assert.ok(r.request_no.startsWith('REQ-')); assert.strictEqual(DB.vendor_payment_requests.length, 1); assert.strictEqual(DB.bills.length, 1);
  assert.deepStrictEqual(DB.bill_allocations.map((x) => [x.store_erpid, x.allocated_amount, x.ledger_code, x.report_ym]), [['1', 4000, 'planning_goods', '2026-12'], ['2', 8000, 'planning_goods', '2027-01']]);   // 大里 12 月已關帳 → 順延
  assert.strictEqual(r.notes.length, 1); const q = DB.vendor_payment_requests[0]; assert.strictEqual(q.status, 'approved'); assert.strictEqual(q.payout_date, d); assert.strictEqual(q.bank_account_id, 'B1');
  await F.post(b); assert.strictEqual(DB.vendor_payment_requests.length, 1); assert.strictEqual(DB.bills.length, 1);   // 重按不重複
  const VP = require('../src/services/vendorPaymentService'); await assert.rejects(VP.rejectRequest(q.id, '測試', null), /不能退回/);
  await VP.markPaid(q.id, null); assert.strictEqual(DB.bills.length, 1); assert.deepStrictEqual((await F.status(['flow:1']))[0].paid, true);
  // 新收款人：建一次，同帳號第二次沿用
  const np = { ...p, name: '新廠商', account_no: '9876543210', account_name: '新廠商' };
  await F.post({ ...b, ref: 'flow:2', payee: np }); await F.post({ ...b, ref: 'flow:3', payee: np }); assert.strictEqual(DB.billing_sources.length, 2);
  // 防重複建檔：同帳號（寫法不同、開頭多 0）直接用舊的；同名沒帳號補上去；要走廠商請款的擋下
  assert.strictEqual((await F.payeeCheck({ ...np, name: '別的名字', account_no: '0098-7654-3210' })).existing.name, '新廠商');
  assert.deepStrictEqual(await F.payeeCheck({ ...np, account_no: '55556666' }), { existing: null, same_name: ['3210'] });
  assert.deepStrictEqual(await F.payeeCheck({ ...np, bank_code: '012' }), { existing: null, same_name: ['3210'] });   // 別家銀行同號不算同一個
  DB.billing_sources.push({ id: 'S9', name: '沒帳號', source_type: 'vendor', is_active: true }, { id: 'S8', name: '拆分', source_type: 'vendor', is_active: true, rebate_pct: 3 }); DB.vendor_bank_accounts.push({ id: 'B8', source_id: 'S8', bank_code: '806', account_no: '88889999' });
  await F.post({ ...b, ref: 'flow:5', payee: { ...np, name: '沒帳號', account_no: '77778888' } }); assert.strictEqual(DB.vendor_bank_accounts.find((x) => x.account_no === '77778888').source_id, 'S9'); assert.strictEqual(DB.billing_sources.length, 4);
  await assert.rejects(F.payeeCheck({ ...np, account_no: '88889999' }), /廠商請款/); await assert.rejects(F.post({ ...b, ref: 'flow:6', payee: { bank_id: 'B8' } }), /廠商請款/); await assert.rejects(F.post({ ...b, ref: 'flow:6', payee: { ...np, account_no: '88889999' } }), /廠商請款/);
  const BA = require('../src/services/bankAccounts'); await assert.rejects(BA.assertNew({ bank_code: '806', account_no: '1234-567890' }), /範例印刷行/); await BA.assertNew({ bank_code: '806', account_no: '1234567890' }, { exceptId: 'B1' });
  DB.vendor_payment_requests = DB.vendor_payment_requests.filter((x) => x.ext_ref !== 'flow:5');
  await assert.rejects(F.post({ ...b, ref: 'flow:4', payout_date: '2020-01-01' }), /早於/); await assert.rejects(F.post({ ...b, ref: 'flow:4', alloc: [{ store_erpid: '999', amount: 12000 }] }), /開帳清單/); assert.strictEqual(DB.vendor_payment_requests.length, 3);
  // 外幣：用預估台幣入帳、不進元大檔、不排出款、Louis 自己按已匯款
  const VO = require('../src/services/vendorPayoutService'); const fb = { ...b, ref: 'flow:7', submitter_dept: '商城倉管部', approvals: '部門主管 乙、Louis 丙', fx: { cur: 'CNY', amount: 2666.67, rate: 4.5 }, payee: { name: '深圳工廠', bank_name: '中國銀行', account_no: '6222 1234', account_name: '深圳工廠' } };
  await assert.rejects(F.post({ ...fb, fx: { ...fb.fx, rate: 4.6 } }), /對不起來/); await F.post({ ...fb, payout_bank_id: undefined }); const fr = DB.vendor_payment_requests.find((x) => x.ext_ref === 'flow:7');
  assert.deepStrictEqual([fr.total_amount, fr.bank_account_id, fr.bank_snapshot.account_number], [12000, null, '6222 1234']); assert.ok(/甲（商城倉管部）｜審核：部門主管 乙、Louis 丙/.test(fr.internal_note));
  assert.ok(/審核/.test((await VO.day(d)).items.find((x) => x.flow_note).flow_note)); await assert.rejects(VO.exportYuanta({ date: d, bank_id: 'C1', request_ids: [] }), /勾選/);
  assert.ok(!fr.payout_date); await assert.rejects(VO.setPayout(fr.id, { payout_date: d, payout_bank_id: 'C1' }), /外幣/); await assert.rejects(F.paid('flow:1'), /外幣/); await F.paid('flow:7'); await F.paid('flow:7'); assert.strictEqual(DB.vendor_payment_requests.find((x) => x.ext_ref === 'flow:7').status, 'paid');
  console.log('flowPayout ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
