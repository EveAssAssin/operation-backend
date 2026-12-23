// services/monthClose.js —— 月報狀態：整理中 draft → 月報完成 review → 已關帳 closed（2026-12-23 從 routes/ledger、services/reportAi 收成一份）
// 關帳審核（Louis 2026-12-23）：營運副理按「月報確認完成」→ request：在諮詢頻道放一張審核卡給總經理 → 他在市場部 /month-close 看過按關帳（close）或退回（return）
//   關帳後店長、股東、月報檢視者才看得到（routes/storeReportExternal.js 只給 closed）
//   一次送多家＝同一張卡（close_request_ref），那張卡的門市都處理完才結案
const axios = require('axios');
const supabase = require('../config/supabase');
const MR = require('./monthlyReport');

const CLOSE_APPROVER = '28095198';   // 總經理
const ACTIONS = ['submit', 'request', 'close', 'reopen', 'return'];
const MARKET_BASE = process.env.MARKET_BACKEND_URL || 'https://market-backend-0544.onrender.com';
const NO_REQUEST = { close_request_ref: null, close_request_at: null, close_request_by: null, close_request_app: null };
const E = (status, message) => Object.assign(new Error(message), { status });
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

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

async function request(ym, stores, { by, app }) {
  const nm = await names(stores); const label = stores.map((s) => nm[s] || s);
  const ref = `${ym}:${Date.now().toString(36)}`;
  await market('/request', { ref, ym, store: stores.length === 1 ? stores[0] : null, stores: label, submitter_app: app, submitter_name: by, approver_app: CLOSE_APPROVER });
  must(await supabase.from('store_month_reports').update({ close_request_ref: ref, close_request_at: new Date().toISOString(), close_request_by: by, close_request_app: app })
    .eq('ym', ym).in('store_erpid', stores));
}

/** 處理完的門市所屬審核卡：全部處理完才結案；退回一定通知送審的人。諮詢頻道失敗不影響關帳 */
async function settle(ym, rows, action, by, reason) {
  for (const ref of [...new Set(rows.map((r) => r.close_request_ref).filter(Boolean))]) {
    try {
      const mine = rows.filter((r) => r.close_request_ref === ref);
      const left = must(await supabase.from('store_month_reports').select('store_erpid').eq('close_request_ref', ref).eq('status', 'review'));
      if (left.length && action !== 'return') continue;
      const nm = await names(mine.map((r) => r.store_erpid));
      await market('/result', { ref, ym, done: !left.length, returned: action === 'return', stores: mine.map((r) => nm[r.store_erpid] || r.store_erpid),
        submitter_app: mine[0].close_request_app, by_name: by, note: reason || '' });
    } catch (e) { console.warn('[monthClose settle]', ref, e.message); }
  }
}

/**
 * action：submit 月報完成｜request 發送關帳審核｜close 關帳｜return 退回整理中｜reopen 重開
 * seen：{ total_in, total_out }＝按關帳的人看到的數字；跟現在算的不一樣就不關（看完之後帳又被改過）
 */
async function setStatus({ ym, stores, action, reason, by, app, seen }) {
  if (!MR.YM.test(String(ym || ''))) throw E(400, '月份要是 YYYY-MM');
  if (!ACTIONS.includes(action)) throw E(400, `action 要是 ${ACTIONS.join('／')}`);
  const why = String(reason || '').trim().slice(0, 500);
  if ((action === 'reopen' || action === 'return') && !why) throw E(400, action === 'reopen' ? '重開一定要寫原因' : '退回要寫原因');
  if (stores === 'all') stores = (await MR.overview(ym)).stores.map((s) => s.store);
  if (!Array.isArray(stores) || !stores.length) throw E(400, '缺門市');
  stores = [...new Set(stores.map(String))];
  const now = new Date().toISOString();
  const cur = must(await supabase.from('store_month_reports').select('store_erpid, status, close_request_ref, close_request_app, snapshot->imported').eq('ym', ym).in('store_erpid', stores));
  const of = Object.fromEntries((cur || []).map((r) => [String(r.store_erpid), r]));
  const save = async (store, row) => must(await supabase.from('store_month_reports').upsert({ store_erpid: store, ym, ...row, updated_at: now }, { onConflict: 'store_erpid,ym' }));
  const out = [], ask = [], settled = [];
  for (const store of stores) {
    const c = of[store] || {}; const s0 = c.status || 'draft';
    const skip = (t) => out.push({ store, skip: t });
    try {
      if (action === 'submit') {
        if (s0 !== 'draft') { skip(s0 === 'closed' ? '已關帳' : '已經是月報完成'); continue; }
        await save(store, { status: 'review', submitted_by: by, submitted_at: now });
      } else if (action === 'request') {
        if (s0 !== 'review') { skip(s0 === 'closed' ? '已關帳' : '還沒按月報確認完成'); continue; }
        if (c.close_request_ref) { skip('已送出審核'); continue; }
        ask.push(store); continue;
      } else if (action === 'close') {
        if (s0 === 'closed') { skip('已關帳'); continue; }
        const snap = await MR.build(ym, store, { withLines: true });
        if (seen && (Math.round(snap.totals.total_in) !== Number(seen.total_in) || Math.round(snap.totals.total_out) !== Number(seen.total_out))) throw new Error('你打開之後，這份月報的數字又變了，請重新看過再關帳');
        snap.snapshot_at = now;
        await save(store, { status: 'closed', snapshot: snap, closed_by: by, closed_at: now });
        settled.push(c);
      } else if (action === 'return') {
        if (s0 !== 'review') { skip(s0 === 'closed' ? '已關帳' : '還在整理中'); continue; }
        await save(store, { status: 'draft', ...NO_REQUEST });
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
    try { await request(ym, ask, { by, app }); ask.forEach((store) => out.push({ store, ok: true })); }
    catch (e) { ask.forEach((store) => out.push({ store, error: e.message })); }
  }
  await settle(ym, settled.map((c) => ({ ...c, store_erpid: String(c.store_erpid || '') })), action, by, why);
  return out;
}

/** 等關帳的門市（送過審核、還沒關） */
async function pending() {
  const rows = must(await supabase.from('store_month_reports').select('store_erpid, ym, close_request_at, close_request_by').eq('status', 'review').not('close_request_ref', 'is', null).order('ym').order('close_request_at'));
  const nm = rows.length ? await names(rows.map((r) => r.store_erpid)) : {};
  return rows.map((r) => ({ store: r.store_erpid, store_name: nm[r.store_erpid] || r.store_erpid, ym: r.ym, requested_at: r.close_request_at, requested_by: r.close_request_by }));
}

module.exports = { setStatus, pending, CLOSE_APPROVER };
