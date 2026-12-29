// services/hrLabor.js —— 月報「薪資」12 月起改抓人資系統（2026-12-11 Louis：公司負擔的勞健保／勞退／二代健保併入薪資）
// 人資系統 lohas-payroll GET /api/op-feed/store-labor?ym=（x-payroll-key＝PAYROLL_SYNC_KEY）
//   每店：應發（一次薪＋二次薪實發＋員工自付勞健保）＋公司勞保（含就保、職災）＋公司健保＋勞退 6%＋二代健保（雇主補充保費）
// 11 月（含）以前照舊抓左手（salaryMonth）。回傳格式跟 salaryMonth 對齊：{ byStore, error?, hr:true, runs }
const HR_FROM = process.env.HR_SALARY_FROM || '2026-12';
const PAYROLL = () => (process.env.PAYROLL_API_URL || 'https://lohas-payroll.onrender.com/api').replace(/\/+$/, '');
const cache = new Map();

function useHr(ym) { return String(ym) >= HR_FROM; }
function hrLabor(ym) {
  const hit = cache.get(ym);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.p;
  const p = (async () => {
    const key = process.env.PAYROLL_SYNC_KEY || '';
    if (!key) return { byStore: {}, error: '營運系統沒設 PAYROLL_SYNC_KEY，拿不到人資薪資', hr: true };
    try {
      const r = await fetch(`${PAYROLL()}/op-feed/store-labor?ym=${encodeURIComponent(ym)}`, { headers: { 'x-payroll-key': key }, signal: AbortSignal.timeout(30000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.success === false) throw new Error(j.message || `人資系統 ${r.status}`);
      return { byStore: j.data.stores || {}, runs: j.data.runs || [], lefthand: !!j.data.lefthand, rates: j.data.rates || null, hr: true };
    } catch (e) { return { byStore: {}, error: `人資薪資拿不到：${e.message}`, hr: true }; }
  })();
  cache.set(ym, { at: Date.now(), p });
  p.then((v) => { if (v.error) cache.delete(ym); });
  return p;
}
module.exports = { hrLabor, useHr, HR_FROM };
