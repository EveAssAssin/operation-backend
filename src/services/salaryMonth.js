// services/salaryMonth.js —— 月報「薪資」11 月以前＝左手薪資（12 月起 hrLabor）
// 2026-12-30 Louis：改讀人資留存的左手薪資（每天重抓，含離職、已調走的人）。原本自己問左手、只問「現在在門市名單上」的人 → 離職和調走的整筆漏掉，會計每月手動補。
//   門市＝那筆薪資的算薪門市（groupName）；月報「薪資」＝實發＋員工自付健保（自付是從薪資扣的，成本要加回來）
//   勞健保（公司負擔）、二代健保左手沒有 → 照舊手填
const supabase = require('../config/supabase');

const PAYROLL = () => (process.env.PAYROLL_API_URL || 'https://lohas-payroll.onrender.com/api').replace(/\/+$/, '');
const cache = new Map();
const norm = (s) => String(s || '').replace(/^愛民眼鏡/, '').replace(/\s+/g, '').replace(/店$/, '').replace(/^高應大$/, '高大');   // 高應大店改名愛民眼鏡高大店，左手還是舊名

/** 純函式：人資回的算薪門市合計 → { byStore: { erpid: { gross, net, emp_health, people, from_groups } }, unmatched:[不是門市的單位] } */
function toStores(rows, deps) {
  const byName = new Map(deps.map((d) => [norm(d.store_name), d.store_erpid])); const byStore = {}, unmatched = [];
  for (const r of rows) {
    const id = byName.get(norm(r.name));
    if (!id) { unmatched.push(r.name || '（沒寫門市）'); continue; }
    const t = (byStore[id] = byStore[id] || { gross: 0, net: 0, emp_health: 0, people: 0, from_groups: [] });
    for (const k of ['gross', 'net', 'emp_health', 'people']) t[k] += Number(r[k]) || 0;
    t.from_groups.push(r.name);
  }
  return { byStore, unmatched };
}
async function load(ym) {
  try {
    const { data: deps, error } = await supabase.from('departments').select('store_erpid, store_name').eq('report_kind', 'store');
    if (error) throw new Error(error.message);
    const r = await fetch(`${PAYROLL()}/op-feed/lh-store-salary?ym=${encodeURIComponent(ym)}`, { headers: { 'x-payroll-key': process.env.PAYROLL_SYNC_KEY || '' }, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) throw new Error(j.message || `人資系統 ${r.status}`);
    return toStores(j.data || [], deps || []);
  } catch (e) { return { byStore: {}, error: `左手薪資拿不到：${e.message}` }; }
}
/** 10 分鐘快取；同時多家店一起算月報共用同一個查詢 */
function salaryMonth(ym) {
  const hit = cache.get(ym);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.p;
  const p = load(ym); cache.set(ym, { at: Date.now(), p });
  p.then((v) => { if (v.error) cache.delete(ym); });
  return p;
}
module.exports = { salaryMonth, toStores };
