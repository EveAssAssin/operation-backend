// services/operationalExpenseService.js
// 營運費用（電費 / 水費 / 電話與網路 ...）
//   - 建檔日、費用期間、分類、電號 fact、總金額
//   - 分帳：一筆營運費用可拆給多個門市 + 掛帳年月，總和不強制=總金額（允許四捨五入誤差）

const supabase = require('../config/supabase');

async function listExpenses({ from, to, category_id, fact_id, store_erpid } = {}) {
  let q = supabase
    .from('operational_expenses')
    .select(`
      *,
      category:entity_fact_categories!category_id ( id, code, name, icon ),
      fact:entity_facts!fact_id ( id, store_erpid, store_name, data ),
      allocations:operational_expense_allocations ( * )
    `)
    .order('entry_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (from)        q = q.gte('entry_date', from);
  if (to)          q = q.lte('entry_date', to);
  if (category_id) q = q.eq('category_id', category_id);
  if (fact_id)     q = q.eq('fact_id', fact_id);
  if (store_erpid) q = q.eq('store_erpid', store_erpid);

  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

async function getExpense(id) {
  const { data, error } = await supabase
    .from('operational_expenses')
    .select(`
      *,
      category:entity_fact_categories!category_id ( id, code, name, icon ),
      fact:entity_facts!fact_id ( id, store_erpid, store_name, data ),
      allocations:operational_expense_allocations ( * )
    `)
    .eq('id', id)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

async function createExpense(input, actor) {
  const row = {
    entry_date:   input.entry_date,
    period_from:  input.period_from,
    period_to:    input.period_to,
    category_id:  input.category_id  || null,
    fact_id:      input.fact_id      || null,
    store_erpid:  input.store_erpid  || null,
    total_amount: Number(input.total_amount) || 0,
    notes:        (input.notes || '').trim() || null,
    created_by:   actor || null,
  };
  if (!row.entry_date)                    throw new Error('建檔日必填');
  if (!row.period_from || !row.period_to) throw new Error('費用期間起訖必填');

  const { data, error } = await supabase
    .from('operational_expenses')
    .insert(row)
    .select()
    .single();
  if (error) throw new Error(error.message);

  // 若傳入 allocations，一次寫入
  const allocs = Array.isArray(input.allocations) ? input.allocations : [];
  if (allocs.length > 0) {
    const rows = allocs.map(a => ({
      operational_expense_id: data.id,
      store_erpid:            a.store_erpid,
      year_month:             a.year_month,
      amount:                 Number(a.amount) || 0,
      notes:                  a.notes || null,
    }));
    const { error: aErr } = await supabase
      .from('operational_expense_allocations')
      .insert(rows);
    if (aErr) throw new Error('分帳寫入失敗：' + aErr.message);
  }

  return getExpense(data.id);
}

async function updateExpense(id, patch) {
  const allowed = ['entry_date','period_from','period_to','category_id','fact_id','store_erpid','total_amount','notes'];
  const update = {};
  for (const k of allowed) if (patch[k] !== undefined) update[k] = patch[k];
  update.updated_at = new Date().toISOString();

  if (Object.keys(update).length > 1) {
    const { error } = await supabase
      .from('operational_expenses')
      .update(update)
      .eq('id', id);
    if (error) throw new Error(error.message);
  }
  return getExpense(id);
}

async function deleteExpense(id) {
  // allocations 因 CASCADE 會一起被砍
  const { error } = await supabase
    .from('operational_expenses')
    .delete()
    .eq('id', id);
  if (error) throw new Error(error.message);
  return { id, deleted: true };
}

// 覆寫某筆營運費用的分帳：先刪舊、再全部寫入新的
async function replaceAllocations(expenseId, allocations) {
  const { error: dErr } = await supabase
    .from('operational_expense_allocations')
    .delete()
    .eq('operational_expense_id', expenseId);
  if (dErr) throw new Error('清舊分帳失敗：' + dErr.message);

  if (Array.isArray(allocations) && allocations.length > 0) {
    const rows = allocations.map(a => ({
      operational_expense_id: expenseId,
      store_erpid:            a.store_erpid,
      year_month:             a.year_month,
      amount:                 Number(a.amount) || 0,
      notes:                  a.notes || null,
    }));
    const { error: iErr } = await supabase
      .from('operational_expense_allocations')
      .insert(rows);
    if (iErr) throw new Error('分帳寫入失敗：' + iErr.message);
  }
  return getExpense(expenseId);
}

// 供前端下拉用：撈某分類底下所有 facts（電號 / 水號 ...）+ 對應門市
async function listFactsByCategory(categoryId) {
  const { data, error } = await supabase
    .from('entity_facts')
    .select('id, store_erpid, store_name, data')
    .eq('category_id', categoryId)
    .order('store_name');
  if (error) throw new Error(error.message);
  return data || [];
}

/**
 * 查詢某個 fact 的已分帳月份
 * @param {string} factId  fact_id (UUID)
 * @param {string|null} excludeExpenseId  編輯時要排除自己（避免自己的分帳被當成「已存在」）
 * @returns {{ allocated: string[], last: string|null, next_suggested: string|null }}
 */
async function getFactAllocatedMonths(factId, excludeExpenseId = null) {
  // 先撈這個 fact 底下所有 expenses（含 allocations）
  let q = supabase
    .from('operational_expenses')
    .select('id, allocations:operational_expense_allocations(year_month)')
    .eq('fact_id', factId);
  if (excludeExpenseId) q = q.neq('id', excludeExpenseId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  // 收集去重
  const set = new Set();
  for (const e of (data || [])) {
    for (const a of (e.allocations || [])) {
      if (a.year_month) set.add(a.year_month);
    }
  }
  const allocated = Array.from(set).sort();
  const last = allocated.length > 0 ? allocated[allocated.length - 1] : null;
  // 建議：last 的下一個月，沒有則不建議
  let nextSuggested = null;
  if (last) {
    const [y, m] = last.split('-').map(Number);
    const nm = m === 12 ? 1 : m + 1;
    const ny = m === 12 ? y + 1 : y;
    nextSuggested = `${ny}-${String(nm).padStart(2, '0')}`;
  }
  return { allocated, last, next_suggested: nextSuggested };
}

/**
 * 手動新增時用號碼找電號（2026-12-11 Louis：掃碼沒有比較快）
 *   輸入電號／水號／中華電信用戶號／手機號末碼（≥3 碼數字）→ 找 entity_facts.data 任何欄位的數字「結尾相同」；
 *   ≥6 碼時「包含」也算。回傳每筆的分類、門市、對到的欄位、最後入帳月份、建議下個月、上一筆金額。
 */
const digitsOnly = (s) => String(s == null ? '' : s).replace(/\D/g, '');
// 只比對「號碼」欄位：電號 meter_id、水號 water_id、用戶號 account_id、帳號 account_no、手機 full_phone／phone_no、代碼 phone_code、網路帳號 net_account；
// 其他名字結尾是 _id／_no／phone 的新欄位也算。金額、日期、地址、密碼不比（避免 399 這種月租被當成末碼）；有 * 的遮罩號碼不比
const ID_KEYS = new Set(['meter_id', 'water_id', 'account_id', 'account_no', 'full_phone', 'phone_no', 'phone_code', 'net_account']);
const isIdKey = (k) => ID_KEYS.has(k) || (/(_id|_no|phone)$/.test(k) && !/pass|pwd/i.test(k));
function matchFact(f, q) {
  for (const [k, v] of Object.entries(f.data || {})) {
    if (v == null || typeof v === 'object' || !isIdKey(k) || String(v).includes('*')) continue;
    const d = digitsOnly(v);
    if (d.length < 3) continue;
    if (d.endsWith(q) || (q.length >= 6 && d.includes(q))) return { key: k, value: String(v) };
  }
  return null;
}
async function lookupFacts(qRaw) {
  const q = digitsOnly(qRaw);
  if (q.length < 3) throw new Error('請至少輸入 3 碼數字');
  const [{ data: facts, error }, { data: cats }] = await Promise.all([
    supabase.from('entity_facts').select('id, category_id, store_erpid, store_name, data'),
    supabase.from('entity_fact_categories').select('id, name, icon'),
  ]);
  if (error) throw new Error(error.message);
  const catMap = Object.fromEntries((cats || []).map(c => [String(c.id), c]));
  const hits = [];
  for (const f of facts || []) { const m = matchFact(f, q); if (m) hits.push({ ...f, matched: m }); }
  hits.sort((a, b) => (a.matched.value.length - b.matched.value.length) || String(a.store_name || '').localeCompare(String(b.store_name || ''), 'zh-Hant'));
  const top = hits.slice(0, 20);
  const ids = top.map(h => h.id);
  const last = {};
  if (ids.length) {
    const { data: ex } = await supabase.from('operational_expenses')
      .select('fact_id, total_amount, entry_date, allocations:operational_expense_allocations(year_month)')
      .in('fact_id', ids).order('entry_date', { ascending: false });
    for (const e of ex || []) {
      const k = String(e.fact_id); const L = last[k] || (last[k] = { months: new Set(), last_amount: null, last_entry: null });
      if (L.last_amount == null) { L.last_amount = Number(e.total_amount); L.last_entry = e.entry_date; }
      for (const a of e.allocations || []) if (a.year_month) L.months.add(a.year_month);
    }
  }
  const nextYm = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
  return { q, total: hits.length, items: top.map(h => {
    const L = last[String(h.id)]; const months = L ? [...L.months].sort() : []; const lastYm = months.length ? months[months.length - 1] : null;
    const c = catMap[String(h.category_id)] || {};
    return { id: h.id, category_id: h.category_id, category_name: c.name || null, category_icon: c.icon || null, store_erpid: h.store_erpid, store_name: h.store_name,
      matched: h.matched, data: h.data, last_ym: lastYm, next_suggested: lastYm ? nextYm(lastYm) : null, last_amount: L ? L.last_amount : null, last_entry: L ? L.last_entry : null };
  }) };
}

module.exports = {
  listExpenses, getExpense, createExpense, updateExpense, deleteExpense,
  replaceAllocations, listFactsByCategory, getFactAllocatedMonths, lookupFacts, matchFact,
};
