// 月報明細底層：帳單只列這家店的品項、部門開帳看得到做了什麼、同一張修繕單兩邊都開帳要提醒（潭子店 2026-10 實例）
const test = require('node:test'); const assert = require('node:assert');
const T1 = '957c7b0d-31af-4b6e-8034-2388db85f0a8', T2 = '11111111-31af-4b6e-8034-2388db85f0a8', B = 'ec0b32e6-58eb-4a72-ba77-37bbead4d23c', O1 = 'aed0bc6a-345a-46bb-be6e-fa425987d03f', O2 = 'bbbbbbbb-345a-46bb-be6e-fa425987d03f', M = 'cccccccc-345a-46bb-be6e-fa425987d03f';
const raw = { id: T1, number: 'RPR-1', photos: ['p.jpg'], detail_url: 'http://d', description: '投射燈不亮' };
const db = {
  bills: [{ id: B, bill_no: 'BILL-1', title: '修繕請款', total_amount: 5000, source_id: 's', items: [
    { doc_number: 'RPR-1', store_erpid: '120072', product_spec: '招牌看板', quantity: 1, total: 4000 }, { doc_number: 'RPR-9', store_erpid: '999', product_spec: '別家', total: 1000 }] }],
  billing_sources: [{ id: 's', name: '外部工務師' }],
  bill_allocations: [{ bill_id: B, store_erpid: '120072', allocated_amount: 4000 }, { bill_id: B, store_erpid: '999', allocated_amount: 1000 }],
  vendor_payment_requests: [{ request_no: 'REQ-1', title: '修繕請款', engineer_name: '王師傅', status: 'paid', linked_bill_id: B, ticket_details: [{ number: 'RPR-1', raw }] }],
  billing_orders: [{ id: O1, order_id: T1, source_type: 'repair', store_erpid: '120072', amount: 4000, billing_category: '工程部', items: [{ item_name: '招牌看板', description: '投射燈不亮*4', completion_notes: '更換變壓器', labor_cost: 3000, material_cost: 1000, amount: 4000 }] },
    { id: O2, order_id: T2, source_type: 'repair', store_erpid: '120072', amount: 500, billing_category: '工程部', items: [{ item_name: '其他', amount: 500 }] }],
  ledger_manual_entries: [{ id: M, reason: '系統重複開帳', created_by: '會計', report_ym: '2026-10' }], expense_vouchers: [],
};
function from(t) {
  const f = []; const all = () => db[t].filter((r) => f.every((g) => g(r)));
  const q = { select: () => q, order: () => q, limit: () => q, eq: (k, v) => (f.push((r) => r[k] === v), q), in: (k, v) => (f.push((r) => v.includes(r[k])), q), is: () => q, not: (k) => (f.push((r) => r[k] != null), q),
    contains: (k, v) => (f.push((r) => r[k].some((x) => x.raw.id === JSON.parse(v)[0].raw.id)), q), maybeSingle: async () => ({ data: all()[0] || null }), then: (y, n) => Promise.resolve({ data: all(), error: null }).then(y, n) };
  return q;
}
const f = require.resolve('../src/config/supabase'); require.cache[f] = { id: f, filename: f, loaded: true, exports: { from } };
const { detail, nameOrders } = require('../src/services/ledgerLineDetail');
const get = (source, ref_id, o = { photos: true }) => detail({ source, ref_id, store: '120072', ym: '2026-10' }, o);

test('帳單：只列這家店、帶工單說明與照片、提醒重複', async () => {
  const d = await get('bill', B);
  assert.deepEqual(d.items.map((i) => [i.name, i.amount, i.link, i.photos]), [['招牌看板', 4000, 'http://d', ['p.jpg']]]);
  assert.match(d.warnings[0], /1 張修繕單（4,000）/);
  assert.match(Object.fromEntries(d.facts)['整張帳單'], /5,000（分給 2 個單位，這家 4,000）/);
  assert.deepEqual((await get('bill', B, {})).items[0].photos, []);   // 看不到憑證的人也看不到照片
});
test('部門開帳：看得到做了什麼；只有兩邊都開的才提醒', async () => {
  const d = await get('billing_order', O1);
  assert.match(d.items[0].note, /投射燈不亮\*4\n處理：更換變壓器\n工資 3,000＋材料 1,000/); assert.match(d.warnings[0], /REQ-1/);
  assert.deepEqual((await get('billing_order', O2)).warnings, []);
});
test('調帳看得到原因；沒資料表的來源回 null', async () => {
  assert.equal(Object.fromEntries((await get('manual_adjust', M)).facts)['原因'], '系統重複開帳');
  assert.equal(await get('card_fee', 'cf-1'), null); assert.equal(await get('constructor', B), null);
});
test('標題的編號換成品項，有說明的不動', async () => {
  const ls = [{ source: 'billing_order', ref_id: O1, ref_title: `工程部｜${T1}` }, { source: 'billing_order', ref_id: O2, ref_title: '企劃部｜新竹生日貼文' }];
  await nameOrders(ls); assert.deepEqual(ls.map((l) => l.ref_title), ['工程部｜招牌看板：投射燈不亮*4', '企劃部｜新竹生日貼文']);
});
