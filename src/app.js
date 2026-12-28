// app.js
// 營運部系統 Backend 入口
// force redeploy 2026-07-07 (adbudget v2 sync)

require('dotenv').config();
require('./utils/anthropicSafe'); // 送 Claude 前洗掉孤立代理（2026-11-10）

const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const morgan     = require('morgan');
const rateLimit  = require('express-rate-limit');

const app  = express();
const PORT = process.env.PORT || 3001;

// Render / 反向代理環境：信任第一層 proxy（修正 express-rate-limit X-Forwarded-For 警告）
app.set('trust proxy', 1);

// ── 安全 & 中間件 ─────────────────────────────────────────
// helmet 預設 cross-origin-resource-policy=same-origin 會阻擋跨網域 POST 讀 response body
// （frontend 跟 backend 在不同 onrender.com 子網域 → 算跨網域）
// 改成 cross-origin 才能讓 frontend POST 拿到 body
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));
app.use(cors({
  origin: function (origin, callback) {
    const allowed = (process.env.CORS_ORIGIN || 'http://localhost:5173')
      .split(',').map(s => s.trim());
    // 允許無 origin 的請求（如 Postman、Server-to-Server）
    if (!origin || allowed.includes(origin)) {
      callback(null, true);
    } else {
      callback(null, true); // 開發階段先全開，正式環境可改 false
    }
  },
  credentials: true,
}));
app.use(morgan('dev'));
app.use('/api/accountant/withholding', express.json({ limit: '20mb' }));   // 會計師上傳扣繳憑單（10MB 檔 base64 後約 13.4MB；2026-12-11）
app.use(express.json({
  limit: '5mb',
  // 把原始 body 留一份在 req.rawBody，給 LINE webhook 簽章驗證用
  verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); },
}));

// 速率限制
app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      200,
  message:  { success: false, message: '請求過於頻繁，請稍後再試' },
}));

// ── 健康檢查 ──────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'operation-backend', timestamp: new Date().toISOString() });
});

// ── 路由載入 ──────────────────────────────────────────────
const { authenticate, authorize } = require('./middleware/auth');

// 認證（不需登入）
app.use('/api/auth',       require('./routes/auth'));

// 人員管理（需登入）
app.use('/api/personnel',  authenticate, require('./routes/personnel'));

// 系統用戶管理（需登入）
app.use('/api/system',     authenticate, require('./routes/system'));

// 通用 QR Code 簽收（不需 SSO，由 LINE UID / app_number 驗證）
app.use('/api/sign/universal', require('./routes/sign/universal'));

// 開帳系統（需登入，operation_lead 以上）
app.use('/api/billing', authenticate, require('./routes/billing'));

// AI Hub 跨系統訊息中樞（API Key 驗證，供所有 Cowork AI 使用）
app.use('/api/hub', require('./routes/hub'));
app.use('/api/external/expense', require('./routes/expenseExternal'));   // 市場部諮詢頻道費用申請（x-api-key，2026-11-15）
app.use('/api/expense-vouchers', authenticate, require('./routes/expenseVouchers'));
app.use('/api/live-report', authenticate, require('./routes/liveReport'));   // 即時月報設定（2026-11-17）   // 帳單管理 → 報帳憑證
app.use('/api/external', require('./routes/payrollExternal'));
app.use('/api/report-ai', require('./routes/reportAi'));   // 月報 AI（2026-11-09）   // lohas-payroll 問角色（x-payroll-key，2026-11-03）

// 開帳系統 v2（需登入）
app.use('/api/billing-v2', authenticate, require('./routes/billingV2'));
app.use('/api/chi-vendors', authenticate, require('./routes/chiVendors'));

// 廠商後台入口（獨立 JWT，不共用 SSO）
app.use('/api/vendor', require('./routes/vendor'));
app.use('/api/accountant', require('./routes/accountant'));   // 會計師入口（獨立 JWT；鎖定的工資清冊＋勞保 e化網檔，2026-12-11）

// 支票紀錄系統（需登入）
app.use('/api/checks', require('./routes/checks'));

// 首頁今日重點（代理外部系統 Highlight API，需登入）
app.use('/api/dashboard', require('./routes/dashboard'));

// 人力招募模組（公開跨系統端點先掛，內部端點需登入）
app.use('/api/recruitment/external', require('./routes/recruitmentExternal'));
app.use('/api/recruitment', authenticate, require('./routes/recruitment'));
app.use('/api/hr-tool', authenticate, require('./routes/hrTool'));
app.use('/api/processing', require('./routes/processing'));   // 加工中心開帳（獨立帳密＋營運部帳號，2026-10-20）
app.use('/api/accounting-firms', authenticate, require('./routes/accountingFirms'));   // 廠商管理 → 會計事務所（2026-12-11）
app.use('/api/vendor-manage', authenticate, require('./routes/vendorManage'));   // 營運管理 → 廠商管理（2026-10-20）   // 人事工具：離職後續（2026-10-20）

// 業績系統活動模組（需登入）
app.use('/api/sales-events', authenticate, require('./routes/salesEvents'));

// 推播群組管理（需登入）
app.use('/api/push-groups', authenticate, require('./routes/pushGroups'));

// 常態費用模組（需登入）
app.use('/api/recurring-expenses', authenticate, require('./routes/recurringExpenses'));

// 營運費用模組（電費/水費/電話 ...，需登入）
app.use('/api/operational-expenses', require('./routes/operationalExpenses'));

// 門市月報帳本（科目表／帳本列／每店加總，需 billing 查看）
app.use('/api/ledger', require('./routes/ledger'));
// 結帳資料（門市每月繳交清點；代理市場部 internal API，2026-10-21）
app.use('/api/closing', authenticate, require('./routes/marketClosing'));

// 系統更新模組（從 GitHub 抓 commits 展示開發績效，需登入）
app.use('/api/system-updates', authenticate, require('./routes/systemUpdates'));

// 合約管理模組（房租/廠商/員工，需登入）
app.use('/api/contracts', authenticate, require('./routes/contracts'));

// 通用附件模組（Supabase Storage，需登入）
app.use('/api/files', authenticate, require('./routes/files'));

// 文件庫（廠商/門市/員工 分類 + tag，需登入）
app.use('/api/doc-library', authenticate, require('./routes/documentLibrary'));

// 對外 API — 特約廠商綁定報表（x-api-key 認證，給其他部門/系統用）
app.use('/api/external/appointed-units', require('./routes/appointedUnitsExternal'));

// 對外 API — market 端外部工務師請款事件收件（x-api-key 認證）
app.use('/api/external/repair-payments', require('./routes/externalPayments'));

// 對外 API — 門市月報給店長看（x-report-key，金鑰 sha256 在 report_settings.ext_report_keys；市場部店長評核呼叫）
app.use('/api/external/store-report', require('./routes/storeReportExternal'));

// 對外 API — 路奇天格鏡片請款事件收件（獨立 CHI_LENS_API_KEY）
app.use('/api/external/chi-finance-lens', require('./routes/chiFinanceLensPayments'));

// 任務派發模組（送任務到市場部，需登入）
app.use('/api/quests', authenticate, require('./routes/quests'));

// 特約廠商模組（公開的 LIFF 綁定 + LINE webhook + 後台管理；內部自行處理 auth）
app.use('/api/appointed-units', require('./routes/appointedUnits'));

// 各類流程模組
//   公開端點（QR 掃描後填寫，不需登入，由 line_uid 驗證）
// 舊門市交接公開填寫端點停用（2026-10-20：不用登入就能送出；改用市場部那套，0 筆資料）
app.use('/api/processes/public', (req, res) => res.status(410).json({ success: false, message: '這個交接表已停用，請改用 App「樂活人員 → 營運工具 → 門市交接」' }));
//   管理端（需登入）
app.use('/api/processes', authenticate, require('./routes/processes/admin'));

// 分數加分申請模組
//   公開 + 管理 在同一個 router 內（router.use(authenticate) 切分）
app.use('/api/score-application', require('./routes/scoreApplication'));

// 分數兌換模組（公開的員工自助 /public/* + 後台管理；內部自行處理 auth）
app.use('/api/point-redemption', require('./routes/pointRedemption'));

// 基本資料模組（電費 / 電話 / 房租 / 自訂；含 audit log + LINE 推播）
app.use('/api/basic-data', authenticate, require('./routes/basicData'));

// 排程推播模組（自訂排程 + 變數展開 + 個人/角色群收件人）
app.use('/api/scheduled-notify', authenticate, require('./routes/scheduledNotify'));

// ERP 品項排程（晶碩活動匯入）：營運部入口，轉呼叫企劃部平台後端（2026-11-30）
app.use('/api/erp-item-schedules', authenticate, require('./routes/erpItemSchedules'));

// 分權系統（角色 / 模組 / 權限設定）
app.use('/api/permissions', authenticate, require('./routes/permissions'));

// 廠商請款（系統人員端 / 含 company_profile）
app.use('/api/vendor-payment', require('./routes/vendorPayment'));

// 匯款批次（S2：元大格式匯出 + 進項發票）
app.use('/api/payment-batch', authenticate, require('./routes/paymentBatch'));

// 企劃部平台企劃 AI →「一鍵轉規範草稿」（x-planning-key＝PLANNING_REG_KEY，2026-11-09）
app.use('/api/internal/regulations', require('./routes/regulationsInternal'));
// 人員「查規範」（不需登入，用 APP 編號確認身分）
app.use('/api/regulations-public', require('./routes/regulationsPublic'));
app.use('/api/regulations-review', require('./routes/regulationsReview'));   // 推播連結審核（票券，不需登入）2026-11-09
// 規範系統（主檔、版本、送審審核、引用條文扣分）
app.use('/api/regulations', authenticate, require('./routes/regulations'));
app.use('/api/petty-cash', authenticate, require('./routes/pettyCash'));
app.use('/api/bank-ledger', authenticate, require('./routes/bankLedger'));
app.use('/api/cash-deposit', authenticate, require('./routes/cashDepositReview'));   // 金流 → 銀存審核（2026-11-24）

// ── 內部同步觸發（部署初期用，確認正常後可移除）──────
app.post('/api/internal/sync', async (req, res) => {
  const { runEmployeeSync } = require('./services/personnelSync');
  const { SYNC_TYPE } = require('./config/constants');
  try {
    res.json({ success: true, message: '同步已啟動，背景執行中' });
    const result = await runEmployeeSync(SYNC_TYPE.MANUAL, null);
    console.log('[內部同步] 完成：', JSON.stringify(result));
  } catch (err) {
    console.error('[內部同步] 失敗：', err.message);
  }
});

app.post('/api/internal/sync-line-uid', async (req, res) => {
  const { runLineUidSync } = require('./services/lineUidSync');
  try {
    res.json({ success: true, message: 'LINE UID 同步已啟動，背景執行中' });
    const result = await runLineUidSync(null);
    console.log('[內部LINE UID同步] 完成：', JSON.stringify(result));
  } catch (err) {
    console.error('[內部LINE UID同步] 失敗：', err.message);
  }
});

// ── 排程任務 modules（實際 start 放 bootstrap 內）─────────
const { startScheduledSync }                  = require('./jobs/syncEmployees');
const { startLineUidScheduledSync }           = require('./jobs/syncLineUid');
const { startBillingScheduledSync }           = require('./jobs/syncBilling');
const { startChiLensSyncJob }                 = require('./jobs/syncChiLens');
const { startHubPoller }                      = require('./jobs/hubPoller');
const { startCheckNotifyJob }                 = require('./jobs/checkNotify');
const { startVendorPayoutNotifyJob }          = require('./jobs/vendorPayoutNotify');
const { startRecurringExpenseNotifyJob }      = require('./jobs/notifyRecurringExpenses');
const { start: startOpexAnomalyJob }          = require('./jobs/notifyOpexAnomalies');
const { startDuplicateNeedsNotifyJob }        = require('./jobs/notifyDuplicateNeeds');
const { startFollowUpNotifyJob }              = require('./jobs/notifyRecruitmentFollowUps');
const { startAppointedUnitJobs }              = require('./jobs/syncAppointedUnits');
const { startScheduledNotifyDispatcher }      = require('./jobs/scheduledNotifyDispatcher');
const { startRegulationAuditJob }            = require('./jobs/regulationAudit');
const { startRegulationDraftCareJob }        = require('./jobs/regulationDraftCare');
const { init: initHolidays }                  = require('./services/taiwanHolidayService');
const { runMigrations }                       = require('./lib/migrator');

// ── 錯誤處理 ──────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ success: false, message: '找不到此 API 路徑' });
});

app.use((err, req, res, next) => {
  console.error('[Error]', err);
  res.status(500).json({ success: false, message: '伺服器內部錯誤' });
});

// ── Bootstrap：先 migration → 再啟動 scheduled jobs → 最後 listen ─
(async () => {
  // 1. 先跑 migration。失敗就直接 exit（避免 app 用不對的 schema 跑起來）
  if (String(process.env.RUN_MIGRATIONS_ON_START || 'true').toLowerCase() !== 'false') {
    try {
      await runMigrations({ mode: 'auto' });
    } catch (err) {
      console.error('[Bootstrap] Migration 失敗，停止啟動：', err.message);
      process.exit(1);
    }
  } else {
    console.log('[Bootstrap] RUN_MIGRATIONS_ON_START=false，跳過 migration');
  }

  // 2. 啟動排程任務
  startScheduledSync();
  startRegulationAuditJob();
  startRegulationDraftCareJob();     // 規範草稿提醒（每 15 分／09:30）＋03:00 自動清除
  startLineUidScheduledSync();
  startBillingScheduledSync();
  startChiLensSyncJob();             // 每天 02:30 路奇鏡片帳單（上月＋本月）
  startHubPoller();                  // 每 5 分鐘自動掃 Hub 收件匣
  require('./services/cashDepositReview').startCron();   // 銀存審核：每小時 :40 跟現金專用本子自動對帳
  require('./jobs/liveReportDaily').startLiveReportDaily();   // 即時月報 03:30
  startCheckNotifyJob();             // 每天 10:00 支票到期通知
  require('./services/resignClient').startBlockedSync();   // 離職停權名單（每 5 分鐘）
  startVendorPayoutNotifyJob();      // 每天 10:00 廠商出款提醒
  startRecurringExpenseNotifyJob();  // 每天 09:00 常態費用到期通知
  startOpexAnomalyJob();             // 每天 09:00 營運費用異常掃描 + LINE 推播
  startDuplicateNeedsNotifyJob();    // 每天 11:00 重複人力需求提醒
  startFollowUpNotifyJob();          // 每天 09:00 履歷追蹤提醒（只推一次）
  startAppointedUnitJobs();          // 特約單位 / 廠商員工 同步
  startScheduledNotifyDispatcher();  // 每分鐘掃自訂排程推播
  initHolidays();                    // 預載台灣假日快取（本年 + 明年）
  require('./services/shareholderRoster').startInvestSync();  // 左手股東部門 → portal「投資管理」角色（每 6 小時）
  // 規範解析規則有更新 → 開機 1 分鐘後把沒在本系統改過的規範重新解析一次（只跑一次，記在 report_settings）
  setTimeout(() => { const reg = require('./services/regulationService'); reg.reparseIfNeeded().then(() => reg.syncMapImages()).catch(e => console.error('[Regulation] reparse／照片', e.message)); }, 60000);

  // 3. 開始接請求
  app.listen(PORT, () => {
    console.log(`🚀 營運部系統 Backend 啟動 → port ${PORT}`);
  });
})();
