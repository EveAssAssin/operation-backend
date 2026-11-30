// routes/erpItemSchedules.js — ERP 品項排程（晶碩活動匯入）：營運部入口（2026-11-30 Louis：這個功能是營運部在用，畫面搬到營運部系統）
// ============================================================
// 排程本體（每小時檢查、開始日到 ERP 新增品項、結束隔天停用、寫活動月曆、推門市群組、AI 讀晶碩活動表）
// 在企劃部平台後端（sales-analysis-backend /erp-item-schedules），只有一份；這裡只是把營運部登入者的操作轉過去。
// 權限：營運部所有人（operation_staff 以上；authorize 會自動含會計、人資子角色）。
// env：OPS_EIS_KEY（≥32 字，跟 sales-analysis-backend 同名同值）、SALES_ANALYSIS_API_URL（預設正式站）。
// ============================================================
const express = require('express');
const multer = require('multer');
const router = express.Router();
const { authorize } = require('../middleware/auth');

router.use(authorize('operation_staff', 'operation_lead', 'dept_head', 'super_admin'));

const BASE = () => String(process.env.SALES_ANALYSIS_API_URL || 'https://sales-analysis-backend-vc4f.onrender.com').replace(/\/+$/, '');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

/** 轉呼叫用的 header：金鑰＋登入者（客編|姓名）。金鑰沒設回 null。 */
function headersFor(user, env = process.env) {
  const key = String(env.OPS_EIS_KEY || '');
  if (key.length < 32) return null;
  return { 'x-ops-key': key, 'x-ops-actor': `${String((user && user.member_id) || '')}|${encodeURIComponent(String((user && user.name) || ''))}` };
}
/** 對方回的錯誤訊息（Nest：{ statusCode, message }，message 可能是陣列） */
function errText(body, status) {
  const m = body && body.message;
  if (Array.isArray(m)) return m.join('、');
  if (m) return String(m);
  return `企劃部平台回應 ${status}`;
}

async function forward(req, res, method, path, { json, form, timeoutMs = 60000 } = {}) {
  const h = headersFor(req.user);
  if (!h) return res.status(500).json({ success: false, message: 'ERP 品項排程還沒設定連線金鑰（OPS_EIS_KEY），請聯絡系統管理員' });
  try {
    const init = { method, headers: { ...h }, signal: AbortSignal.timeout(timeoutMs) };
    if (json !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
    if (form) init.body = form;
    const r = await fetch(`${BASE()}/erp-item-schedules${path}`, init);
    let body = null; try { body = await r.json(); } catch (e) { /* 不是 JSON */ }
    if (!r.ok) return res.status(r.status >= 500 ? 502 : r.status).json({ success: false, message: errText(body, r.status) });
    res.json({ success: true, data: body });
  } catch (e) {
    console.error('[ErpItemSchedules]', method, path, e.message);
    res.status(502).json({ success: false, message: /timeout|aborted/i.test(e.message) ? '企劃部平台回應太久，請稍後再試（如果剛剛是存檔，請先重新整理確認有沒有存進去）' : `連不到企劃部平台：${e.message}` });
  }
}
const idOf = (req, res) => { const id = parseInt(req.params.id, 10); if (!(id > 0)) { res.status(400).json({ success: false, message: '編號不對' }); return null; } return id; };

router.get('/', (req, res) => forward(req, res, 'GET', ''));
router.post('/', (req, res) => forward(req, res, 'POST', '', { json: req.body || {}, timeoutMs: 120000 }));
router.put('/:id', (req, res) => { const id = idOf(req, res); if (id) forward(req, res, 'PUT', `/${id}`, { json: req.body || {} }); });
router.post('/:id/cancel', (req, res) => { const id = idOf(req, res); if (id) forward(req, res, 'POST', `/${id}/cancel`, { json: {}, timeoutMs: 120000 }); });
router.post('/:id/retry', (req, res) => { const id = idOf(req, res); if (id) forward(req, res, 'POST', `/${id}/retry`, { json: {}, timeoutMs: 120000 }); });
// 上傳晶碩活動表給 AI 讀（1～2 分鐘）
router.post('/import-pegavision', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: '請選擇晶碩活動表（.xlsx）' });
  const form = new FormData();
  form.append('file', new Blob([req.file.buffer], { type: req.file.mimetype || 'application/octet-stream' }), req.file.originalname || 'pegavision.xlsx');
  forward(req, res, 'POST', '/import-pegavision', { form, timeoutMs: 240000 });
});

module.exports = router;
module.exports._test = { headersFor, errText };
