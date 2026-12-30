// routes/vendorManage.js —— 營運管理 → 廠商管理（2026-10-20）掛 /api/vendor-manage
// 一個畫面做完：新建廠商（billing_sources vendor）＋廠商入口帳號密碼（vendor_accounts）＋出款資訊（vendor_bank_accounts 預設）。
// 出款資訊設好後，廠商出款匯出元大檔會自動用這個帳號（vendorPayoutService.payeeMap：請款指定 → 外部快照 → 廠商預設）。
const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const supabase = require('../config/supabase');
const { authorize } = require('../middleware/auth');

const ok = (res, data) => res.json({ success: true, data });
const bad = (res, e) => res.status(400).json({ success: false, message: e.message || String(e) });
const now = () => new Date().toISOString();
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');

const BA = require('../services/bankAccounts');
function checkBank(b) {
  const bank = { bank_code: digits(b.bank_code), branch_code: digits(b.branch_code), account_no: digits(b.account_no), account_name: String(b.account_name || '').trim(), note: String(b.note || '').trim() || null };
  if (!/^\d{3}$/.test(bank.bank_code)) throw new Error('銀行代碼要 3 碼（例：元大 806、台新 812）');
  if (bank.branch_code && !/^\d{4}$/.test(bank.branch_code)) throw new Error('分行代碼要 4 碼');
  if (bank.account_no.length < 8) throw new Error('帳號至少 8 碼數字');
  if (!bank.account_name) throw new Error('請填戶名（要跟存摺一樣）');
  return bank;
}
async function checkAccount(username, password, exceptId) {
  const u = String(username || '').trim();
  if (!/^[A-Za-z0-9_.@-]{4,40}$/.test(u)) throw new Error('帳號 4～40 碼英數字（可用 _ . @ -）');
  if (password !== undefined && String(password).length < 6) throw new Error('密碼至少 6 個字元');
  let q = supabase.from('vendor_accounts').select('id').eq('username', u);
  const { data } = await q.maybeSingle();
  if (data && data.id !== exceptId) throw new Error('這個帳號已經有人用了');
  return u;
}

router.use(authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head', 'operation_staff'));

// ── 清單：每家廠商＋登入帳號＋預設出款帳號 ──
router.get('/', async (req, res) => {
  try {
    const [{ data: src, error }, { data: acc }, { data: banks }] = await Promise.all([
      supabase.from('billing_sources').select('id, name, code, tax_id, contact_name, contact_phone, contact_email, notes, is_active, created_at, allowed_subject_ids, sort_order, rebate_pct, rebate_mode, split_rules, split_store_map, intermediary').eq('source_type', 'vendor').order('is_active', { ascending: false }).order('sort_order', { ascending: true, nullsFirst: false }).order('name'),
      supabase.from('vendor_accounts').select('id, source_id, username, is_active, last_login_at'),
      supabase.from('vendor_bank_accounts').select('*').order('is_default', { ascending: false }).order('created_at'),
    ]);
    if (error) throw error;
    ok(res, (src || []).map((s) => ({
      ...s,
      accounts: (acc || []).filter((a) => a.source_id === s.id),
      banks: (banks || []).filter((b) => b.source_id === s.id),
    })));
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

// ── 排序：PUT /order { ids: [依序的廠商 id] } → sort_order = 1,2,3… ──
router.put('/order', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    if (!ids.length) throw new Error('沒有排序資料');
    if (ids.length > 2000) throw new Error('太多筆');
    for (let i = 0; i < ids.length; i++) {
      const { error } = await supabase.from('billing_sources').update({ sort_order: i + 1 }).eq('id', ids[i]).eq('source_type', 'vendor');
      if (error) throw error;
    }
    ok(res, { count: ids.length });
  } catch (e) { bad(res, e); }
});

// ── 新建（一次建好：廠商＋帳號＋出款資訊）──
router.post('/', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  const b = req.body || {};
  let sourceId = null;
  try {
    const name = String(b.name || '').trim();
    if (!name) throw new Error('請填廠商名稱');
    const tax = digits(b.tax_id);
    if (tax && tax.length !== 8) throw new Error('統一編號要 8 碼');
    const wantAccount = !!(b.username || b.password);
    const username = wantAccount ? await checkAccount(b.username, b.password || '') : null;
    const bank = b.bank && (b.bank.account_no || b.bank.bank_code) ? checkBank(b.bank) : null;
    if (bank) await BA.assertNew(bank);
    const { data: dup } = await supabase.from('billing_sources').select('id').eq('source_type', 'vendor').eq('name', name).maybeSingle();
    if (dup) throw new Error('已經有同名的廠商');
    const { data: s, error } = await supabase.from('billing_sources').insert({
      source_type: 'vendor', name, tax_id: tax || null, code: String(b.code || '').trim() || null,
      contact_name: String(b.contact_name || '').trim() || null, contact_phone: String(b.contact_phone || '').trim() || null, contact_email: String(b.contact_email || '').trim() || null,
      notes: String(b.notes || '').trim() || null, is_active: true, created_at: now(), updated_at: now(),
    }).select('*').single();
    if (error) throw new Error(/code_key/.test(error.message) ? '識別碼已被使用' : error.message);
    sourceId = s.id;
    if (username) {
      const { error: e2 } = await supabase.from('vendor_accounts').insert({ source_id: s.id, username, password_hash: await bcrypt.hash(String(b.password), 10), is_active: true, created_at: now(), updated_at: now() });
      if (e2) throw new Error('建立帳號失敗：' + e2.message);
    }
    if (bank) {
      const { error: e3 } = await supabase.from('vendor_bank_accounts').insert({ source_id: s.id, ...bank, is_default: true });
      if (e3) throw new Error('建立出款資訊失敗：' + e3.message);
    }
    ok(res, s);
  } catch (e) {
    if (sourceId) {   // 後面失敗：把剛建的廠商收掉，避免留半套
      await supabase.from('vendor_accounts').delete().eq('source_id', sourceId);
      await supabase.from('vendor_bank_accounts').delete().eq('source_id', sourceId);
      await supabase.from('billing_sources').delete().eq('id', sourceId);
    }
    bad(res, e);
  }
});

// ── 修改基本資料 ──
router.patch('/:id', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  try {
    const b = req.body || {};
    const patch = { updated_at: now() };
    for (const k of ['name', 'code', 'contact_name', 'contact_phone', 'contact_email', 'notes']) if (b[k] !== undefined) patch[k] = String(b[k] || '').trim() || null;
    if (b.tax_id !== undefined) { const t = digits(b.tax_id); if (t && t.length !== 8) throw new Error('統一編號要 8 碼'); patch.tax_id = t || null; }
    if (b.is_active !== undefined) patch.is_active = !!b.is_active;
    // 指定科目：廠商分配請款時每一列只能選這些（空＝不限，由會計通過時選）
    if (b.allowed_subject_ids !== undefined) {
      const ids = [...new Set((Array.isArray(b.allowed_subject_ids) ? b.allowed_subject_ids : []).map(String).filter(Boolean))];
      const LS = require('../services/ledgerSubjects');
      for (const id of ids) {
        const s = await LS.byId(id);
        if (!s || !s.is_active) throw new Error('有科目不存在或已停用');
      }
      patch.allowed_subject_ids = ids;
    }
    // 廠商回饋（2026-11-24）：rebate_pct（0～100，空＝沒有回饋）、rebate_mode inclusive（帳單內含）／exclusive（帳單外加）
    if (b.rebate_pct !== undefined || b.rebate_mode !== undefined) {
      const pct = b.rebate_pct === '' || b.rebate_pct == null ? null : Number(b.rebate_pct);
      if (pct != null && !(pct > 0 && pct < 100)) throw new Error('回饋 % 要在 0～100 之間');
      const mode = pct == null ? null : (b.rebate_mode === 'exclusive' ? 'exclusive' : b.rebate_mode === 'inclusive' ? 'inclusive' : null);
      if (pct != null && !mode) throw new Error('請選帳單內含或帳單外加');
      patch.rebate_pct = pct; patch.rebate_mode = mode;
    }
    // 寄銷對帳單拆分（2026-11-24）：split_rules [{ match, rate, intermediary, hq }]；中間商出款資料 intermediary { name, bank_code, branch_code, account_no, account_name }
    if (b.split_rules !== undefined) {
      const raw = Array.isArray(b.split_rules) ? b.split_rules : [];
      const R = require('../services/vendorSplit').cleanRules(raw);
      if (R.length !== raw.filter((x) => x && String(x.match || '').trim()).length) throw new Error('拆分規則不對：中間商＋總部要大於 0、小於抽成％');
      patch.split_rules = R.length ? R : null;
    }
    if (b.intermediary !== undefined) {
      const m = b.intermediary || {};
      const name = String(m.name || '').trim();
      if (!name) patch.intermediary = null;
      else {
        const bank = String(m.bank_code || '').replace(/\D/g, ''); const br = String(m.branch_code || '').replace(/\D/g, ''); const acc = String(m.account_no || '').replace(/\D/g, '');
        if (bank && !/^\d{3}$/.test(bank)) throw new Error('中間商總行代碼要 3 碼');
        if (br && !/^\d{4}$/.test(br)) throw new Error('中間商分行代碼要 4 碼');
        if (acc && acc.length < 8) throw new Error('中間商帳號至少 8 碼');
        patch.intermediary = { name: name.slice(0, 60), bank_code: bank || null, branch_code: br || null, account_no: acc || null, account_name: String(m.account_name || '').trim().slice(0, 60) || null, tax_id: String(m.tax_id || '').replace(/\D/g, '').slice(0, 8) || null };
      }
    }
    if (patch.name === null) throw new Error('廠商名稱不能空白');
    const { data, error } = await supabase.from('billing_sources').update(patch).eq('id', req.params.id).eq('source_type', 'vendor').select('*').single();
    if (error) throw error;
    if ('rebate_pct' in patch) {   // 改了回饋 → 還沒核准的請款跟著重算（已核准／已付款的照原本）
      const VP = require('../services/vendorPaymentService');
      const { data: reqs } = await supabase.from('vendor_payment_requests').select('id').eq('source_id', req.params.id).in('status', ['draft', 'submitted', 'rejected']);
      for (const r of reqs || []) await VP.refreshRebate(r.id).catch(() => {});
    }
    ok(res, data);
  } catch (e) { bad(res, e); }
});

// ── 登入帳號：新增／改密碼／停用 ──
router.put('/:id/account', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  try {
    const b = req.body || {};
    const { data: cur } = await supabase.from('vendor_accounts').select('*').eq('source_id', req.params.id).order('created_at').limit(1).maybeSingle();
    if (!cur) {
      const username = await checkAccount(b.username, b.password || '');
      const { error } = await supabase.from('vendor_accounts').insert({ source_id: req.params.id, username, password_hash: await bcrypt.hash(String(b.password), 10), is_active: true, created_at: now(), updated_at: now() });
      if (error) throw error;
    } else {
      const patch = { updated_at: now() };
      if (b.username && b.username !== cur.username) patch.username = await checkAccount(b.username, undefined, cur.id);
      if (b.password) { if (String(b.password).length < 6) throw new Error('密碼至少 6 個字元'); patch.password_hash = await bcrypt.hash(String(b.password), 10); }
      if (b.is_active !== undefined) patch.is_active = !!b.is_active;
      const { error } = await supabase.from('vendor_accounts').update(patch).eq('id', cur.id);
      if (error) throw error;
    }
    ok(res, { ok: true });
  } catch (e) { bad(res, e); }
});

// ── 出款資訊（收款銀行帳號）──
router.post('/:id/banks', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  try {
    const bank = checkBank(req.body || {});
    await BA.assertNew(bank);
    const { count } = await supabase.from('vendor_bank_accounts').select('id', { count: 'exact', head: true }).eq('source_id', req.params.id);
    const isDefault = !!(req.body || {}).is_default || !count;
    if (isDefault) await supabase.from('vendor_bank_accounts').update({ is_default: false }).eq('source_id', req.params.id);
    const { data, error } = await supabase.from('vendor_bank_accounts').insert({ source_id: req.params.id, ...bank, is_default: isDefault }).select('*').single();
    if (error) throw error;
    ok(res, data);
  } catch (e) { bad(res, e); }
});
router.patch('/:id/banks/:bankId', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  try {
    const b = req.body || {};
    const patch = {};
    if (b.account_no !== undefined || b.bank_code !== undefined) { Object.assign(patch, checkBank(b)); await BA.assertNew(patch, { exceptId: req.params.bankId }); }
    if (b.is_default) { await supabase.from('vendor_bank_accounts').update({ is_default: false }).eq('source_id', req.params.id); patch.is_default = true; }
    const { data, error } = await supabase.from('vendor_bank_accounts').update(patch).eq('id', req.params.bankId).eq('source_id', req.params.id).select('*').single();
    if (error) throw error;
    ok(res, data);
  } catch (e) { bad(res, e); }
});
router.delete('/:id/banks/:bankId', authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head'), async (req, res) => {
  try {
    const { error } = await supabase.from('vendor_bank_accounts').delete().eq('id', req.params.bankId).eq('source_id', req.params.id);
    if (error) throw error;
    ok(res, { ok: true });
  } catch (e) { bad(res, e); }
});

module.exports = router;
