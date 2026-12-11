// routes/vendorPayment.js
// 廠商請款 REST API（系統人員端 + 廠商前台端）
//
// 掛載：
//   /api/vendor-payment        系統人員（需 SSO 登入，會計或以上）
//   /api/vendor-payment/vendor 廠商自助（需廠商 JWT）

const express = require('express');
const router  = express.Router();
const supabase = require('../config/supabase');
const svc      = require('../services/vendorPaymentService');
const { authenticate, authorize } = require('../middleware/auth');

function ok(res, data) { res.json({ success: true, data }); }
function fail(res, e)  {
  console.error('[VendorPayment]', e.message);
  res.status(500).json({ success: false, message: e.message || '伺服器錯誤' });
}

// ════════════════════════════════════════════════════════════
//                  公司付款方資料（admin 才能改）
// ════════════════════════════════════════════════════════════
router.get('/company-profile',
  authenticate,
  async (req, res) => {
    try { ok(res, await svc.getCompanyProfile()); } catch (e) { fail(res, e); }
  });

router.put('/company-profile',
  authenticate, authorize('super_admin', 'dept_head', 'operation_lead'),
  async (req, res) => {
    try { ok(res, await svc.upsertCompanyProfile(req.body || {})); } catch (e) { fail(res, e); }
  });

// ════════════════════════════════════════════════════════════
//                  系統人員端（會計審核）
// ════════════════════════════════════════════════════════════
// 未審核外部請款筆數（給 Layout 紅點 badge 用；免權限但需登入）
router.get('/pending-count', authenticate, async (req, res) => {
  try {
    const supabase = require('../config/supabase');
    const src = String(req.query.source_system || 'all').toLowerCase();
    let q = supabase.from('vendor_payment_requests').select('id', { count: 'exact', head: true }).eq('status', 'submitted');
    if (src === 'market')   q = q.eq('source_system', 'market');
    else if (src === 'chi_lens') q = q.eq('source_system', 'chi_lens');
    else if (src === 'external') q = q.in('source_system', ['market','chi_lens']);
    // 'all' 就不過濾 source_system
    const { count, error } = await q;
    if (error) return res.status(500).json({ success: false, message: error.message });
    return res.json({ success: true, data: { count: count || 0, source_system: src } });
  } catch (e) {
    return res.status(500).json({ success: false, message: e.message });
  }
});

router.use(authenticate);
router.use(authorize('operation_staff','operation_accounting','operation_hr','operation_lead','dept_head','super_admin'));

// helper
function actorSys(req) { return { actorType: 'system', actorId: req.user?.id }; }

// 銀行帳號
router.get   ('/sources/:sourceId/bank-accounts',
  async (req, res) => { try { ok(res, await svc.listBankAccounts(req.params.sourceId)); } catch (e) { fail(res, e); } });
router.post  ('/sources/:sourceId/bank-accounts',
  async (req, res) => { try { ok(res, await svc.createBankAccount(req.params.sourceId, req.body || {})); } catch (e) { fail(res, e); } });
router.patch ('/bank-accounts/:id',
  async (req, res) => { try { ok(res, await svc.updateBankAccount(req.params.id, req.body || {})); } catch (e) { fail(res, e); } });
router.delete('/bank-accounts/:id',
  async (req, res) => { try { ok(res, await svc.deleteBankAccount(req.params.id)); } catch (e) { fail(res, e); } });

// 請款單
router.get('/requests', async (req, res) => {
  try {
    ok(res, await svc.listRequests({
      source_id: req.query.source_id,
      period:    req.query.period,
      status:    req.query.status,
      keyword:   req.query.keyword,
      limit:     req.query.limit,
    }));
  } catch (e) { fail(res, e); }
});
router.get   ('/requests/:id',
  async (req, res) => { try { ok(res, await svc.getRequest(req.params.id)); } catch (e) { fail(res, e); } });
router.post  ('/requests',
  async (req, res) => { try { ok(res, await svc.createRequest(req.body || {}, actorSys(req))); } catch (e) { fail(res, e); } });
router.patch ('/requests/:id',
  async (req, res) => { try { ok(res, await svc.updateRequest(req.params.id, req.body || {}, actorSys(req))); } catch (e) { fail(res, e); } });
router.delete('/requests/:id',
  async (req, res) => { try { ok(res, await svc.deleteRequest(req.params.id, actorSys(req))); } catch (e) { fail(res, e); } });

router.post('/requests/:id/submit',  async (req, res) => { try { ok(res, await svc.submitRequest(req.params.id, actorSys(req))); }                catch (e) { fail(res, e); } });
// 寄銷對帳單拆分（2026-11-24）：重新讀對帳單拆分；店號對門市（存在廠商，下個月自動套用）
router.post('/requests/:id/split', async (req, res) => { try { ok(res, await svc.applySplit(req.params.id, { by: req.user?.name || null })); } catch (e) { fail(res, e); } });
router.put('/requests/:id/split-store', async (req, res) => { try { ok(res, await svc.setSplitStore(req.params.id, (req.body || {}).code, (req.body || {}).store_erpid, req.user?.name || null)); } catch (e) { fail(res, e); } });
router.post('/requests/:id/approve', async (req, res) => { try { ok(res, await svc.approveRequest(req.params.id, req.user?.id, (req.body || {}).accounting, req.user?.name || req.user?.member_id)); }              catch (e) { fail(res, e); } });
router.post('/requests/:id/reject',  async (req, res) => { try { ok(res, await svc.rejectRequest(req.params.id, req.body?.reason, req.user?.id)); } catch (e) { fail(res, e); } });
// 樂活內部備註（2026-12-11 Louis）：任何狀態都能改；廠商看不到（vendor.js INTERNAL_KEYS）
router.patch('/requests/:id/internal-note', async (req, res) => {
  try {
    const note = String((req.body || {}).internal_note || '').trim().slice(0, 2000) || null;
    const { data, error } = await require('../config/supabase').from('vendor_payment_requests')
      .update({ internal_note: note, internal_note_by: req.user?.name || req.user?.member_id || null, internal_note_at: new Date().toISOString() })
      .eq('id', req.params.id).select('id, internal_note, internal_note_by, internal_note_at').single();
    if (error) throw new Error(error.message);
    ok(res, data);
  } catch (e) { fail(res, e); }
});
router.patch('/requests/:id/accounting', async (req, res) => { try { ok(res, await svc.setAccounting(req.params.id, req.body || {}, req.user?.name || req.user?.member_id)); } catch (e) { fail(res, e); } });
router.post('/requests/:id/mark-paid', async (req, res) => { try { ok(res, await svc.markPaid(req.params.id, req.user?.id)); }                  catch (e) { fail(res, e); } });

// 廠商入口 V1（2026-10-20）：分配門市（會計可調整）、附件上傳私有 bucket
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
router.get('/targets', async (req, res) => { try { ok(res, await svc.listTargets()); } catch (e) { fail(res, e); } });
router.put('/requests/:id/allocations', async (req, res) => {
  try { ok(res, await svc.saveAllocations(req.params.id, (req.body || {}).rows, { actorType: 'system', actorId: req.user?.id, actorName: req.user?.name || req.user?.member_id })); }
  catch (e) { res.status(400).json({ success: false, message: e.message }); }
});
router.post('/requests/:id/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: '請附上檔案' });
    ok(res, await svc.uploadRequestFile(req.params.id, { buffer: req.file.buffer, mimeType: req.file.mimetype,
      originalName: Buffer.from(req.file.originalname || '', 'latin1').toString('utf8'), file_type: req.query.file_type }, 'system'));
  } catch (e) { res.status(400).json({ success: false, message: e.message }); }
});

// 排出款（2026-10-20，migration 028）：出款日期＋出款銀行 → 今日出款 → 元大 Excel → 已出款
const payout = require('../services/vendorPayoutService');
const bad = (res, e) => res.status(400).json({ success: false, message: e.message });
const actorOf = (req) => String(req.user?.name || req.user?.member_id || req.user?.id || '');
router.get('/payout-banks', async (req, res) => { try { ok(res, await payout.listBanks({ all: req.query.all === '1' })); } catch (e) { fail(res, e); } });
router.post('/payout-banks', authorize('operation_accounting', 'operation_lead', 'super_admin'), async (req, res) => { try { ok(res, await payout.saveBank(req.body || {})); } catch (e) { bad(res, e); } });
router.patch('/payout-banks/:id', authorize('operation_accounting', 'operation_lead', 'super_admin'), async (req, res) => { try { ok(res, await payout.saveBank(req.body || {}, req.params.id)); } catch (e) { bad(res, e); } });
router.put('/requests/:id/payout', async (req, res) => { try { ok(res, await payout.setPayout(req.params.id, req.body || {}, actorOf(req))); } catch (e) { bad(res, e); } });
router.get('/payouts/day', async (req, res) => { try { ok(res, await payout.day(req.query.date)); } catch (e) { fail(res, e); } });
router.get('/payouts/upcoming', async (req, res) => { try { ok(res, await payout.upcoming(Math.min(60, Number(req.query.days) || 14))); } catch (e) { fail(res, e); } });
router.get('/payouts/unscheduled', async (req, res) => { try { ok(res, await payout.unscheduled()); } catch (e) { fail(res, e); } });
router.get('/payouts/export-log', async (req, res) => { try { ok(res, await payout.exportLog()); } catch (e) { fail(res, e); } });
router.post('/payouts/export', async (req, res) => {
  try {
    const out = await payout.exportYuanta(req.body || {}, actorOf(req));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(out.filename)}`);
    res.setHeader('X-Payout-Count', String(out.count));
    res.setHeader('X-Payout-Total', String(out.total));
    res.setHeader('X-Payout-Skipped', encodeURIComponent(JSON.stringify(out.skipped)));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Payout-Count, X-Payout-Total, X-Payout-Skipped');
    res.send(out.buffer);
  } catch (e) { bad(res, e); }
});
router.post('/payouts/mark-paid', async (req, res) => { try { ok(res, await payout.markPaidMany((req.body || {}).ids, req.user?.id)); } catch (e) { bad(res, e); } });
router.post('/payouts/notify-test', authorize('operation_accounting', 'operation_lead', 'super_admin'), async (req, res) => {
  try { ok(res, await require('../jobs/vendorPayoutNotify').sendVendorPayoutNotification({ force: true })); } catch (e) { fail(res, e); }
});

// 附件
router.post  ('/requests/:id/files',
  async (req, res) => { try { ok(res, await svc.addFile(req.params.id, req.body || {}, 'system')); } catch (e) { fail(res, e); } });
router.delete('/files/:id',
  async (req, res) => { try { await svc.removeStoredFile(req.params.id); ok(res, await svc.deleteFile(req.params.id)); } catch (e) { fail(res, e); } });

// 發票
router.post  ('/requests/:id/invoices',
  async (req, res) => { try { ok(res, await svc.addInvoice(req.params.id, req.body || {})); } catch (e) { fail(res, e); } });
router.patch ('/invoices/:id',
  async (req, res) => { try { ok(res, await svc.updateInvoice(req.params.id, req.body || {})); } catch (e) { fail(res, e); } });
router.delete('/invoices/:id',
  async (req, res) => { try { ok(res, await svc.deleteInvoice(req.params.id)); } catch (e) { fail(res, e); } });

module.exports = router;
