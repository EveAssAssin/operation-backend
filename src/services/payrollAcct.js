// services/payrollAcct.js — 會計師入口讀人資系統（2026-12-11 Louis）
//   GET {PAYROLL_API_URL}/op-feed/acct/*，header x-payroll-key＝PAYROLL_SYNC_KEY（跟人資名冊、差旅費寫二次薪同一把）
//   units＝那家事務所負責的投保單位（人資那邊會再過濾一次，只回鎖定的月份）
const PAYROLL = () => (process.env.PAYROLL_API_URL || 'https://lohas-payroll.onrender.com/api').replace(/\/+$/, '');

async function call(path, params) {
  const key = process.env.PAYROLL_SYNC_KEY || '';
  if (!key) throw new Error('營運系統沒設 PAYROLL_SYNC_KEY');
  const qs = new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v != null && v !== '')).toString();
  const r = await fetch(`${PAYROLL()}/op-feed/acct/${path}${qs ? `?${qs}` : ''}`, { headers: { 'x-payroll-key': key }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.success) throw Object.assign(new Error((j && j.message) || `人資系統回 ${r.status}`), { status: r.status === 404 ? 404 : 502 });
  return j.data;
}
const unitsQ = (units) => (units || []).map((s) => String(s).trim()).filter(Boolean).join('|');

module.exports = {
  units: () => call('units'),
  locked: (units, year) => call('locked', { units: unitsQ(units), year }),
  roster: (units, keys) => call('roster', { units: unitsQ(units), keys: (keys || []).join(',') }),
  fileUrl: (units, id) => call(`files/${Number(id) || 0}/url`, { units: unitsQ(units) }),
};
