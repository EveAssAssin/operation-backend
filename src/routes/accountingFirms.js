// routes/accountingFirms.js —— 營運管理 → 廠商管理 →「新增會計事務所」（2026-12-11 Louis）掛 /api/accounting-firms
//   會計事務所＝基本資料＋負責的投保單位（insure_units，人資系統的投保單位名稱）＋會計師入口帳號密碼（accounting_firm_accounts）
//   會計師入口：/accountant/login（routes/accountant.js）
const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const supabase = require('../config/supabase');
const { authorize } = require('../middleware/auth');
const PA = require('../services/payrollAcct');

const ok = (res, data) => res.json({ success: true, data });
const bad = (res, e) => res.status(e.status || 400).json({ success: false, message: e.message || String(e) });
const now = () => new Date().toISOString();
const T = (v, n) => String(v == null ? '' : v).trim().slice(0, n) || null;

async function checkAccount(username, password, exceptId) {
  const u = String(username || '').trim();
  if (!/^[A-Za-z0-9_.@-]{4,40}$/.test(u)) throw new Error('帳號 4～40 碼英數字（可用 _ . @ -）');
  if (password !== undefined && String(password).length < 8) throw new Error('密碼至少 8 個字元');
  const { data } = await supabase.from('accounting_firm_accounts').select('id').eq('username', u).maybeSingle();
  if (data && data.id !== exceptId) throw new Error('這個帳號已經有人用了');
  return u;
}
function fields(b) {
  const o = {};
  for (const [k, n] of [['name', 60], ['tax_id', 10], ['contact_name', 40], ['contact_phone', 30], ['contact_email', 80], ['notes', 300]]) if (b[k] !== undefined) o[k] = T(b[k], n);
  if (b.insure_units !== undefined) o.insure_units = [...new Set((Array.isArray(b.insure_units) ? b.insure_units : []).map((s) => String(s).trim()).filter(Boolean))].slice(0, 100);
  if (b.is_active !== undefined) o.is_active = !!b.is_active;
  return o;
}

router.use(authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head', 'operation_staff'));
const W = authorize('operation_accounting', 'operation_lead', 'super_admin', 'dept_head');

router.get('/', async (req, res) => {
  try {
    const [{ data: firms, error }, { data: accs }] = await Promise.all([
      supabase.from('accounting_firms').select('*').order('is_active', { ascending: false }).order('name'),
      supabase.from('accounting_firm_accounts').select('id, firm_id, username, is_active, last_login_at'),
    ]);
    if (error) throw error;
    ok(res, (firms || []).map((f) => ({ ...f, accounts: (accs || []).filter((a) => a.firm_id === f.id) })));
  } catch (e) { bad(res, e); }
});
router.get('/insure-units', async (req, res) => { try { ok(res, await PA.units()); } catch (e) { bad(res, e); } });
router.get('/:id/logs', async (req, res) => {
  try { const { data } = await supabase.from('accounting_firm_logs').select('*').eq('firm_id', Number(req.params.id) || 0).order('at', { ascending: false }).limit(100); ok(res, data || []); } catch (e) { bad(res, e); }
});

router.post('/', W, async (req, res) => {
  try {
    const b = req.body || {}; const o = fields(b);
    if (!o.name) throw new Error('請填事務所名稱');
    const { data: dup } = await supabase.from('accounting_firms').select('id').eq('name', o.name).maybeSingle();
    if (dup) throw new Error('已經有同名的事務所');
    const username = b.username ? await checkAccount(b.username, b.password) : null;
    if (username && !b.password) throw new Error('請填密碼');
    const { data: f, error } = await supabase.from('accounting_firms').insert({ ...o, created_by: req.user ? String(req.user.name || req.user.member_id || '') || null : null, created_at: now(), updated_at: now() }).select('*').single();
    if (error) throw error;
    if (username) {
      const { error: e2 } = await supabase.from('accounting_firm_accounts').insert({ firm_id: f.id, username, password_hash: await bcrypt.hash(String(b.password), 10), is_active: true, created_at: now(), updated_at: now() });
      if (e2) { await supabase.from('accounting_firms').delete().eq('id', f.id); throw e2; }
    }
    ok(res, f);
  } catch (e) { bad(res, e); }
});

router.patch('/:id', W, async (req, res) => {
  try {
    const o = fields(req.body || {});
    if (o.name === null) throw new Error('名稱不能空白');
    const { data, error } = await supabase.from('accounting_firms').update({ ...o, updated_at: now() }).eq('id', Number(req.params.id) || 0).select('*').single();
    if (error) throw error;
    ok(res, data);
  } catch (e) { bad(res, e); }
});

/** 設定／修改登入帳號密碼（password 空白＝只改帳號或啟用狀態） */
router.put('/:id/account', W, async (req, res) => {
  try {
    const b = req.body || {}; const firmId = Number(req.params.id) || 0;
    const { data: cur } = await supabase.from('accounting_firm_accounts').select('*').eq('firm_id', firmId).order('created_at').limit(1).maybeSingle();
    if (!cur) {
      const username = await checkAccount(b.username, b.password);
      if (!b.password) throw new Error('請填密碼');
      const { error } = await supabase.from('accounting_firm_accounts').insert({ firm_id: firmId, username, password_hash: await bcrypt.hash(String(b.password), 10), is_active: true, created_at: now(), updated_at: now() });
      if (error) throw error;
    } else {
      const patch = { updated_at: now() };
      if (b.username !== undefined && b.username !== cur.username) patch.username = await checkAccount(b.username, undefined, cur.id);
      if (b.password) { if (String(b.password).length < 8) throw new Error('密碼至少 8 個字元'); patch.password_hash = await bcrypt.hash(String(b.password), 10); }
      if (b.is_active !== undefined) patch.is_active = !!b.is_active;
      const { error } = await supabase.from('accounting_firm_accounts').update(patch).eq('id', cur.id);
      if (error) throw error;
    }
    ok(res, { ok: true });
  } catch (e) { bad(res, e); }
});

module.exports = router;
