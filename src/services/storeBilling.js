// services/storeBilling.js — 店長工具「開帳資訊」（2026-12-02 Louis）：一家店一個月（月報月份，26 號結帳）各部門開帳＋各類帳單的明細
//   數字直接拿月報 build(ym, store, { withLines })（principle 9：跟月報同一份，不另算）。
//   列：各部門開帳（倉庫、企劃部、工程部、教育訓練、加工中心…）、廠商帳單、營運費用（水電網路、租金）、總部固定項（營業費用、行銷基金、折舊）、手填／調帳。
//   不列：業績、薪資、勞健保、門市自己的 ERP 費用單。不給原始帳單（附件／發票檔），只給品項、數量、金額。
const supabase = require('../config/supabase');
const MR = require('./monthlyReport');

const EXCLUDE_CODES = new Set(['salary', 'labor_insurance']);
const SKIP_SOURCES = new Set(['erp_cost', 'aimin_expense']);
const KIND = { dept: '各部門開帳', vendor: '廠商帳單', opex: '營運費用', hq: '總部固定項', adjust: '手填／調帳', other: '其他' };
const ORDER = ['dept', 'vendor', 'opex', 'hq', 'adjust', 'other'];
const r0 = (n) => Math.round(Number(n) || 0);
const head = (t) => String(t || '').split('｜')[0].trim();
const rest = (t) => String(t || '').split('｜').slice(1).join('｜').trim();

const cache = new Map();   // `${store}|${ym}` → { at, v }

/** 今天屬於哪個月報月份（cutoff 號以後算下個月） */
function currentYm(cutoff) {
  const d = new Date(Date.now() + 8 * 3600e3); let y = d.getUTCFullYear(); let m = d.getUTCMonth() + 1;
  if (d.getUTCDate() > cutoff) { m++; if (m > 12) { m = 1; y++; } }
  return `${y}-${String(m).padStart(2, '0')}`;
}

async function forStore(store, ym, { fresh } = {}) {
  store = String(store || '').trim(); if (!store) throw new Error('缺門市');
  const st = await MR.settings();
  ym = MR.YM.test(String(ym || '')) ? ym : currentYm(st.cutoff_day);
  const ck = `${store}|${ym}`; const hit = cache.get(ck);
  if (!fresh && hit && Date.now() - hit.at < 2 * 60e3) return hit.v;   // 即時開帳（2026-12-02 Louis）：快取只留 2 分鐘

  const [snap, { data: srcs }] = await Promise.all([
    MR.build(ym, store, { withLines: true }),
    supabase.from('billing_sources').select('name, short_name, source_type'),
  ]);
  const srcType = {}; for (const s of srcs || []) { srcType[s.name] = s.source_type; if (s.short_name) srcType[s.short_name] = s.source_type; }

  const lines = [];
  for (const g of [...(snap.left || []), ...(snap.right || [])]) for (const r of g.rows || []) {
    if (EXCLUDE_CODES.has(r.code) || /薪|勞健保/.test(r.name || '')) continue;
    for (const l of r.lines || []) { if (!SKIP_SOURCES.has(l.source) && Number(l.amount)) lines.push({ ...l, ledger_code: l.ledger_code || r.code, account: r.name }); }
  }
  // 帳單品項（只給這家店的那幾行；不給附件）
  const billIds = [...new Set(lines.filter((l) => l.source === 'bill').map((l) => Number(l.ref_id)).filter(Boolean))];
  const orderIds = [...new Set(lines.filter((l) => l.source === 'billing_order').map((l) => Number(l.ref_id)).filter(Boolean))];
  const [{ data: bills }, { data: orders }] = await Promise.all([
    billIds.length ? supabase.from('bills').select('id, title, period, items, received_at, submitted_at, created_at').in('id', billIds) : { data: [] },
    orderIds.length ? supabase.from('billing_orders').select('id, order_id, items, remark, signed_at, created_at').in('id', orderIds) : { data: [] },
  ]);
  const billBy = Object.fromEntries((bills || []).map((b) => [String(b.id), b]));
  const orderBy = Object.fromEntries((orders || []).map((o) => [String(o.id), o]));
  const day = (t) => (t ? new Date(Date.parse(t) + 8 * 3600e3).toISOString().slice(0, 10) : null);

  const groups = {};
  for (const l of lines) {
    let kind = 'other'; let who = head(l.ref_title) || l.account; let title = rest(l.ref_title) || l.account; let items; let date = null; let posted = null;   // posted＝這筆帳進系統的日子（給「最近新增」用）
    switch (l.source) {
      case 'storehouse': kind = 'dept'; who = '倉庫部'; title = rest(l.ref_title); date = (title.match(/^\d{4}-\d{2}-\d{2}/) || [])[0] || null; posted = date;
        items = (l.detail_items || []).map((i) => ({ name: i.name, qty: i.qty, amount: i.amount })); break;
      case 'planning_bill': kind = 'dept'; who = '企劃部（企劃品）'; break;
      case 'billing_order': { kind = 'dept'; const o = orderBy[String(l.ref_id)] || {};
        who = l.ledger_code === 'ad_budget' ? '企劃部（廣告）' : (head(l.ref_title) || '部門開帳'); date = day(o.signed_at || o.created_at); posted = day(o.created_at);
        items = (Array.isArray(o.items) ? o.items : []).map((i) => ({ name: [i.item_name, i.description].filter(Boolean).join('｜'), qty: i.quantity ?? null, amount: i.amount != null ? Number(i.amount) : null })); break; }
      case 'bill': { const b = billBy[String(l.ref_id)] || {};
        kind = srcType[who] === 'admin_dept' ? 'dept' : 'vendor'; title = b.title || title; date = day(b.received_at || b.submitted_at || b.created_at); posted = day(b.created_at);
        const mine = (Array.isArray(b.items) ? b.items : []).filter((i) => String(i.store_erpid || '') === store);
        items = mine.map((i) => ({ name: i.product_spec || i.name || '', qty: i.quantity ?? null, amount: i.total != null ? Number(i.total) : null, date: i.item_date || null })); break; }
      case 'opex': case 'recurring': case 'contract': case 'basic': case 'check': kind = 'opex'; who = l.account; break;
      case 'fixed': kind = 'hq'; who = l.account; title = rest(l.ref_title) || head(l.ref_title) || l.account; break;
      default:
        if (String(l.source).startsWith('manual_')) { const v = head(l.ref_title); kind = v ? 'vendor' : 'adjust'; who = v || l.account; title = `${l.source_name || ''}${rest(l.ref_title) ? `：${rest(l.ref_title)}` : ''}`; }
    }
    const g = (groups[kind] = groups[kind] || {}); const d = (g[who] = g[who] || { name: who, total: 0, lines: [] });
    d.total += Number(l.amount) || 0;
    d.lines.push({ account: l.account, title, amount: r0(l.amount), date, posted, fee_ym: l.fee_ym && l.fee_ym !== ym ? l.fee_ym : null, source_name: l.source_name || l.source, items: items && items.length ? items.slice(0, 300) : undefined });
  }
  // 行銷基金、折舊（月報放在分紅區塊扣）
  const dv = snap.dividend || {};
  for (const [code, label] of [['marketing_fund', '行銷基金'], ['depreciation', '折舊']]) {
    if (!r0(dv[code])) continue;
    const g = (groups.hq = groups.hq || {}); g[label] = { name: label, total: Number(dv[code]), lines: [{ account: label, title: '每月固定金額（月報分紅前扣）', amount: r0(dv[code]) }] };
  }
  const out = ORDER.filter((k) => groups[k]).map((k) => {
    const depts = Object.values(groups[k]).map((d) => ({ ...d, total: r0(d.total), lines: d.lines.sort((a, b) => String(b.posted || b.date || '').localeCompare(String(a.posted || a.date || ''))) })).sort((a, b) => b.total - a.total);
    return { kind: k, label: KIND[k], total: depts.reduce((s, d) => s + d.total, 0), depts };
  });
  const v = { store, store_name: snap.store_name, ym, cutoff_day: st.cutoff_day, is_current: ym === currentYm(st.cutoff_day),
    total: out.reduce((s, g) => s + g.total, 0), groups: out, warnings: (snap.warnings || []).filter((w) => !/實收差|業績/.test(w)).slice(0, 10), built_at: new Date().toISOString() };
  cache.set(ck, { at: Date.now(), v });
  return v;
}

module.exports = { forStore, currentYm };
