// services/hrRoster.js — 人資系統全員名冊（2026-12-03 Louis：人員資料都改讀人資，營運部不再從左手同步人員）
//   GET {PAYROLL_API_URL}/op-feed/roster，header x-payroll-key＝PAYROLL_SYNC_KEY（跟差旅費寫二次薪同一把）。
//   toSync()：轉成 personnelSync 原本吃的形狀 { departments, employees, errors }（跟 leftHandApi.syncAllEmployees 一樣）。
//   跟左手版一樣：沒有客編的人照樣寫（app_number＝null）；「不指定」占位帳號、9999 開頭不進。
//   PERSONNEL_HOLD（逗號分隔員工編號）＝人資還列在職、等人資確認是否已離職的人，先不算在職（市場部、業績、統一入口同一份名單）。
const S = (v) => (v == null ? '' : String(v).trim());
const PAYROLL = () => (process.env.PAYROLL_API_URL || 'https://lohas-payroll.onrender.com/api').replace(/\/+$/, '');

/** → { members:[…在職], left:[人資標成停用的員工編號] } */
async function fetchAll() {
  const key = process.env.PAYROLL_SYNC_KEY || '';
  if (!key) throw new Error('營運系統沒設 PAYROLL_SYNC_KEY');
  const r = await fetch(`${PAYROLL()}/op-feed/roster`, { headers: { 'x-payroll-key': key }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.success) throw new Error(`人資名冊回 ${r.status}${j && j.message ? '：' + j.message : ''}`);
  const list = j.data && Array.isArray(j.data.members) ? j.data.members : null;
  if (!list) throw new Error('人資名冊格式不對');
  return { members: list, left: Array.isArray(j.data.left) ? j.data.left.map(String) : [] };
}

const holdSet = () => new Set(String(process.env.PERSONNEL_HOLD || '').split(',').map((x) => x.trim()).filter(Boolean));

/** 純函式：人資名冊 → { departments:[{store_erpid, store_name}], employees:[{store_erpid, store_name, erpid, app_number, name, jobtitle, is_active}], errors:[] } */
function toSync(members, hold = holdSet()) {
  const deps = new Map(); const employees = []; const seen = new Set(); const skipped = [];
  for (const m of members || []) {
    const erpid = S(m.erpid); const name = S(m.name);
    if (!erpid || seen.has(erpid)) continue;
    if (name.includes('不指定') || erpid.startsWith('9999')) continue;
    if (hold.has(erpid)) { skipped.push({ erpid, error: '暫時不同步（PERSONNEL_HOLD：等人資確認是否已離職）' }); continue; }
    seen.add(erpid);
    const store_erpid = S(m.store_erpid); const store_name = S(m.store_name) || '特殊部門';
    if (store_erpid && !deps.has(store_erpid)) deps.set(store_erpid, { store_erpid, store_name });
    employees.push({ store_erpid, store_name, erpid, app_number: S(m.app_number) || null, name, jobtitle: S(m.jobtitle) || null, is_active: true });
  }
  return { departments: [...deps.values()], employees, errors: skipped };
}

module.exports = { fetchAll, toSync };
