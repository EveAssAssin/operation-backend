// routes/expenseExternal.js —— 市場部諮詢頻道「費用申請」→ 營運部（2026-11-15，差旅費）
// 認證：x-api-key ＝ OPERATION_PAYMENT_API_KEY（市場部→營運部同一把，跟工務請款共用）
//   GET  /api/external/expense/meta                → 開帳單位、差旅費科目、投保單位清單
//   GET  /api/external/expense/employee?erpid=&app_number= → 人資系統的投保單位
//   POST /api/external/expense/post                → 審核通過：入月報＋二次薪加項
//   POST /api/external/expense/sms-fee             → 簡訊群發成功則數 × 1.5 入月報（廣告費 › 簡訊發送）
//   POST /api/external/expense/dm-fee              → DM 申請通過，總金額入月報（企劃品 › DM 印製）
//   POST /api/external/expense/unpost              → 撤回
//   POST /api/external/expense/vouchers            → 開報帳憑證（黏存單／支出證明單）
//   GET  /api/external/expense/vouchers/:id        → 看一張（含單據簽名網址，列印用）
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const X = require('../services/expenseService');

router.use((req, res, next) => {
  const want = process.env.OPERATION_PAYMENT_API_KEY || '';
  if (!want) return res.status(500).json({ success: false, message: '伺服器未設定 API 金鑰' });
  const a = Buffer.from(String(req.header('x-api-key') || '')), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ success: false, message: 'invalid api key' });
  next();
});
const w = (fn) => async (req, res) => { try { res.json({ success: true, data: await fn(req) }); } catch (e) { console.warn('[expense ext]', req.path, e.message); res.status(400).json({ success: false, message: e.message }); } };
router.get('/meta', w(() => X.meta()));
router.get('/employee', w((req) => X.employee(req.query || {})));
router.post('/post', w((req) => X.post(req.body || {})));
router.post('/sms-fee', w((req) => X.postSms(req.body || {})));   // 市場部店長簡訊群發 → 月報「廣告費 › 簡訊發送」（2026-12-15）
router.post('/dm-fee', w((req) => X.postDm(req.body || {})));   // 市場部 DM 申請通過 → 月報「企劃品 › DM 印製」（2026-12-26）
router.post('/unpost', w((req) => X.unpost(String((req.body || {}).ref || ''), (req.body || {}).by)));
router.post('/vouchers', w((req) => X.voucher(req.body || {})));
router.get('/vouchers/:id', w((req) => X.getVoucher(req.params.id)));
// 通用薪資加減項（盤點扣薪…）
router.post('/payroll-adjust', w((req) => X.payrollAdjust(req.body || {})));
router.post('/payroll-unadjust', w((req) => X.payrollUnadjust(String((req.body || {}).source || ''))));
// 諮詢頻道送審的出款（2026-12-29；services/flowPayout）
const FP = require('../services/flowPayout');
router.get('/flow/meta', w(() => FP.meta()));
router.post('/flow/payee-check', w((req) => FP.payeeCheck(req.body || {})));
router.post('/flow/post', w((req) => FP.post(req.body || {})));
router.post('/flow/paid', w((req) => FP.paid((req.body || {}).ref)));
router.post('/flow/status', w((req) => FP.status(((req.body || {}).refs || []).map(String))));
module.exports = router;
