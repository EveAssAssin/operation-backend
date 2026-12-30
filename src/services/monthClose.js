// services/monthClose.js —— 月報狀態：整理中 draft → 月報完成 review → 已關帳 closed（2026-12-23 從 routes/ledger、services/reportAi 收成一份）
// 關帳審核（Louis 2026-12-23）：營運副理按「月報確認完成」→ request：在諮詢頻道放一張審核卡給總經理 → 他在市場部 /month-close 逐家確認（approve）或退回（return）
//   關帳後店長、股東、月報檢視者才看得到（routes/storeReportExternal.js 只給 closed）
//   2026-12-30 Louis：每家先按「確認 OK」（approve，不凍結），全部門市都確認後才能關整個月（close，一次存快照）；確認後數字又變的要重新確認
//   總經理退回可以勾異常項目＋備註（returns，2026-12-30）→ 營運部逐項按已確認 → 營運部主管按完成（submit＋request）→ 總經理才能再審；退回處理中不能關帳
//   月報上還有沒處理的提醒（monthlyReport 的 blockers，例：費用單憑證還沒核對）→ 不能按完成、不能送審（2026-12-30 Louis）
//   一次送多家＝同一張卡（close_request_ref），那張卡的門市都確認或退回了就結案（2026-12-30 Louis：審完就要從待處理消失，不等關帳）
//   全部門市都確認後另放一張「可以關帳了」（ref＝ym:close），關完帳或有門市又被退回就收掉
const axios = require('axios');
const supabase = require('../config/supabase');
const MR = require('./monthlyReport');

const CLOSE_APPROVER = '28095198';   // 總經理
const ACTIONS = ['submit', 'request', 'approve', 'unlock', 'close', 'reopen', 'return'];
const MARKET_BASE = process.env.MARKET_BACKEND_URL || 'https://market-backend-0544.onrender.com';
const FRONT = (process.env.OPERATION_FRONTEND_URL || 'https://operation-frontend.onrender.com').replace(/\/+$/, '');
const NO_REQUEST = { close_request_ref: null, close_request_at: null, close_request_by: null, close_request_app: null, approved_at: null, approved_by: null, approved_seen: null };
const E = (status, message) => Object.assign(new Error(message), { status });
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

const LEADS = ['operation_lead', 'dept_head', 'super_admin'];   // 退回的月報，只有主管能按完成
/** 純函式：退回處理中的那一筆（還沒重送）；沒有＝null */
const openReturn = (rep) => { const l = (rep && Array.isArray(rep.returns) && rep.returns) || []; const x = l[l.length - 1]; return x && !x.resent_at ? x : null; };
/** 純函式：把最後一筆退回換成改過的 */
const withLast = (rep, patch) => rep.returns.map((x, i, l) => (i === l.length - 1 ? { ...x, ...patch } : x));
const clip = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
/** 純函式：一份月報每個項目的金額，確認當下存起來，之後比對有沒有變 */
function rowsOf(snap) {
  const out = {};
  for (const [k, v] of Object.entries(snap.revenue || {})) if (v && v.amount != null) out[k] = [v.name, Math.round(v.amount)];
  for (const g of [...(snap.left || []), ...(snap.right || [])]) for (const r of g.rows || []) if (r.amount) out[r.code] = [r.name, Math.round(r.amount)];
  return out;
}
/** 純函式：確認之後變了哪些項目 → [{ code, name, was, now }] */
function changedOf(seen, snap) {
  if (!seen || !seen.rows) return []; const a = seen.rows, b = rowsOf(snap);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => ({ code: k, name: (b[k] || a[k])[0], was: a[k] ? a[k][1] : 0, now: b[k] ? b[k][1] : 0 })).filter((x) => x.was !== x.now);
}
/** 純函式：總經理勾的異常項目 */
function cleanItems(items) {
  const seen = new Set();
  return (Array.isArray(items) ? items : []).slice(0, 80).map((x) => ({ code: clip(x && x.code, 60), name: clip(x && x.name, 60), amount: Math.round(Number(x && x.amount) || 0), note: clip(x && x.note, 300) }))
    .filter((x) => x.code && x.name && !seen.has(x.code) && seen.add(x.code));
}
const returnText = (items, why) => [...items.map((x) => `・${x.name}${x.note ? `：${x.note}` : ''}`), why].filter(Boolean).join('\n');

async function market(path, data) {
  const key = process.env.MARKET_INTERNAL_KEY;
  if (!key) throw new Error('營運部沒設 MARKET_INTERNAL_KEY');
  try { await axios.post(`${MARKET_BASE}/api/internal/month-close${path}`, data, { timeout: 30000, headers: { 'x-internal-key': key } }); }
  catch (e) { throw new Error(`諮詢頻道：${(e.response && e.response.data && e.response.data.message) || e.message}`); }
}
async function names(stores) {
  const d = must(await supabase.from('departments').select('store_erpid, store_name').in('store_erpid', stores));
  return Object.fromEntries((d || []).map((x) => [String(x.store_erpid), x.store_name]));
}

async function request(ym, stores, { by, app, of }) {
  const nm = await names(stores); const label = stores.map((s) => nm[s] || s);
  const ref = `${ym}:${Date.now().toString(36)}`;
  await market('/request', { ref, ym, store: stores.length === 1 ? stores[0] : null, stores: label, submitter_app: app, submitter_name: by, approver_app: CLOSE_APPROVER,
    note: stores.filter((s) => openReturn(of[s])).map((s) => `${nm[s] || s}：上次退回的${openReturn(of[s]).items.length ? ` ${openReturn(of[s]).items.length} 項` : '問題'}已重新確認`).join('\n') });
  must(await supabase.from('store_month_reports').update({ close_request_ref: ref, close_request_at: new Date().toISOString(), close_request_by: by, close_request_app: app })
    .eq('ym', ym).in('store_erpid', stores));
  for (const s of stores) if (openReturn(of[s])) must(await supabase.from('store_month_reports').update({ returns: withLast(of[s], { resent_at: new Date().toISOString(), resent_by: by }) }).eq('ym', ym).eq('store_erpid', s));
}

/** 處理完的門市所屬審核卡：全部處理完才結案；退回一定通知送審的人。諮詢頻道失敗不影響關帳 */
async function settle(ym, rows, action, by, reason) {
  const told = new Set();   // 整月關帳會有很多張卡，同一個送審人只通知一次
  for (const ref of [...new Set(rows.map((r) => r.close_request_ref).filter(Boolean))]) {
    try {
      const mine = rows.filter((r) => r.close_request_ref === ref);
      const left = must(await supabase.from('store_month_reports').select('store_erpid, approved_at').eq('close_request_ref', ref).eq('status', 'review')).filter((r) => !r.approved_at);
      if (left.length && action !== 'return') continue;
      const nm = await names(mine.map((r) => r.store_erpid));
      const to = mine[0].close_request_app; const skip = action === 'close' && told.has(to); told.add(to);
      await market('/result', { ref, ym, done: !left.length, returned: action === 'return', closed: action === 'close', stores: mine.map((r) => nm[r.store_erpid] || r.store_erpid),
        submitter_app: skip ? null : to, by_name: by, note: reason || '', url: action === 'return' && mine.length === 1 ? `${FRONT}/monthly-report?store=${encodeURIComponent(mine[0].store_erpid)}&ym=${ym}` : undefined });
    } catch (e) { console.warn('[monthClose settle]', ref, e.message); }
  }
}

/** 「可以關帳了」那張卡：每一家都確認了就放，關完帳或又有門市退回就收掉。失敗不影響關帳 */
async function closeCard(ym, action, by, app) {
  try {
    if (action !== 'approve') { await market('/result', { ref: `${ym}:close`, ym, done: true, canceled: action === 'return', by_name: by }); return; }
    const { list } = await monthStores(ym); const rows = must(await supabase.from('store_month_reports').select('store_erpid, status, approved_at').eq('ym', ym));
    const ok = new Set(rows.filter((r) => r.status === 'closed' || (r.status === 'review' && r.approved_at)).map((r) => String(r.store_erpid)));
    if (list.every((s) => ok.has(String(s.store_erpid)))) await market('/ready', { ref: `${ym}:close`, ym, count: list.length, submitter_app: app || CLOSE_APPROVER, approver_app: CLOSE_APPROVER });
  } catch (e) { console.warn('[monthClose closeCard]', ym, e.message); }
}

/** 每一家還沒處理完的提醒 → { store: [文字] }；月報算不出來也算沒處理完 */
async function blockersOf(ym, stores) {
  if (!stores.length) return {};
  const shared = await MR.sharedFor(ym, stores.map((s) => ({ store_erpid: s }))); const out = {}; const queue = [...stores];
  await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) { const s = queue.shift(); try { out[s] = (await MR.build(ym, s, shared)).blockers || []; } catch (e) { out[s] = [`月報算不出來：${e.message}`]; } } }));
  return out;
}

/**
 * action：submit 月報完成｜request 發送關帳審核｜approve 這家確認 OK｜unlock 先關掉的改回「已確認」｜close 關整個月（不看 stores）｜return 退回整理中｜reopen 重開
 * seen：{ total_in, total_out }＝按確認的人看到的數字；跟現在算的不一樣就不給過（看完之後帳又被改過）
 * items：總經理退回時勾的異常項目（有給這個欄位＝要營運部逐項確認）；role：按的人在營運部的角色
 */
async function setStatus({ ym, stores, action, reason, by, app, seen, items, role }) {
  if (!MR.YM.test(String(ym || ''))) throw E(400, '月份要是 YYYY-MM');
  if (!ACTIONS.includes(action)) throw E(400, `action 要是 ${ACTIONS.join('／')}`);
  const why = String(reason || '').trim().slice(0, 500);
  const flags = cleanItems(items);
  if ((action === 'reopen' || action === 'return') && !why && !flags.length) throw E(400, action === 'reopen' ? '重開一定要寫原因' : items ? '請勾選有問題的項目，或寫整體說明' : '退回要寫原因');
  if (action === 'close') return closeMonth(ym, by);
  if (stores === 'all') stores = (await MR.overview(ym)).stores.map((s) => s.store);
  if (!Array.isArray(stores) || !stores.length) throw E(400, '缺門市');
  stores = [...new Set(stores.map(String))];
  const now = new Date().toISOString();
  const cur = must(await supabase.from('store_month_reports').select('store_erpid, status, close_request_ref, close_request_app, returns, snapshot->imported, snapshot->revenue, snapshot->left, snapshot->right').eq('ym', ym).in('store_erpid', stores));
  const of = Object.fromEntries((cur || []).map((r) => [String(r.store_erpid), r]));
  const save = async (store, row) => must(await supabase.from('store_month_reports').upsert({ store_erpid: store, ym, ...row, updated_at: now }, { onConflict: 'store_erpid,ym' }));
  const out = [], ask = [], settled = [];
  const from = { submit: 'draft', request: 'review' }[action];
  const block = from ? await blockersOf(ym, stores.filter((s) => ((of[s] || {}).status || 'draft') === from && !(of[s] || {}).close_request_ref)) : {};
  const undone = (s) => (block[s] || []).length && `還有 ${block[s].length} 項提醒沒處理：${block[s].join('；')}`;
  for (const store of stores) {
    const c = of[store] || {}; const s0 = c.status || 'draft';
    const skip = (t) => out.push({ store, skip: t });
    try {
      if (action === 'submit') {
        if (s0 !== 'draft') { skip(s0 === 'closed' ? '已關帳' : '已經是月報完成'); continue; }
        const o = openReturn(c); const left = o ? o.items.filter((x) => !x.done) : [];
        if (left.length) { skip(`總經理退回的項目還有 ${left.length} 項沒確認（${left.map((x) => x.name).join('、')}）`); continue; }
        if (o && !LEADS.includes(role)) { skip('總經理退回的月報，要營運部主管按完成'); continue; }
        if (undone(store)) { skip(undone(store)); continue; }
        await save(store, { status: 'review', submitted_by: by, submitted_at: now });
      } else if (action === 'request') {
        if (s0 !== 'review') { skip(s0 === 'closed' ? '已關帳' : '還沒按月報確認完成'); continue; }
        if (c.close_request_ref) { skip('已送出審核'); continue; }
        if (undone(store)) { skip(undone(store)); continue; }
        ask.push(store); continue;
      } else if (action === 'approve') {
        if (s0 !== 'review' || !c.close_request_ref) { skip(s0 === 'closed' ? '已關帳' : openReturn(c) ? '已退回營運部，等他們重新確認送回來才能審' : '營運部還沒送審'); continue; }
        const snap = await MR.build(ym, store);
        if (seen && (Math.round(snap.totals.total_in) !== Number(seen.total_in) || Math.round(snap.totals.total_out) !== Number(seen.total_out))) throw new Error('你打開之後，這份月報的數字又變了，請重新看過再確認');
        await save(store, { approved_at: now, approved_by: by, approved_seen: { rows: rowsOf(snap) } });
        settled.push(c);
      } else if (action === 'unlock') {   // 之前一家一家先關掉的：整個月還沒關完，改回「已確認、還沒關帳」，帳才改得到
        if (s0 !== 'closed') { skip('還沒關帳'); continue; }
        if (c.imported) { skip('試算表匯入的月份不能改回'); continue; }
        if (!(await unfinished(ym))) { skip('這個月已經全部關帳，要改請重開'); continue; }
        await save(store, { status: 'review', closed_by: null, closed_at: null, close_request_ref: c.close_request_ref || `${ym}:unlock`, approved_at: now, approved_by: by, approved_seen: { rows: rowsOf(c) } });
      } else if (action === 'return') {
        if (s0 !== 'review') { skip(s0 === 'closed' ? '已關帳' : '還在整理中'); continue; }
        await save(store, { status: 'draft', ...NO_REQUEST, ...(items ? { returns: [...(c.returns || []), { at: now, by, note: why, items: flags }] } : {}) });
        settled.push(c);
      } else {
        if (s0 !== 'closed') { skip('還沒關帳'); continue; }
        // 試算表匯入的月份不能重開（重開後再關帳會變成系統串聯的數字、試算表的就不見了）；要修正：之後月份記調帳，或重新匯入試算表
        if (c.imported) { skip('這個月是試算表匯入的，不能重開；要修正請在之後的月份記調帳，或改試算表後重新匯入'); continue; }
        await save(store, { status: 'draft', reopened_by: by, reopened_at: now, reopen_reason: why, ...NO_REQUEST });
      }
      out.push({ store, ok: true });
    } catch (e) { out.push({ store, error: e.message }); }
  }
  if (ask.length) {
    try { await request(ym, ask, { by, app, of }); ask.forEach((store) => out.push({ store, ok: true })); }
    catch (e) { ask.forEach((store) => out.push({ store, error: e.message })); }
  }
  await settle(ym, settled.map((c) => ({ ...c, store_erpid: String(c.store_erpid || '') })), action, by, action === 'return' ? returnText(flags, why) : why);
  if (settled.length) await closeCard(ym, action, by, settled[0].close_request_app);
  return out;
}

/** 關帳要等的門市＝近半年出過月報的；從沒出過的（商城門市、馬來西亞）放 extra，不擋關帳但畫面會列出來 */
async function monthStores(ym) {
  const [y, m] = ym.split('-').map(Number); const from = new Date(Date.UTC(y, m - 7, 1)).toISOString().slice(0, 7);
  const { list } = await MR.storeList(); const had = new Set(must(await supabase.from('store_month_reports').select('store_erpid').gte('ym', from).limit(1000)).map((r) => String(r.store_erpid)));
  return { list: list.filter((s) => had.has(String(s.store_erpid))), extra: list.filter((s) => !had.has(String(s.store_erpid))) };
}
/** 這個月還有沒關帳的門市嗎 */
async function unfinished(ym) {
  const { list } = await monthStores(ym); const rows = must(await supabase.from('store_month_reports').select('store_erpid, status').eq('ym', ym).eq('status', 'closed'));
  const done = new Set(rows.map((r) => String(r.store_erpid))); return list.some((s) => !done.has(String(s.store_erpid)));
}
/** 關整個月：每一家都要「已確認」或「已關帳」；確認後數字變了的退回待確認、這次一家都不關 */
async function closeMonth(ym, by) {
  const { list } = await monthStores(ym);
  const rows = must(await supabase.from('store_month_reports').select('store_erpid, status, close_request_ref, close_request_app, approved_at, approved_seen').eq('ym', ym));
  const of = Object.fromEntries(rows.map((r) => [String(r.store_erpid), r])); const nm = Object.fromEntries(list.map((s) => [String(s.store_erpid), s.store_name]));
  const say = (l) => l.map((s) => nm[s] || s).join('、'); const ids = list.map((s) => String(s.store_erpid));
  const wait = ids.filter((s) => !(of[s] && (of[s].status === 'closed' || (of[s].status === 'review' && of[s].approved_at))));
  if (wait.length) throw E(409, `還有 ${wait.length} 家沒確認，不能關帳：${say(wait)}`);
  const todo = ids.filter((s) => of[s].status !== 'closed'); if (!todo.length) throw E(409, '這個月已經全部關帳');
  const shared = await MR.sharedFor(ym, list.filter((s) => todo.includes(String(s.store_erpid))));
  const err = shared.market.error || shared.aimin.error; if (err) throw E(502, `有資料暫時拿不到，先不關帳，請過幾分鐘再按一次（${err}）`);
  const snaps = {}; const queue = [...todo];
  await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) { const s = queue.shift(); try { snaps[s] = await MR.build(ym, s, { ...shared, withLines: true }); } catch (e) { throw E(502, `${nm[s]} 的月報算不出來，先不關帳：${e.message}`); } } }));
  const moved = todo.filter((s) => changedOf(of[s].approved_seen, snaps[s]).length);
  if (moved.length) {
    must(await supabase.from('store_month_reports').update({ approved_at: null }).eq('ym', ym).in('store_erpid', moved));
    throw E(409, `你確認之後，${say(moved)} 的數字又變了，請重新看過這 ${moved.length} 家再關帳`);
  }
  const now = new Date().toISOString(); const out = [];
  for (const store of todo) {
    try { must(await supabase.from('store_month_reports').update({ status: 'closed', snapshot: { ...snaps[store], snapshot_at: now }, closed_by: by, closed_at: now, updated_at: now }).eq('ym', ym).eq('store_erpid', store)); out.push({ store, ok: true }); }
    catch (e) { out.push({ store, error: e.message }); }
  }
  await settle(ym, todo.filter((s) => out.some((x) => x.store === s && x.ok)).map((s) => ({ ...of[s], store_erpid: s })), 'close', by, '');
  if (!(await unfinished(ym))) await closeCard(ym, 'close', by);
  const bad = out.filter((x) => x.error); if (bad.length) throw E(500, `${say(bad.map((x) => x.store))} 沒有存成功，請再按一次「關帳」`);
  return out;
}

/** 營運部逐項確認總經理退回的項目 */
async function confirmItem({ ym, store, code, done, reply, by }) {
  const rep = must(await supabase.from('store_month_reports').select('store_erpid, ym, status, returns, updated_at').eq('ym', String(ym || '')).eq('store_erpid', String(store || '')))[0];
  const o = openReturn(rep); if (!o || rep.status !== 'draft') throw E(409, '這份月報沒有退回要處理的項目，請重新整理');
  if (!o.items.some((x) => x.code === code)) throw E(404, '找不到這個項目，請重新整理');
  const now = new Date().toISOString();
  const items = o.items.map((x) => (x.code === code ? { ...x, reply: clip(reply, 300), done: !!done, done_by: done ? by : null, done_at: done ? now : null } : x));
  const got = must(await supabase.from('store_month_reports').update({ returns: withLast(rep, { items }), updated_at: now }).eq('ym', rep.ym).eq('store_erpid', rep.store_erpid).eq('updated_at', rep.updated_at).select('store_erpid'));
  if (!got.length) throw E(409, '剛剛有別人也在改這份，請再按一次');
  return true;
}

/** 還沒關完的月份，每一家現在的狀態：todo 等你確認｜ok 已確認｜waiting 已退回營運部｜draft 營運部還沒送｜closed 之前先關掉的｜none 沒出過月報、不算在內 */
async function pending() {
  const open = must(await supabase.from('store_month_reports').select('ym, status, close_request_ref, returns').in('status', ['draft', 'review']));
  const yms = [...new Set(open.filter((r) => (r.status === 'review' && r.close_request_ref) || openReturn(r)).map((r) => r.ym))].sort(); if (!yms.length) return [];
  const each = await Promise.all(yms.map(async (ym) => [ym, await monthStores(ym)])); const rows = must(await supabase.from('store_month_reports').select('store_erpid, ym, status, close_request_ref, close_request_by, returns, approved_at, approved_seen').in('ym', yms));
  const of = Object.fromEntries(rows.map((r) => [`${r.ym}|${r.store_erpid}`, r]));
  return each.flatMap(([ym, { list, extra }]) => [...extra.map((s) => ({ store: String(s.store_erpid), store_name: s.store_name, ym, state: 'none' })), ...list.map((s) => {
    const r = of[`${ym}|${s.store_erpid}`] || {}; const o = openReturn(r);
    const state = r.status === 'closed' ? 'closed' : o ? 'waiting' : r.status !== 'review' || !r.close_request_ref ? 'draft' : r.approved_at ? 'ok' : 'todo';
    return { store: String(s.store_erpid), store_name: s.store_name, ym, state, requested_by: r.close_request_by || null, again: !!(r.returns && r.returns.length), changed: state === 'todo' && !!r.approved_seen, ...(o ? { items: o.items.length, done: o.items.filter((x) => x.done).length } : {}) };
  })]);
}

module.exports = { setStatus, confirmItem, openReturn, changedOf, pending, CLOSE_APPROVER };
