// 月報關帳：狀態流程、審核卡結案時機、數字變動擋關帳
process.env.MARKET_INTERNAL_KEY = 'k';
const test = require('node:test'); const assert = require('node:assert');
const stub = (p, exports) => { const f = require.resolve(p); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
const rows = {}; const K = (r) => `${r.ym}|${r.store_erpid}`;
function from(t) {
  let f = [], up = null;
  const all = () => (t === 'departments' ? [{ store_erpid: 'A', store_name: '甲店' }, { store_erpid: 'B', store_name: '乙店' }] : Object.values(rows)).filter((r) => f.every((g) => g(r)));
  const q = { select: () => q, order: () => q, eq: (k, v) => (f.push((r) => r[k] === v), q), in: (k, v) => (f.push((r) => v.includes(r[k])), q), not: (k) => (f.push((r) => r[k] != null), q),
    update: (u) => (up = u, q), upsert: async (r) => { rows[K(r)] = { ...rows[K(r)], ...r }; return { error: null }; },
    then: (ok) => { const d = all(); if (up) d.forEach((r) => Object.assign(r, up)); return Promise.resolve({ data: d.map((r) => ({ ...r })), error: null }).then(ok); } };
  return q;
}
stub('../src/config/supabase', { from });
let out = 40; stub('../src/services/monthlyReport', { YM: /^\d{4}-\d{2}$/, build: async (ym, store) => ({ store, totals: { total_in: 100, total_out: out } }), overview: async () => ({ stores: [{ store: 'A' }, { store: 'B' }] }) });
const sent = []; let down = false;
stub('axios', { post: async (u, d) => { if (down) throw new Error('down'); sent.push([u.split('month-close')[1], d]); } });
const MC = require('../src/services/monthClose');
const ym = '2026-10', me = { by: '副理', app: '1' };
const run = (action, stores, o) => MC.setStatus({ ym, stores, action, ...me, ...o });

test('送審 → 關帳 → 卡片全部處理完才結案', async () => {
  assert.ok((await run('request', ['A']))[0].skip);              // 還沒完成不能送審
  await run('submit', 'all');
  down = true; assert.ok((await run('request', ['A']))[0].error); assert.ok(!rows['2026-10|A'].close_request_ref); down = false;   // 諮詢頻道失敗＝沒送出，可以再按
  assert.equal((await run('request', 'all')).filter((x) => x.ok).length, 2);
  assert.equal(sent.length, 1); assert.deepEqual(sent[0][1].stores, ['甲店', '乙店']); assert.equal(sent[0][1].approver_app, MC.CLOSE_APPROVER);
  assert.ok((await run('request', ['A']))[0].skip);              // 不重複送
  assert.equal((await MC.pending()).length, 2);
  out = 41; assert.match((await run('close', ['A'], { seen: { total_in: 100, total_out: 40 } }))[0].error, /又變了/); assert.equal(rows['2026-10|A'].status, 'review');
  await run('close', ['A'], { seen: { total_in: 100, total_out: 41 } });
  assert.equal(rows['2026-10|A'].status, 'closed'); assert.equal(rows['2026-10|A'].snapshot.totals.total_out, 41);
  assert.equal(sent.length, 1);                                  // 乙店還沒處理 → 不結案
  await run('close', ['B']); assert.equal(sent.length, 2); assert.equal(sent[1][1].done, true);
});
test('退回要寫原因、清掉送審；重開後可以重送', async () => {
  await run('reopen', ['A'], { reason: 'x' }); await run('submit', ['A']); await run('request', ['A']); sent.length = 0;
  await assert.rejects(run('return', ['A']), /原因/);
  await run('return', ['A'], { reason: '租金不對' });
  assert.equal(rows['2026-10|A'].status, 'draft'); assert.equal(rows['2026-10|A'].close_request_ref, null);
  assert.equal(sent[0][1].returned, true); assert.equal(sent[0][1].note, '租金不對'); assert.equal(sent[0][1].submitter_app, '1');
  await run('submit', ['A']); await run('return', ['A'], { reason: '還沒送審就取消完成' });      // 沒送過審核 → 不動諮詢頻道
  assert.equal(rows['2026-10|A'].status, 'draft'); assert.equal(sent.length, 1);
  assert.ok((await run('submit', ['A']))[0].ok);
});
