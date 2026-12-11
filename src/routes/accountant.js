// routes/accountant.js —— 會計師入口（2026-12-11 Louis）掛 /api/accountant，獨立 JWT（type＝accountant），跟系統用戶、廠商都分開
//   會計事務所在「廠商管理 → 會計事務所」建立（routes/accountingFirms.js）；只看得到自己負責的投保單位，
//   而且只有營運部主管在人資系統確認鎖定的工資清冊，加上人資上傳的所有勞保 e化網檔案。
//   資料在人資系統（services/payrollAcct.js → /api/op-feed/acct/*）；每次查看、下載都記在 accounting_firm_logs。
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const supabase = require('../config/supabase');
const PA = require('../services/payrollAcct');

const SECRET = process.env.ACCOUNTANT_JWT_SECRET || process.env.VENDOR_JWT_SECRET || process.env.JWT_SECRET || 'accountant-secret-change-me';
const ok = (res, data) => res.json({ success: true, data });
const bad = (res, code, message) => res.status(code).json({ success: false, message });

// 登入失敗太多次先擋 15 分鐘（帳號＋IP）
const fails = new Map();
const failKey = (req, u) => `${String(u || '').toLowerCase()}|${req.ip}`;
const blocked = (k) => { const f = fails.get(k); return f && f.n >= 5 && Date.now() - f.at < 15 * 60e3; };
const failed = (k) => { const f = fails.get(k); fails.set(k, { n: f && Date.now() - f.at < 15 * 60e3 ? f.n + 1 : 1, at: Date.now() }); };

async function log(req, action, target) {
  try { await supabase.from('accounting_firm_logs').insert({ firm_id: req.acct.firm.id, account_id: req.acct.id, action, target: target ? String(target).slice(0, 300) : null }); } catch (e) { /* 紀錄失敗不擋 */ }
}

async function auth(req, res, next) {
  try {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return bad(res, 401, '請先登入');
    let p; try { p = jwt.verify(h.slice(7), SECRET); } catch { return bad(res, 401, '登入已過期，請重新登入'); }
    if (p.type !== 'accountant') return bad(res, 401, '請先登入');
    const { data: a } = await supabase.from('accounting_firm_accounts').select('id, firm_id, username, is_active').eq('id', p.accountId).maybeSingle();
    if (!a || !a.is_active) return bad(res, 401, '帳號已停用');
    const { data: f } = await supabase.from('accounting_firms').select('id, name, insure_units, is_active').eq('id', a.firm_id).maybeSingle();
    if (!f || !f.is_active) return bad(res, 401, '事務所已停用');
    req.acct = { ...a, firm: f };
    next();
  } catch (e) { bad(res, 500, '認證服務異常'); }
}

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) return bad(res, 400, '請輸入帳號與密碼');
    const k = failKey(req, username);
    if (blocked(k)) return bad(res, 429, '登入失敗太多次，請 15 分鐘後再試');
    const { data: a } = await supabase.from('accounting_firm_accounts').select('id, firm_id, username, password_hash, is_active').eq('username', String(username).trim()).maybeSingle();
    if (!a || !(await bcrypt.compare(String(password), a.password_hash))) { failed(k); return bad(res, 401, '帳號或密碼錯誤'); }
    if (!a.is_active) return bad(res, 403, '此帳號已停用，請聯絡樂活眼鏡營運部');
    const { data: f } = await supabase.from('accounting_firms').select('id, name, is_active').eq('id', a.firm_id).maybeSingle();
    if (!f || !f.is_active) return bad(res, 403, '事務所已停用，請聯絡樂活眼鏡營運部');
    fails.delete(k);
    await supabase.from('accounting_firm_accounts').update({ last_login_at: new Date().toISOString() }).eq('id', a.id);
    await supabase.from('accounting_firm_logs').insert({ firm_id: f.id, account_id: a.id, action: 'login' });
    ok(res, { token: jwt.sign({ type: 'accountant', accountId: a.id, firmId: f.id }, SECRET, { expiresIn: '8h' }), firm: { name: f.name }, username: a.username });
  } catch (e) { bad(res, 500, '登入失敗'); }
});

router.get('/me', auth, (req, res) => ok(res, { username: req.acct.username, firm: { name: req.acct.firm.name, insure_units: req.acct.firm.insure_units || [] } }));

router.get('/locked', auth, async (req, res) => {
  try { ok(res, await PA.locked(req.acct.firm.insure_units, req.query.year)); } catch (e) { bad(res, e.status || 502, e.message); }
});

/** keys＝"單位|YYYY-MM,…"（只會回這家事務所負責、而且已鎖定的） */
router.get('/roster', auth, async (req, res) => {
  try {
    const keys = String(req.query.keys || '').split(',').filter(Boolean).slice(0, 300);
    const d = await PA.roster(req.acct.firm.insure_units, keys);
    await log(req, req.query.purpose === 'print' ? 'print' : 'view', keys.join(','));
    ok(res, d);
  } catch (e) { bad(res, e.status || 502, e.message); }
});

router.get('/files/:id/url', auth, async (req, res) => {
  try {
    const d = await PA.fileUrl(req.acct.firm.insure_units, req.params.id);
    await log(req, 'download_file', `${req.params.id} ${d.file_name || ''}`);
    ok(res, d);
  } catch (e) { bad(res, e.status || 502, e.message); }
});

// 扣繳憑單：會計師上傳（每個投保單位每年一份，重傳＝取代），人資在人資系統工資清冊頁看（2026-12-11 Louis）
router.get('/withholding', auth, async (req, res) => {
  try { ok(res, await PA.whList(req.acct.firm.insure_units, req.query.year)); } catch (e) { bad(res, e.status || 502, e.message); }
});
router.get('/withholding/:id/url', auth, async (req, res) => {
  try { const d = await PA.whUrl(req.acct.firm.insure_units, req.params.id); await log(req, 'download_withholding', `${req.params.id} ${d.file_name || ''}`); ok(res, d); } catch (e) { bad(res, e.status || 502, e.message); }
});
router.post('/withholding', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const d = await PA.whUpload(req.acct.firm.insure_units, { unit: b.unit, year: b.year, file: b.file, firm: req.acct.firm.name, by: req.acct.username });
    await log(req, 'upload_withholding', `${b.unit} ${b.year} ${(b.file && b.file.name) || ''}`);
    ok(res, d);
  } catch (e) { bad(res, e.status || 502, e.message); }
});

module.exports = router;
