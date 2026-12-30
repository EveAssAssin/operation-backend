// services/bankAccounts.js —— 收款帳號防重複建檔（2026-12-30 Louis：新增時收款帳戶一樣，不要重複建檔）
// 同一個帳號＝銀行代碼一樣、帳號去掉符號和開頭的 0 之後一樣。資料庫另有唯一索引 vendor_bank_accounts_acct_uq（migration 070）擋同時送。
const supabase = require('../config/supabase');
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const key = (bank, no) => `${digits(bank)}|${digits(no).replace(/^0+/, '')}`;

/** 找同一個帳號 → { id, source_id, account_no, name, is_active, split_rules, rebate_pct } 或 null */
async function findSame({ bank_code, account_no }, exceptId) {
  const { data, error } = await supabase.from('vendor_bank_accounts').select('id, source_id, bank_code, account_no').eq('bank_code', digits(bank_code)).limit(1000);
  if (error) throw new Error(error.message);
  const hit = (data || []).find((a) => a.id !== exceptId && key(a.bank_code, a.account_no) === key(bank_code, account_no));
  if (!hit) return null;
  const { data: s, error: e2 } = await supabase.from('billing_sources').select('name, is_active, split_rules, rebate_pct').eq('id', hit.source_id).maybeSingle();
  if (e2) throw new Error(e2.message);
  return { ...hit, ...(s || {}) };
}
/** 已經有就擋下；hideName＝廠商自己的入口，不透露是誰的 */
async function assertNew(bank, { exceptId, hideName } = {}) {
  const s = await findSame(bank, exceptId);
  if (s) throw new Error(hideName ? '這個帳號已經建過檔，不能重複建立，請聯絡會計' : `這個帳號已經建在「${s.name || '另一家廠商'}」，不用重複建檔`);
}
module.exports = { key, findSame, assertNew };
