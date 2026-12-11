// routes/recruitmentExternal.js
// 人力招募模組：跨系統公開端點（API Key 驗證，不需 SSO 登入）
// 供市場部後端 / 教育訓練系統直接呼叫

const express  = require('express');
const router   = express.Router();
const supabase = require('../config/supabase');
const { pushToUsers } = require('../services/linePushService');

const MARKET_API_KEY    = process.env.MARKET_RECRUITMENT_API_KEY    || '';
const EDUCATION_API_KEY = process.env.EDUCATION_RECRUITMENT_API_KEY || '';

// ── 推播給營運部 staff（共用工具）─────────────────────────
async function notifyOperationStaff(message) {
  try {
    const { data: staffs, error } = await supabase
      .from('system_users')
      .select('member_id')
      .in('role', ['operation_staff', 'operation_lead'])
      .eq('is_active', true);
    if (error) throw error;
    const appNumbers = (staffs || []).map(s => s.member_id).filter(Boolean);
    if (appNumbers.length === 0) {
      console.log('[Recruitment Notify] 無營運部 staff 可推播');
      return;
    }
    await pushToUsers(appNumbers, message);
    console.log(`[Recruitment Notify] 已推播給 ${appNumbers.length} 人`);
  } catch (err) {
    console.error('[Recruitment Notify] 推播失敗：', err.message);
  }
}

// ── API Key 驗證 middleware（市場部）──────────────────────
function verifyMarketKey(req, res, next) {
  if (!MARKET_API_KEY) {
    return res.status(503).json({ success: false, message: '尚未設定 MARKET_RECRUITMENT_API_KEY' });
  }
  const key = req.headers['x-api-key'];
  if (!key || key !== MARKET_API_KEY) {
    return res.status(401).json({ success: false, message: 'API Key 無效' });
  }
  next();
}

// ── API Key 驗證 middleware（教育訓練系統）──────────────────
function verifyEducationKey(req, res, next) {
  if (!EDUCATION_API_KEY) {
    return res.status(503).json({ success: false, message: '尚未設定 EDUCATION_RECRUITMENT_API_KEY' });
  }
  const key = req.headers['x-api-key'];
  if (!key || key !== EDUCATION_API_KEY) {
    return res.status(401).json({ success: false, message: 'API Key 無效' });
  }
  next();
}

// ════════════════════════════════════════════════════════════
// POST /api/recruitment/external/needs
// 市場部後端呼叫，新增人力需求
//
// Headers:
//   x-api-key: {MARKET_RECRUITMENT_API_KEY}
//
// Body:
//   store_erpid    string  必填  門市代號
//   store_name     string  必填  門市名稱
//   total_needed   number  必填  總缺人數（≥1）
//   urgent_needed  number  選填  急缺人數（預設 0）
//   note           string  選填  備註
//   request_id     string  選填  市場部自訂的唯一請求 ID（防重複）
//
// 回傳：
//   { success: true, data: { id, store_name, total_needed, ... } }
//   重複的 request_id 回傳 { success: true, duplicate: true, data: 既有記錄 }
// ════════════════════════════════════════════════════════════
router.post('/needs', verifyMarketKey, async (req, res) => {
  const { store_erpid, store_name, total_needed, urgent_needed, note, request_id, daily_fee, applied_app, applied_name } = req.body || {};

  if (!store_erpid || !store_name) {
    return res.status(400).json({ success: false, message: 'store_erpid 與 store_name 為必填' });
  }
  if (!total_needed || Number(total_needed) < 1) {
    return res.status(400).json({ success: false, message: 'total_needed 必須 ≥ 1' });
  }

  try {
    // 防重複：request_id 相同時直接回傳既有資料
    if (request_id) {
      const { data: existing } = await supabase
        .from('recruitment_needs')
        .select('*')
        .eq('hub_message_id', `ext-${request_id}`)
        .maybeSingle();

      if (existing) {
        return res.json({ success: true, duplicate: true, data: existing });
      }
    }

    const { data, error } = await supabase
      .from('recruitment_needs')
      .insert({
        store_erpid,
        store_name,
        total_needed:  Number(total_needed),
        urgent_needed: Number(urgent_needed) || 0,
        note:          note || null,
        source:        Number(daily_fee) > 0 ? 'chat' : 'market_api',
        hub_message_id: request_id ? `ext-${request_id}` : null,
        // 2026-12-11：諮詢頻道店長申請（營運部通過）→ 每天計招募費用，直到結案
        daily_fee:     Math.max(0, Math.round(Number(daily_fee) || 0)),
        fee_from:      Number(daily_fee) > 0 ? new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10) : null,
        applied_app:   applied_app || null,
        applied_name:  applied_name || null,
      })
      .select()
      .single();

    if (error) throw error;

    console.log(`[Recruitment] 市場部 API 新增需求：${store_name} 缺 ${total_needed} 人`);

    // 推播給營運部 staff（fire-and-forget，不阻塞回應）
    const urgentText = Number(urgent_needed) > 0 ? `（其中急缺 ${urgent_needed} 人）` : '';
    const noteText   = note ? `\n備註：${note}` : '';
    const message =
      `📣 市場部新人力需求\n` +
      `${'─'.repeat(20)}\n` +
      `門市：${store_name}\n` +
      `需求人數：${total_needed} 人${urgentText}` +
      noteText +
      `\n${'─'.repeat(20)}\n` +
      `請至「人力招募」確認並安排。`;
    notifyOperationStaff(message); // 不 await

    res.json({ success: true, data });

  } catch (e) {
    console.error('[Recruitment External]', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

// ════════════════════════════════════════════════════════════
// POST /api/recruitment/external/needs/cancel
// 市場部後端呼叫：取消人力需求
//
// 規格：營運部對接_人力需求取消API規格.md v1 (2026-06-10)
//
// Headers:
//   x-api-key: {MARKET_RECRUITMENT_API_KEY}
//
// Body:
//   request_id   string         必填  市場端 uuid（建立時送過的）
//   external_id  string | null  選填  營運部回傳的 id（找不到時用 request_id）
//   store_erpid  string         選填  輔助比對
//   cancelled_by string         選填  操作者姓名（用於 note）
//   reason       string         選填  取消原因
//
// 回傳：
//   { success: true, data: { id, status: 'cancelled' } }
//   重複取消（已是 cancelled）也回 success: true（冪等）
//   找不到 → 404 + { success: false, message: '找不到對應的需求' }
// ════════════════════════════════════════════════════════════
router.post('/needs/cancel', verifyMarketKey, async (req, res) => {
  const { request_id, external_id, store_erpid, cancelled_by, reason } = req.body || {};

  if (!request_id) {
    return res.status(400).json({ success: false, message: 'request_id 為必填' });
  }

  try {
    // ── 1. 定位需求：先試 external_id，再 fallback 到 request_id ──
    let need = null;

    if (external_id) {
      const r = await supabase
        .from('recruitment_needs')
        .select('id, store_erpid, store_name, status, total_needed, filled, note')
        .eq('id', external_id)
        .maybeSingle();
      if (r.data) need = r.data;
    }

    if (!need && request_id) {
      const r = await supabase
        .from('recruitment_needs')
        .select('id, store_erpid, store_name, status, total_needed, filled, note')
        .eq('hub_message_id', `ext-${request_id}`)
        .maybeSingle();
      if (r.data) need = r.data;
    }

    if (!need) {
      return res.status(404).json({
        success: false,
        message: '找不到對應的需求',
        searched: { external_id: external_id || null, request_id, store_erpid: store_erpid || null },
      });
    }

    // ── 2. 冪等：已 cancelled 直接回 success ──
    if (need.status === 'cancelled') {
      return res.json({
        success: true,
        data: { id: need.id, status: 'cancelled' },
        already_cancelled: true,
      });
    }

    // ── 3. 標記 cancelled ──
    const cancelNote = [
      need.note || null,
      cancelled_by ? `[取消] ${cancelled_by}` : '[取消]',
      reason ? `原因：${reason}` : null,
      `時間：${new Date().toISOString()}`,
    ].filter(Boolean).join(' / ');

    const { data: updated, error } = await supabase
      .from('recruitment_needs')
      .update({
        status:     'cancelled',
        note:       cancelNote,
        updated_at: new Date().toISOString(),
      })
      .eq('id', need.id)
      .select('id, status, store_erpid, store_name')
      .single();

    if (error) throw error;

    console.log(
      `[Recruitment] 市場部 API 取消需求：${need.store_name} (${need.id})` +
      (cancelled_by ? ` by ${cancelled_by}` : '') +
      (reason ? ` 原因：${reason}` : '')
    );

    // ── 4. 推播給營運部 staff（fire-and-forget）──
    const message =
      `🚫 市場部取消人力需求\n` +
      `${'─'.repeat(20)}\n` +
      `門市：${need.store_name}\n` +
      `原本缺：${need.total_needed} 人\n` +
      (cancelled_by ? `取消者：${cancelled_by}\n` : '') +
      (reason ? `原因：${reason}\n` : '') +
      `${'─'.repeat(20)}\n` +
      `該需求已於系統內關閉。`;
    notifyOperationStaff(message);

    res.json({ success: true, data: { id: updated.id, status: 'cancelled' } });

  } catch (e) {
    console.error('[Recruitment External cancel]', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});


// ════════════════════════════════════════════════════════════
// POST /api/recruitment/external/arrival
// 教育訓練系統呼叫：新人已完成建檔，回傳到職連結
//
// Headers:
//   x-api-key: {EDUCATION_RECRUITMENT_API_KEY}
//
// Body:
//   interview_id   string  必填  面試紀錄 UUID
//   onboarding_url string  必填  新人到職連結
//   request_id     string  選填  防重複唯一 ID
//
// 回傳：
//   { success: true, data: { interview, need } }
//   重複的 request_id 回傳 { success: true, duplicate: true, data: 既有記錄 }
// ════════════════════════════════════════════════════════════
router.post('/arrival', verifyEducationKey, async (req, res) => {
  const { interview_id, onboarding_url, request_id } = req.body || {};

  if (!interview_id) {
    return res.status(400).json({ success: false, message: 'interview_id 為必填' });
  }
  if (!onboarding_url) {
    return res.status(400).json({ success: false, message: 'onboarding_url 為必填' });
  }

  try {
    // 防重複：同一 request_id 若已處理過，直接回傳
    if (request_id) {
      const { data: existing } = await supabase
        .from('recruitment_interviews')
        .select('*')
        .eq('id', interview_id)
        .eq('arrival_request_id', request_id)
        .maybeSingle();

      if (existing) {
        return res.json({ success: true, duplicate: true, data: { interview: existing } });
      }
    }

    // 1. 更新面試紀錄：onboarding_url + education_linked + arrival_request_id
    const { data: interview, error: e1 } = await supabase
      .from('recruitment_interviews')
      .update({
        onboarding_url,
        education_linked:    true,
        arrival_request_id:  request_id || null,
        updated_at:          new Date().toISOString(),
      })
      .eq('id', interview_id)
      .select(`*, recruitment_applicants(id, name, need_id, target_store_erpid, target_store_name)`)
      .single();

    if (e1) throw e1;

    // 2. 若 applicant 有關聯的 need_id → 自動 +1 filled
    const applicant = interview.recruitment_applicants;
    let need = null;

    if (applicant?.need_id) {
      const { data: cur } = await supabase
        .from('recruitment_needs')
        .select('id, total_needed, filled, status')
        .eq('id', applicant.need_id)
        .maybeSingle();

      if (cur && cur.status === 'open') {
        const newFilled = (cur.filled || 0) + 1;
        const newStatus = newFilled >= cur.total_needed ? 'fulfilled' : 'open';

        const { data: updatedNeed } = await supabase
          .from('recruitment_needs')
          .update({ filled: newFilled, status: newStatus, updated_at: new Date().toISOString() })
          .eq('id', cur.id)
          .select()
          .single();

        need = updatedNeed;
      }
    } else if (applicant?.target_store_erpid) {
      // 若沒有明確 need_id，找同門市最新的 open 需求自動 +1
      const { data: cur } = await supabase
        .from('recruitment_needs')
        .select('id, total_needed, filled, status')
        .eq('store_erpid', applicant.target_store_erpid)
        .eq('status', 'open')
        .order('created_at', { ascending: false })
        .maybeSingle();

      if (cur) {
        const newFilled = (cur.filled || 0) + 1;
        const newStatus = newFilled >= cur.total_needed ? 'fulfilled' : 'open';

        const { data: updatedNeed } = await supabase
          .from('recruitment_needs')
          .update({ filled: newFilled, status: newStatus, updated_at: new Date().toISOString() })
          .eq('id', cur.id)
          .select()
          .single();

        need = updatedNeed;
      }
    }

    console.log(`[Recruitment] 教育系統到職回呼：面試 ${interview_id}，${applicant?.name || '?'}，到職連結已儲存`);
    res.json({ success: true, data: { interview, need } });

  } catch (e) {
    console.error('[Recruitment External arrival]', e.message);
    res.status(500).json({ success: false, message: e.message });
  }
});

// ════════════════════════════════════════════════════════════
// 2026-12-11 Louis：門市招募費用／招募廣告（諮詢頻道 → 市場部後端呼叫）
// GET  /needs/open?store_erpid=   這家店「計費中、還沒結案」的人力需求（申請招募廣告前要有）
// POST /ads { need_id, days(1~5), request_id, applied_app, applied_name, approved_by } → 月報「人力廣告費用」（通過那個月，每天 700）
// ════════════════════════════════════════════════════════════
router.get('/needs/open', verifyMarketKey, async (req, res) => {
  try {
    const store = String(req.query.store_erpid || '');
    if (!store) return res.status(400).json({ success: false, message: '缺 store_erpid' });
    const { data, error } = await supabase.from('recruitment_needs').select('id, store_erpid, store_name, total_needed, filled, status, daily_fee, fee_from, created_at')
      .eq('store_erpid', store).neq('status', 'closed').gt('daily_fee', 0).order('created_at', { ascending: false });
    if (error) throw error;
    res.json({ success: true, data: data || [] });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});
router.post('/ads', verifyMarketKey, async (req, res) => {
  try {
    const b = req.body || {};
    const days = Math.round(Number(b.days));
    if (!(days >= 1 && days <= 5)) return res.status(400).json({ success: false, message: '廣告天數 1～5 天' });
    if (b.request_id) {
      const { data: ex } = await supabase.from('recruitment_ads').select('*').eq('request_id', String(b.request_id)).maybeSingle();
      if (ex) return res.json({ success: true, duplicate: true, data: ex });
    }
    const { data: need } = await supabase.from('recruitment_needs').select('id, store_erpid, store_name, status').eq('id', String(b.need_id || '')).maybeSingle();
    if (!need) return res.status(404).json({ success: false, message: '找不到這筆人力需求' });
    if (need.status === 'closed') return res.status(409).json({ success: false, message: '這筆人力需求已結案，不能再申請廣告' });
    const fee = 700;
    const ym = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
    const { data, error } = await supabase.from('recruitment_ads').insert({ need_id: need.id, store_erpid: need.store_erpid, store_name: need.store_name, days, daily_fee: fee, amount: days * fee, report_ym: ym,
      applied_app: b.applied_app || null, applied_name: b.applied_name || null, approved_by: b.approved_by || null, request_id: b.request_id ? String(b.request_id) : null }).select().single();
    if (error) throw error;
    notifyOperationStaff(`📣 招募廣告已通過\n門市：${need.store_name}\n天數：${days} 天（${(days * fee).toLocaleString()} 元，列 ${ym} 月報「人力廣告費用」）`);
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
});

module.exports = router;
