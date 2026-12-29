// services/salaryPeople.js —— 月報「薪資」一列點開看每個人（2026-12-30 Louis：左手人資已經我們管理，要完整帶入）
// 給總經理關帳審核（routes/storeReportExternal /close/line）與營運部後台（routes/ledger /line-detail，2026-12-30 Louis）；店長、股東只有總額。
const supabase = require('../config/supabase');
const { useHr } = require('./hrLabor');
const PAYROLL = () => (process.env.PAYROLL_API_URL || 'https://lohas-payroll.onrender.com/api').replace(/\/+$/, '');
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('zh-TW');

/** 純函式：人資回的每人薪資 ＋ 月報這一列帶入的金額 → 明細 */
function view(people, booked, hr) {
  const total = people.reduce((s, p) => s + p.amount, 0); const gap = booked == null ? 0 : total - booked;
  return {
    facts: [['人數', `${people.length} 人`], ['合計', fmt(total)], ['每人金額', hr ? '應發＋公司負擔的勞健保、勞退' : '實發＋員工自付的保費']],
    items: people.map((p) => ({ name: p.name, note: [p.now, p.items.map((i) => `${i.name} ${fmt(i.amount)}`).join('、')].filter(Boolean).join('\n'), amount: p.amount })),
    warnings: Math.abs(gap) > 1 ? [`實際合計 ${fmt(total)}，這一列只帶入 ${fmt(booked)}，差 ${fmt(gap)}（多半是離職或調走的人沒帶到）。會計可能已經用調帳補了。`] : [],
  };
}
async function detail({ store, ym }) {
  const { data: d, error } = await supabase.from('departments').select('store_name').eq('store_erpid', String(store)).maybeSingle();
  if (error) throw new Error(error.message);
  if (!d) throw new Error('找不到這家店');
  const hr = useHr(ym);
  const r = await fetch(`${PAYROLL()}/op-feed/store-salary?${new URLSearchParams({ ym, store, name: d.store_name, kind: hr ? 'hr' : 'lefthand' })}`, { headers: { 'x-payroll-key': process.env.PAYROLL_SYNC_KEY || '' }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new Error(`人資系統：${j.message || r.status}`);
  const s = hr ? null : (await require('./salaryMonth').salaryMonth(ym)).byStore[String(store)];
  return view(j.data || [], s ? s.gross : null, hr);
}
module.exports = { detail, view, SOURCES: ['lefthand_salary', 'hr_salary'] };
