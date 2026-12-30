// routes/storeReportExternal.js —— 門市月報給「店長」看（2026-10-20）
// 營運定案：店長關帳後才看得到月報、寫心得。
// 2026-12-30 Louis：先讓所有人（店長、委員、股東）看跟總經理審核同一版（科目點開有明細、憑證）；要遮哪些等月報改正完再定。每個人的薪資例外，見 closedLine。
// 呼叫端：市場部店長評核 /sm（market-backend services/smEval/monthReport.js），店長身分由市場部驗過後帶 store。
// 認證：header x-report-key；金鑰 sha256 存在 report_settings.ext_report_keys（[{hash,label}]），明碼只放在呼叫端。
//   GET  /api/external/store-report/months?store=120085     這家店已關帳的月份
//   GET  /api/external/store-report?store=120085&ym=2026-09 一個月（沒關帳＝只回狀態）
//   GET  /api/external/store-report/line?store=&ym=&source=&ref_id=  已關帳月報的一筆明細點開（股東＝/investor/line 多帶 app）
//   POST /api/external/store-report/note {store, ym, note, by}  店長心得（只有已關帳才能寫）
//   GET  /api/external/store-report/billing?store=&ym=[&fresh=1]  開帳資訊（店長工具，2026-12-02：各部門開帳＋帳單品項，不給原始帳單）
//   GET  /api/external/store-report/investor?app=…              股東（投資管理，2026-10-20）：有股份的門市＋已關帳月份
//   GET  /api/external/store-report/investor/report?app=&store=&ym=  股東看一份已關帳月報（金額＋自己的分配）
//   GET  /api/external/store-report/close/pending?app=            等關帳的月報（2026-12-23；只有總經理，app 由市場部驗過簽章後帶）
//   GET  /api/external/store-report/close/preview?app=&store=&ym=  關帳前看一份（現在的數字＋提醒）
//        2026-12-30 Louis：每個科目帶明細 lines（金額、來源、憑證）；店長／股東的 / 與 /investor/report 同天起也帶
//   GET  /api/external/store-report/close/line?app=&store=&ym=&source=&ref_id=  明細點開看底層（同營運部後台 ledgerLineDetail）
//   POST /api/external/store-report/close {app, by, action: close|return, store, ym, seen, reason}
//   股東身分＝門市基礎設定的 store_shareholders（只能挑左手「股東」部門的人）；app 由呼叫端（市場部）驗過憑證後帶
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const supabase = require('../config/supabase');

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const bad = (res, msg, code = 400) => res.status(code).json({ success: false, message: msg });
let keyCache = { at: 0, hashes: [] };
async function keyOk(req) {
  const k = String(req.headers['x-report-key'] || '');
  if (!k) return false;
  if (Date.now() - keyCache.at > 5 * 60e3) {
    const { data } = await supabase.from('report_settings').select('value').eq('key', 'ext_report_keys').maybeSingle();
    keyCache = { at: Date.now(), hashes: ((data && data.value) || []).map((x) => x.hash) };
  }
  const h = crypto.createHash('sha256').update(k).digest('hex');
  return keyCache.hashes.includes(h);
}
router.use(async (req, res, next) => { try { if (await keyOk(req)) return next(); } catch (e) { /* 落到 403 */ } bad(res, 'forbidden', 403); });

const r0 = (n) => Math.round(Number(n) || 0);
/** 總經理審核才給的一筆明細（snap 要先過 ledgerVouchers.decorateReport 才有憑證） */
const LV = require('../services/ledgerVouchers');
const lineView = (l) => ({
  source: l.source, ref_id: String(l.ref_id || ''), source_name: l.source_name || l.source, amount: r0(l.amount), fee_ym: l.fee_ym || null,
  title: LV.lineTitle(l), items: l.detail_items || [],
  vouchers: (l.vouchers || []).filter((v) => v.url).map((v) => ({ name: v.name, url: v.url, kind: v.kind })),
  no_voucher: !!((l.voucher_ref || l.source === 'erp_cost') && Number(l.amount) && !(l.vouchers || []).length),
});
/** 給外面看的月報：拿掉股東名單；lines＝每個科目帶明細 */
function managerView(snap, rep, { lines = false } = {}) {
  const rows = (groups) => (groups || []).map((g) => ({ name: g.name, total: r0(g.total), rows: (g.rows || []).filter((r) => r.amount).map((r) => ({ name: r.name, amount: r0(r.amount), ...(lines ? { code: r.code, lines: (r.lines || []).map(lineView) } : {}) })) }));
  const rv = snap.revenue || {};
  const pick = (k) => (rv[k] ? { ...(lines ? { code: k } : {}), name: rv[k].name, amount: rv[k].amount == null ? null : r0(rv[k].amount) } : null);
  const t = snap.totals || {};
  return {
    store: snap.store, store_name: snap.store_name, ym: snap.ym, closed_at: rep.closed_at,
    revenue: ['glasses_sales', 'contact_sales', 'receipt_total', 'api_pay'].map(pick).filter(Boolean),
    totals: {
      sales_total: t.sales_total, receipt_total: t.receipt_total, total_in: t.total_in, total_out: t.total_out,
      glasses_out: t.glasses_out, contact_out: t.contact_out, glasses_profit: t.glasses_profit, contact_profit: t.contact_profit, profit: t.profit,
      ratio: t.ratio, ratio_target: snap.ratio_target,
    },
    gap: snap.gap || null,
    left: rows(snap.left), right: rows(snap.right),
    dividend: snap.dividend ? { marketing_fund: r0(snap.dividend.marketing_fund), depreciation: r0(snap.dividend.depreciation), retained: r0(snap.dividend.retained), distributable: r0(snap.dividend.distributable) } : null,
    manager_note: rep.manager_note || null, manager_note_at: rep.manager_note_at || null,
    reviewer_note: rep.reviewer_note || null,
  };
}

/** 已關帳月報的憑證（讀不到不擋月報） */
const withVouchers = async (snap) => { await LV.decorateReport(snap, { role: 'super_admin' }).catch((e) => console.warn('[store report vouchers]', e.message)); return snap; };
/** 店長／股東點開一筆：只能點這份月報裡真的有的（不然換個編號就看得到別家店的單據）；每個人的薪資不給 */
async function closedLine(snap, { source, ref_id, store, ym }) {
  const has = [...(snap.left || []), ...(snap.right || [])].some((g) => (g.rows || []).some((r) => (r.lines || []).some((l) => l.source === source && String(l.ref_id || '') === String(ref_id))));
  if (!has) throw Object.assign(new Error('這份月報沒有這一筆'), { status: 404 });
  if (require('../services/salaryPeople').SOURCES.includes(source)) return { facts: [['說明', '這裡只有總額，每個人的薪資不在這裡顯示']], items: [], warnings: [] };
  return require('../services/ledgerLineDetail').detail({ source, ref_id, store, ym }, { photos: true });
}
async function sendLine(req, res) {
  const { source, ref_id, store, ym } = req.query;
  if (!source || !ref_id || !store || !YM.test(String(ym || ''))) return bad(res, '缺明細編號');
  try {
    const { data: rep, error } = await supabase.from('store_month_reports').select('status, snapshot').eq('store_erpid', String(store)).eq('ym', ym).maybeSingle();
    if (error) throw new Error(error.message);
    if (!rep || rep.status !== 'closed' || !rep.snapshot) return bad(res, '這個月還沒關帳', 409);
    res.json({ success: true, data: await closedLine(rep.snapshot, { source, ref_id, store, ym }) });
  } catch (e) { bad(res, e.message, e.status || 500); }
}
router.get('/line', sendLine);

router.get('/months', async (req, res) => {
  const store = String(req.query.store || '');
  if (!store) return bad(res, '缺門市');
  const { data, error } = await supabase.from('store_month_reports').select('ym, closed_at, manager_note_at').eq('store_erpid', store).eq('status', 'closed').order('ym', { ascending: false }).limit(240);
  if (error) return bad(res, error.message, 500);
  res.json({ success: true, data: data || [] });
});

router.get('/', async (req, res) => {
  const store = String(req.query.store || ''), ym = String(req.query.ym || '');
  if (!store || !YM.test(ym)) return bad(res, '缺門市／月份');
  const { data: rep, error } = await supabase.from('store_month_reports').select('*').eq('store_erpid', store).eq('ym', ym).maybeSingle();
  if (error) return bad(res, error.message, 500);
  if (!rep || rep.status !== 'closed' || !rep.snapshot) return res.json({ success: true, data: { closed: false, status: rep ? rep.status : 'draft' } });
  res.json({ success: true, data: { closed: true, ...managerView(await withVouchers(rep.snapshot), rep, { lines: true }) } });
});

router.post('/note', async (req, res) => {
  const b = req.body || {};
  const store = String(b.store || ''), ym = String(b.ym || '');
  if (!store || !YM.test(ym)) return bad(res, '缺門市／月份');
  const note = String(b.note || '').trim();
  if (note.length > 3000) return bad(res, '心得最多 3000 字');
  const { data: rep } = await supabase.from('store_month_reports').select('status').eq('store_erpid', store).eq('ym', ym).maybeSingle();
  if (!rep || rep.status !== 'closed') return bad(res, '這個月還沒關帳，關帳後才能寫心得', 409);
  const { error } = await supabase.from('store_month_reports').update({ manager_note: note || null, manager_note_at: new Date().toISOString(), manager_note_by: b.by ? String(b.by).slice(0, 60) : null })
    .eq('store_erpid', store).eq('ym', ym);
  if (error) return bad(res, error.message, 500);
  res.json({ success: true });
});

// ── 股東（投資管理）──────────────────────────────────────
async function erpidsOfApp(app) {
  const set = new Set();
  const { data } = await supabase.from('store_shareholders').select('erpid').eq('app_number', app);
  (data || []).forEach((x) => x.erpid && set.add(String(x.erpid)));
  try {
    const ro = await require('../services/shareholderRoster').roster(false);
    (ro.list || []).filter((x) => x.app_number === app).forEach((x) => set.add(x.erpid));
  } catch (e) { /* 左手查不到就只用已存的客編 */ }
  return [...set];
}
async function holdingsOf(app) {
  const erpids = await erpidsOfApp(app);
  if (!erpids.length) return { erpids, rows: [] };
  const { data } = await supabase.from('store_shareholders').select('store_erpid, shares, from_ym, to_ym, erpid, name').in('erpid', erpids);
  return { erpids, rows: data || [] };
}
// 月報檢視者（2026-11-21 Louis：高管 28270106 要「像店長一樣」看全門市已關帳月報，只有金額、不能改）
// 名單＝report_settings key report_viewers：["客編", …] 或 [{app, name}]；不是股東也能看所有門市，自己的分配欄位留空
let viewerCache = { at: 0, apps: [] };
async function isViewer(app) {
  if (Date.now() - viewerCache.at > 60e3) {
    const { data } = await supabase.from('report_settings').select('value').eq('key', 'report_viewers').maybeSingle();
    const v = (data && data.value) || [];
    viewerCache = { at: Date.now(), apps: (Array.isArray(v) ? v : []).map((x) => String(x && typeof x === 'object' ? x.app : x)) };
  }
  return viewerCache.apps.includes(String(app));
}
router.get('/investor', async (req, res) => {
  const app = String(req.query.app || '');
  if (!/^\d{4,20}$/.test(app)) return bad(res, '缺客編');
  const { rows } = await holdingsOf(app);
  const viewer = await isViewer(app);
  let stores = [...new Set(rows.map((r) => r.store_erpid))];
  if (viewer) {
    const { data: all } = await supabase.from('store_month_reports').select('store_erpid').eq('status', 'closed').limit(5000);
    stores = [...new Set([...stores, ...(all || []).map((x) => x.store_erpid)])];
  }
  if (!stores.length) return res.json({ success: true, data: { name: null, stores: [], viewer } });
  const [{ data: deps }, { data: reps }] = await Promise.all([
    supabase.from('departments').select('store_erpid, store_name').in('store_erpid', stores),
    supabase.from('store_month_reports').select('store_erpid, ym, closed_at, snapshot').in('store_erpid', stores).eq('status', 'closed').order('ym', { ascending: false }).limit(viewer ? 3000 : 400),
  ]);
  const nm = new Map((deps || []).map((d) => [d.store_erpid, d.store_name]));
  const out = stores.map((st) => {
    const mine = rows.filter((r) => r.store_erpid === st);
    const months = (reps || []).filter((r) => r.store_erpid === st && (viewer || mine.some((h) => h.from_ym <= r.ym && (!h.to_ym || h.to_ym >= r.ym))))
      .slice(0, 24).map((r) => {
        const t = (r.snapshot && r.snapshot.totals) || {};
        const me = ((r.snapshot && r.snapshot.shareholders) || []).find((h) => mine.some((x) => x.erpid && String(x.erpid) === String(h.erpid)));
        return { ym: r.ym, closed_at: r.closed_at, profit: t.profit == null ? null : r0(t.profit), my_amount: me ? r0(me.amount) : null };
      });
    return { store: st, store_name: nm.get(st) || st, holdings: mine.map((h) => ({ shares: h.shares, from_ym: h.from_ym, to_ym: h.to_ym })), months };
  });
  if (viewer) out.sort((a, b) => (b.holdings.length - a.holdings.length) || String(a.store_name).localeCompare(String(b.store_name), 'zh-Hant'));
  res.json({ success: true, data: { name: rows[0] ? rows[0].name : null, stores: out, viewer } });
});
router.get('/investor/report', async (req, res) => {
  const app = String(req.query.app || ''), store = String(req.query.store || ''), ym = String(req.query.ym || '');
  if (!/^\d{4,20}$/.test(app) || !store || !YM.test(ym)) return bad(res, '缺客編／門市／月份');
  const { rows } = await holdingsOf(app);
  const mine = rows.filter((r) => r.store_erpid === store && r.from_ym <= ym && (!r.to_ym || r.to_ym >= ym));
  if (!mine.length && !(await isViewer(app))) return bad(res, '你在這家店這個月沒有股份', 403);
  const { data: rep, error } = await supabase.from('store_month_reports').select('*').eq('store_erpid', store).eq('ym', ym).maybeSingle();
  if (error) return bad(res, error.message, 500);
  if (!rep || rep.status !== 'closed' || !rep.snapshot) return res.json({ success: true, data: { closed: false, status: rep ? rep.status : 'draft' } });
  const v = managerView(await withVouchers(rep.snapshot), rep, { lines: true });
  delete v.manager_note; delete v.manager_note_at;
  const me = (rep.snapshot.shareholders || []).find((h) => mine.some((x) => x.erpid && String(x.erpid) === String(h.erpid)));
  res.json({ success: true, data: { closed: true, ...v, my: mine.length ? { shares: mine.reduce((a, h) => a + Number(h.shares), 0), amount: me ? r0(me.amount) : null } : null } });
});

router.get('/investor/line', async (req, res) => {
  const app = String(req.query.app || ''), store = String(req.query.store || ''), ym = String(req.query.ym || '');
  if (!/^\d{4,20}$/.test(app)) return bad(res, '缺客編');
  const { rows } = await holdingsOf(app);
  if (!rows.some((r) => r.store_erpid === store && r.from_ym <= ym && (!r.to_ym || r.to_ym >= ym)) && !(await isViewer(app))) return bad(res, '你在這家店這個月沒有股份', 403);
  return sendLine(req, res);
});

// 即時月報（店長工具，2026-11-17）：GET /api/external/store-report/live?store=&ym=  最新一天的快照＋本月趨勢（店長、總部都能看，含淨利）
// 開帳資訊（2026-12-02 Louis：店長工具新頁）：一個月（月報月份）各部門開帳＋各類帳單明細，不給原始帳單；services/storeBilling.js
router.get('/billing', async (req, res) => {
  const store = String(req.query.store || '').trim();
  if (!store) return bad(res, '缺 store');
  try { res.json({ success: true, data: await require('../services/storeBilling').forStore(store, req.query.ym, { fresh: req.query.fresh === '1' }) }); }
  catch (e) { console.error('[store-report billing]', e.message); bad(res, e.message, 500); }
});
router.get('/live', async (req, res) => {
  const store = String(req.query.store || '').trim();
  if (!store) return bad(res, '缺 store');
  try { const d = await require('../services/liveReport').latest(store, YM.test(String(req.query.ym || '')) ? req.query.ym : null); res.json({ success: true, data: d }); }
  catch (e) { bad(res, e.message, 500); }
});

// ── 關帳審核（2026-12-23 Louis）：總經理從諮詢頻道審核卡進市場部 /month-close，看過按關帳 ──
const MC = require('../services/monthClose');
router.use('/close', (req, res, next) => (String(req.query.app || (req.body || {}).app || '') === MC.CLOSE_APPROVER ? next() : bad(res, '關帳審核只有總經理可以看', 403)));
router.get('/close/pending', async (req, res) => {
  try { res.json({ success: true, data: await MC.pending() }); } catch (e) { bad(res, e.message, 500); }
});
router.get('/close/preview', async (req, res) => {
  const store = String(req.query.store || ''), ym = String(req.query.ym || '');
  if (!store || !YM.test(ym)) return bad(res, '缺門市／月份');
  try {
    const { data: rep, error } = await supabase.from('store_month_reports').select('*').eq('store_erpid', store).eq('ym', ym).maybeSingle();
    if (error) throw error;
    const closed = !!(rep && rep.status === 'closed' && rep.snapshot);
    const d = closed ? rep.snapshot : await require('../services/monthlyReport').build(ym, store, { withLines: true });
    await LV.decorateReport(d, { role: 'super_admin' }).catch((e) => console.warn('[close preview vouchers]', e.message));   // 憑證讀不到不擋審核
    res.json({ success: true, data: { ...managerView(d, rep || {}, { lines: true }), closed: true, status: rep ? rep.status : 'draft', warnings: d.warnings || [], approved_at: (rep && rep.status === 'review' && rep.approved_at) || null, changed: rep && rep.status === 'review' ? MC.changedOf(rep.approved_seen, d) : [],
      last_return: (rep && rep.returns && rep.returns[rep.returns.length - 1]) || null, seen: { total_in: r0(d.totals.total_in), total_out: r0(d.totals.total_out) } } });
  } catch (e) { bad(res, e.message, 500); }
});
router.get('/close/line', async (req, res) => {
  const { source, ref_id, store, ym } = req.query;
  if (!source || !ref_id || !store || !YM.test(String(ym || ''))) return bad(res, '缺明細編號');
  const SP = require('../services/salaryPeople');
  if (SP.SOURCES.includes(source)) { try { return res.json({ success: true, data: await SP.detail({ store, ym }) }); } catch (e) { return bad(res, e.message, 500); } }   // 每個人的薪資
  try { res.json({ success: true, data: await require('../services/ledgerLineDetail').detail({ source, ref_id, store, ym }, { photos: true }) }); } catch (e) { bad(res, e.message, 500); }
});
router.post('/close', async (req, res) => {
  const b = req.body || {};
  if (!['approve', 'return', 'unlock', 'close'].includes(b.action)) return bad(res, '請重新整理頁面再試');
  if (b.action === 'approve' && !b.seen) return bad(res, '請先打開月報看過再確認');
  if (b.action === 'close' && b.store) return bad(res, '現在改成全部門市確認後一次關帳，請重新整理頁面');   // 舊頁面的單店關帳
  try {
    const [r] = await MC.setStatus({ ym: b.ym, stores: Array.isArray(b.stores) ? b.stores : [String(b.store || '')].filter(Boolean), action: b.action, reason: b.reason, items: b.action === 'return' ? b.items || [] : undefined, seen: b.seen, by: b.by, app: b.app });
    if (!r.ok) return bad(res, r.error || r.skip, 409);
    res.json({ success: true });
  } catch (e) { bad(res, e.message, e.status || 500); }
});

module.exports = router;
module.exports._test = { managerView, closedLine };
