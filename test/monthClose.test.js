// 月報關帳：狀態流程、審核卡結案時機、數字變動擋關帳
process.env.MARKET_INTERNAL_KEY = 'k';
const test = require('node:test'); const assert = require('node:assert');
const stub = (p, exports) => { const f = require.resolve(p); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
const rows = {}; const K = (r) => `${r.ym}|${r.store_erpid}`;
function from(t) {
  let f = [], up = null;
  const all = () => (t === 'departments' ? [{ store_erpid: 'A', store_name: '甲店' }, { store_erpid: 'B', store_name: '乙店' }] : Object.values(rows)).filter((r) => f.every((g) => g(r)));
  const q = { select: () => q, order: () => q, limit: () => q, gte: (k, v) => (f.push((r) => r[k] >= v), q), eq: (k, v) => (f.push((r) => r[k] === v), q), in: (k, v) => (f.push((r) => v.includes(r[k])), q), not: (k) => (f.push((r) => r[k] != null), q),
    update: (u) => (up = u, q), upsert: async (r) => { rows[K(r)] = { ...rows[K(r)], ...r }; return { error: null }; },
    then: (ok) => { const d = all(); if (up) d.forEach((r) => Object.assign(r, up)); return Promise.resolve({ data: d.map((r) => ({ ...r })), error: null }).then(ok); } };
  return q;
}
stub('../src/config/supabase', { from });
let out = 40, boom = false, mkErr = null; const blk = {}; const bump = {}; stub('../src/services/monthlyReport', { YM: /^\d{4}-\d{2}$/, build: async (ym, store) => { if (boom) throw new Error('壞'); return { store, blockers: blk[store], totals: { total_in: 100, total_out: out }, revenue: { receipt_total: { name: '實收', amount: 100 } }, left: [{ rows: [{ code: 'rent', name: '租金', amount: out + (bump[store] || 0) }] }], right: [] }; }, storeList: async () => ({ list: [{ store_erpid: 'A', store_name: '甲店' }, { store_erpid: 'B', store_name: '乙店' }, { store_erpid: 'Z', store_name: '商城' }] }), sharedFor: async () => ({ market: { error: mkErr }, aimin: {} }), overview: async () => ({ stores: [{ store: 'A' }, { store: 'B' }] }) });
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
  const st = async () => (await MC.pending()).filter((x) => x.state !== 'none').map((x) => x.state).join(); assert.equal(await st(), 'todo,todo');
  out = 41; assert.match((await run('approve', ['A'], { seen: { total_in: 100, total_out: 40 } }))[0].error, /又變了/); assert.ok(!rows['2026-10|A'].approved_at);
  await run('approve', ['A'], { seen: { total_in: 100, total_out: 41 } });
  assert.equal(rows['2026-10|A'].status, 'review'); assert.equal(await st(), 'ok,todo');            // 確認≠關帳
  await assert.rejects(run('close'), /還有 1 家沒確認.*乙店/); assert.equal(sent.length, 1); await run('approve', ['B']);
  assert.deepEqual(sent.slice(1).map((x) => [x[0], x[1].ref === rows['2026-10|A'].close_request_ref, x[1].done]), [['/result', true, true], ['/ready', false, undefined]]); assert.equal(sent[1][1].closed, false); sent.length = 1;   // 兩家都確認 → 審核卡結案＋放「可以關帳了」
  bump.A = 5; await assert.rejects(run('close'), /甲店 的數字又變了/); assert.equal(await st(), 'todo,ok'); assert.equal((await MC.pending()).find((x) => x.store === 'A').changed, true);   // 連動改到甲店 → 重新確認，乙店也不關
  assert.deepEqual(MC.changedOf(rows['2026-10|A'].approved_seen, { left: [{ rows: [{ code: 'rent', name: '租金', amount: 46 }] }], revenue: { receipt_total: { name: '實收', amount: 100 } } }), [{ code: 'rent', name: '租金', was: 41, now: 46 }]);
  await run('approve', ['A']); sent.length = 1; mkErr = '連不上'; await assert.rejects(run('close'), /拿不到/); mkErr = null; boom = true; await assert.rejects(run('close'), /算不出來/); boom = false; assert.equal(await st(), 'ok,ok');
  assert.equal((await MC.pending()).find((x) => x.store === 'Z').state, 'none');
  assert.equal((await run('close')).filter((x) => x.ok).length, 2); assert.equal(rows['2026-10|A'].status, 'closed'); assert.equal(rows['2026-10|A'].snapshot.left[0].rows[0].amount, 46);
  assert.equal(sent.length, 3); assert.equal(sent[1][1].done && sent[1][1].closed, true); assert.deepEqual([sent[2][1].ref, sent[2][1].canceled], ['2026-10:close', false]); assert.equal((await MC.pending()).length, 0);
  assert.match((await run('unlock', ['A']))[0].skip, /全部關帳/);
  Object.assign(rows['2026-10|B'], { status: 'review', approved_at: null }); assert.ok((await run('unlock', ['A']))[0].ok); assert.equal(await st(), 'ok,todo'); Object.assign(rows['2026-10|A'], { status: 'closed' }); bump.A = 0;
});
test('退回要寫原因、清掉送審；重開後可以重送', async () => {
  await run('reopen', ['A'], { reason: 'x' }); await run('submit', ['A']); await run('request', ['A']); sent.length = 0;
  await assert.rejects(run('return', ['A']), /原因/);
  await run('return', ['A'], { reason: '租金不對' });
  assert.equal(rows['2026-10|A'].status, 'draft'); assert.equal(rows['2026-10|A'].close_request_ref, null);
  assert.equal(sent[0][1].returned, true); assert.equal(sent[0][1].note, '租金不對'); assert.equal(sent[0][1].submitter_app, '1');
  assert.deepEqual([sent[1][1].ref, sent[1][1].canceled], ['2026-10:close', true]);
  await run('submit', ['A']); await run('return', ['A'], { reason: '還沒送審就取消完成' });      // 沒送過審核 → 不通知送審人
  assert.equal(rows['2026-10|A'].status, 'draft'); assert.equal(sent.filter((x) => x[1].returned).length, 1);
  assert.ok((await run('submit', ['A']))[0].ok);
});

test('退回勾項目 → 逐項確認 → 主管按完成 → 才能再審', async () => {
  rows['2026-11|B'] = { ym: '2026-11', store_erpid: 'B', status: 'review', close_request_ref: 'r1', close_request_app: '1', updated_at: 't0' }; sent.length = 0;
  const go = (action, o) => MC.setStatus({ ym: '2026-11', stores: ['B'], action, ...me, ...o }); const r = () => rows['2026-11|B'];
  await assert.rejects(go('return', { items: [] }), /勾選/);
  await go('return', { items: [{ code: 'rent', name: '租金', amount: 100.4, note: '多一筆' }, { code: 'rent', name: '租金' }, { code: 'water', name: '水費', amount: 5 }], reason: '漏電費' });
  assert.equal(r().status, 'draft'); assert.deepEqual(r().returns[0].items.map((x) => [x.code, x.amount, x.note]), [['rent', 100, '多一筆'], ['water', 5, '']]);
  assert.equal(sent[0][1].note, '・租金：多一筆\n・水費\n漏電費'); assert.match(sent[0][1].url, /store=B&ym=2026-11/); assert.equal(sent[0][1].submitter_app, '1');
  const p11 = async () => (await MC.pending()).find((x) => x.ym === '2026-11' && x.store === 'B'); const p1 = await p11(); assert.deepEqual([p1.state, p1.items, p1.done], ['waiting', 2, 0]);
  assert.match((await go('approve'))[0].skip, /退回/); assert.match((await go('submit', { role: 'operation_lead' }))[0].skip, /2 項沒確認/);
  const ok = (code, o) => MC.confirmItem({ ym: '2026-11', store: 'B', code, done: true, by: '會計', ...o });
  await assert.rejects(ok('x'), /找不到/); await ok('rent', { reply: '已刪掉一筆' }); await ok('water'); await ok('water', { done: false }); assert.match((await go('submit', { role: 'operation_lead' }))[0].skip, /1 項.*水費/); await ok('water');
  assert.match((await go('submit', { role: 'operation_accounting' }))[0].skip, /主管/); assert.equal(r().status, 'draft');
  assert.ok((await go('submit', { role: 'operation_lead' }))[0].ok); assert.ok((await go('request'))[0].ok);
  assert.ok(r().returns[0].resent_at); assert.equal(r().returns[0].items[0].reply, '已刪掉一筆'); assert.match(sent.find((x) => x[0] === '/request')[1].note, /乙店：上次退回的 2 項已重新確認/);
  const p2 = await p11(); assert.deepEqual([p2.state, p2.again], ['todo', true]);
  await assert.rejects(ok('rent'), /沒有退回/);
  await go('approve'); await go('return', { items: [{ code: 'water', name: '水費' }] }); assert.equal(r().approved_at, null); assert.equal(r().returns.length, 2);          // 可以再退一次，舊的留著
  await ok('water'); await go('submit', { role: 'operation_lead' }); await go('request'); assert.ok((await go('approve'))[0].ok); assert.equal((await p11()).state, 'ok');
});

test('還有提醒沒處理：不能按完成、不能送審；其他門市照過', async () => {
  const go = (action) => MC.setStatus({ ym: '2026-09', stores: ['A', 'B'], action, ...me }); const by = (l) => Object.fromEntries(l.map((x) => [x.store, x]));
  blk.A = ['分店支出雜項：1 筆費用單憑證還沒核對'];
  let r = by(await go('submit')); assert.match(r.A.skip, /還有 1 項提醒沒處理：分店支出雜項/); assert.ok(r.B.ok); assert.ok(!rows['2026-09|A']);
  delete blk.A; assert.ok(by(await go('submit')).A.ok);
  blk.B = ['新的提醒']; r = by(await go('request')); assert.ok(r.A.ok); assert.match(r.B.skip, /新的提醒/); assert.ok(!rows['2026-09|B'].close_request_ref);   // 按完成之後才冒出來的也擋
  delete blk.B; assert.ok(by(await go('request')).B.ok);
  Object.assign(rows['2026-09|A'], { status: 'draft', close_request_ref: null }); boom = true; assert.match(by(await go('submit')).A.skip, /算不出來/); boom = false;
});
