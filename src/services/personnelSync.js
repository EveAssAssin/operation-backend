// services/personnelSync.js
// 人員資料同步服務：人資名冊（2026-12-03 起；讀不到退回左手）→ Supabase
//   env PERSONNEL_SOURCE=lefthand 整個切回左手。外部股東只在左手的「股東」部門（人資沒有）→ 那個部門照舊從左手讀，讀不到就不動他們。
// 同時處理：departments 表 + employees 表 + sync_logs 記錄

const supabase = require('../config/supabase');
const LH = require('./leftHandApi');
const { syncAllEmployees } = LH;
const HR = require('./hrRoster');
const { SYNC_TYPE, SYNC_STATUS } = require('../config/constants');

// ─── 特殊部門種子清單 ──────────────────────────────────────────
// 這些部門不會出現在左手 API 的 getstoredatas（因為它們不是「門市」），
// 但我們需要它們存在於 departments 表，讓：
//   1. chi-lens 帳單同步能對應（例：中部加工中心 → store_erpid=00010）
//   2. Step 2b 掃描時能主動 getEmployeesByGroup 撈整組人員
//
// 未來新增特殊單位時，加一行到這裡即可：
//   { store_erpid: '00011', store_name: '南部加工中心' },
// 加完 push 上去，下次同步時就會自動 upsert 到 departments。
const SPECIAL_DEPARTMENTS = [
  { store_erpid: '00010', store_name: '中部加工中心' },
  { store_erpid: '00011', store_name: '南部加工中心' },   // 2026-05 起 chi-finance 開始傳，暫用 00011（未來 ERP 給正確編號再改）
];

/**
 * 執行完整人員同步
 * @param {string} syncType - 'manual' | 'scheduled'
 * @param {string|null} triggeredBy - system_users.id（手動觸發者 UUID）
 * @returns {Promise<{ logId, success, totalCount, successCount, errorCount, errors }>}
 */
/** 人員來源：人資優先；少於 60 人或讀不到退回左手（principle 8：記在 errors，不默默吃掉） */
async function fetchSource(extraGroupErpIds) {
  if (process.env.PERSONNEL_SOURCE === 'lefthand') return { ...(await syncAllEmployees(extraGroupErpIds)), source: 'lefthand', keepDepts: [] };
  let r;
  try {
    const got = await HR.fetchAll();
    r = HR.toSync(got.members);
    r.left = got.left;
    if (r.employees.length < 60) throw new Error(`人資名冊只有 ${r.employees.length} 人，不同步`);
  } catch (e) {
    console.warn('[Sync] 人資名冊讀不到，改讀左手：', e.message);
    const lh = await syncAllEmployees(extraGroupErpIds);
    return { ...lh, errors: [{ error: `人資名冊讀不到，改讀左手：${e.message}` }, ...(lh.errors || [])], source: 'lefthand', keepDepts: [] };
  }
  // 外部股東（人資沒有）：股東部門照舊從左手讀
  const keepDepts = [];
  let group = null;
  try {
    group = await require('./shareholderRoster').groupErpid();
    if (group) {
      const [emps, all] = await Promise.all([LH.getEmployeesByGroup(group), LH.getAllEmployees()]);
      const apps = new Map((all || []).map((x) => [String(x.employeeerpid), x.employeeappnumber ? String(x.employeeappnumber) : null]));
      const have = new Set(r.employees.map((e) => e.erpid));
      const valid = (emps || []).filter(LH.isValidEmployee);
      const name = (valid[0] && valid[0].groupname) || '股東群';
      if (!r.departments.some((d) => d.store_erpid === String(group))) r.departments.push({ store_erpid: String(group), store_name: name });
      for (const e of valid) if (!have.has(String(e.erpid))) r.employees.push({ store_erpid: String(group), store_name: name, erpid: String(e.erpid), app_number: apps.get(String(e.erpid)) || null, name: e.name, jobtitle: e.jobtitle || null, is_active: true });
    }
  } catch (e) {
    if (group) keepDepts.push(String(group));
    r.errors.push({ error: `股東部門（左手）讀不到，這次不動股東：${e.message}` });
  }
  return { ...r, source: 'hr', keepDepts, left: r.left };
}

async function runEmployeeSync(syncType = SYNC_TYPE.MANUAL, triggeredBy = null) {
  // ── 建立同步記錄（狀態：執行中）──────────────────────────
  const { data: logEntry, error: logCreateErr } = await supabase
    .from('sync_logs')
    .insert({
      sync_type:    syncType,
      status:       SYNC_STATUS.IN_PROGRESS,
      triggered_by: triggeredBy,
      started_at:   new Date().toISOString(),
    })
    .select('id')
    .single();

  if (logCreateErr) {
    console.error('[Sync] 建立 sync_log 失敗：', logCreateErr.message);
    throw new Error('無法建立同步記錄');
  }

  const logId = logEntry.id;
  console.log(`[Sync] 開始同步（${syncType}），Log ID：${logId}`);

  try {
    // ── 先 seed 特殊部門（不在左手 API 的 getstoredatas 但業務上需要）──
    if (SPECIAL_DEPARTMENTS.length > 0) {
      const { error: seedErr } = await supabase
        .from('departments')
        .upsert(
          SPECIAL_DEPARTMENTS.map(d => ({ ...d, updated_at: new Date().toISOString() })),
          { onConflict: 'store_erpid', ignoreDuplicates: false }
        );
      if (seedErr) {
        console.error('[Sync] 特殊部門 seed 失敗（不影響主流程）：', seedErr.message);
      } else {
        console.log(`[Sync] 特殊部門 seed 完成：${SPECIAL_DEPARTMENTS.length} 筆`);
      }
    }

    // ── 取得已知部門清單，補入行政部門 erpid ────────────────
    // 這時 SPECIAL_DEPARTMENTS 已經在 departments 表，會被自動納入 extraGroupErpIds，
    // 讓 Step 2b 主動去 getEmployeesByGroup 撈成員（就算目前沒人也不會出錯）
    const { data: knownDepts } = await supabase
      .from('departments')
      .select('store_erpid');

    const extraGroupErpIds = (knownDepts || []).map(d => d.store_erpid).filter(Boolean);
    console.log(`[Sync] 已知部門數：${extraGroupErpIds.length}，將補入 syncAllEmployees`);

    // ── 從左手 API 取得完整資料 ─────────────────────────────
    const { departments, employees, errors: apiErrors, source, keepDepts, left } = await fetchSource(extraGroupErpIds);
    console.log(`[Sync] 人員來源：${source === 'hr' ? '人資' : '左手'}，${employees.length} 人`);

    // ── 補齊所有員工引用的部門（避免 FK 約束失敗）─────────────
    // 從員工資料收集所有 store_erpid，確保 departments 表中都有對應記錄
    const allDeptMap = {};
    departments.forEach(d => { allDeptMap[d.store_erpid] = d; });
    employees.forEach(emp => {
      if (emp.store_erpid && !allDeptMap[emp.store_erpid]) {
        allDeptMap[emp.store_erpid] = {
          store_erpid: emp.store_erpid,
          store_name:  emp.store_name || '特殊部門',
        };
      }
    });

    // ── SPECIAL_DEPARTMENTS 強制勝出（永久修 bug）──────────────
    // 左手 API 對加工中心這類群組回的 groupname 可能是純數字（例：'00010'），
    // 會經由 Step 5a departments[] 或員工反推寫進 allDeptMap，把正確名字
    // 「中部加工中心」覆蓋成「00010」。此處明確用 SPECIAL_DEPARTMENTS 的 name
    // 蓋回去，確保這些單位的 store_name 永遠正確。
    SPECIAL_DEPARTMENTS.forEach(d => {
      allDeptMap[d.store_erpid] = { ...(allDeptMap[d.store_erpid] || {}), ...d };
    });
    // 處理 store_erpid 為空的特殊部門員工：改為 '000000'
    const SPECIAL_DEPT_ERPID = '000000';
    let hasSpecialDept = false;
    employees.forEach(emp => {
      if (!emp.store_erpid) {
        emp.store_erpid = SPECIAL_DEPT_ERPID;
        hasSpecialDept = true;
      }
    });
    if (hasSpecialDept && !allDeptMap[SPECIAL_DEPT_ERPID]) {
      allDeptMap[SPECIAL_DEPT_ERPID] = {
        store_erpid: SPECIAL_DEPT_ERPID,
        store_name:  '特殊部門',
      };
    }

    const allDepts = Object.values(allDeptMap);

    // ── 同步 departments 表（upsert by store_erpid）────────────
    if (allDepts.length > 0) {
      const { error: deptErr } = await supabase
        .from('departments')
        .upsert(
          allDepts.map(d => ({ ...d, updated_at: new Date().toISOString() })),
          { onConflict: 'store_erpid', ignoreDuplicates: source === 'hr' }   // 人資來源只補沒有的部門，不改既有名稱（月報、帳單用的店名不跟著變）
        );
      if (deptErr) throw new Error(`部門更新失敗：${deptErr.message}`);
      console.log(`[Sync] 部門更新完成：${allDepts.length} 筆`);
    }

    // ── 去除重複 app_number（同一 app_number 只保留第一筆，其餘設 null）──
    const seenAppNumbers = new Set();
    employees.forEach(emp => {
      if (!emp.app_number) return;
      if (seenAppNumbers.has(emp.app_number)) {
        console.warn(`[Sync] 重複 app_number ${emp.app_number}，員工 ${emp.erpid}(${emp.name}) 設為 null`);
        emp.app_number = null;
      } else {
        seenAppNumbers.add(emp.app_number);
      }
    });

    // ── 同步 employees 表（upsert by erpid）───────────────────
    let successCount = 0;
    const employeeErrors = [...apiErrors];

    // 批次 upsert（每批 50 筆，減少單批失敗影響範圍）
    const batchSize = 50;
    for (let i = 0; i < employees.length; i += batchSize) {
      const batch = employees.slice(i, i + batchSize).map(emp => ({
        ...emp,
        last_synced_at: new Date().toISOString(),
        updated_at:     new Date().toISOString(),
      }));

      const { error: empErr } = await supabase
        .from('employees')
        .upsert(batch, { onConflict: 'erpid', ignoreDuplicates: false });

      if (empErr) {
        console.error(`[Sync] 批次 ${i}~${i + batchSize} 失敗：`, empErr.message);
        employeeErrors.push({ batch: `${i}~${i + batchSize}`, error: empErr.message });
      } else {
        successCount += batch.length;
      }
    }

    // ── 人資來源：只停用人資標成離職的人；人資沒有的人（測試／系統帳號、外部人員）不動，列在錯誤細節給人看 ──
    const syncedErpIds = employees.map(e => e.erpid);
    if (source === 'hr') {
      const leftSet = new Set(left || []);
      const { data: act } = await supabase.from('employees').select('erpid, store_erpid').eq('is_active', true);
      const syncedSet = new Set(syncedErpIds);
      const keep = new Set(keepDepts || []);
      const gone = (act || []).filter(e => !syncedSet.has(e.erpid) && leftSet.has(e.erpid)).map(e => e.erpid);
      const unknown = (act || []).filter(e => !syncedSet.has(e.erpid) && !leftSet.has(e.erpid) && !keep.has(e.store_erpid)).map(e => e.erpid);
      if (gone.length) {
        const { error: deactErr } = await supabase.from('employees').update({ is_active: false, updated_at: new Date().toISOString() }).in('erpid', gone);
        if (deactErr) employeeErrors.push({ error: `標記離職失敗：${deactErr.message}` });
      }
      if (unknown.length) employeeErrors.push({ error: `人資沒有、維持原狀的人：${unknown.join(',')}` });
      console.log(`[Sync] 人資離職停用 ${gone.length} 人；人資沒有、不動 ${unknown.length} 人`);
    }
    // ── 標記離職人員（左手來源：在資料庫中存在，但此次同步未出現的人員）──
    if (source !== 'hr' && syncedErpIds.length > 0) {
      // Supabase PostgREST in 過濾器不需要引號：(val1,val2,val3)
      const inList = `(${syncedErpIds.join(',')})`;
      let dq = supabase
        .from('employees')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .not('erpid', 'in', inList)
        .eq('is_active', true);
      if (keepDepts && keepDepts.length) dq = dq.not('store_erpid', 'in', `(${keepDepts.join(',')})`);   // 股東部門左手讀不到時不動
      const { error: deactErr } = await dq;

      if (deactErr) {
        console.warn('[Sync] 標記離職人員失敗：', deactErr.message);
      }
    }

    // ── 更新 sync_log（成功）─────────────────────────────────
    const finalStatus = employeeErrors.length === 0 ? SYNC_STATUS.SUCCESS : SYNC_STATUS.SUCCESS;
    // 即使有部分錯誤，只要主流程完成就記為 success，錯誤細節記在 error_details

    await supabase
      .from('sync_logs')
      .update({
        status:        finalStatus,
        total_count:   employees.length,
        success_count: successCount,
        error_count:   employeeErrors.length,
        error_details: employeeErrors.length > 0 ? employeeErrors : null,
        finished_at:  new Date().toISOString(),
      })
      .eq('id', logId);

    console.log(`[Sync] 完成：成功 ${successCount}，錯誤 ${employeeErrors.length}`);

    return {
      logId,
      success:      true,
      totalCount:   employees.length,
      successCount,
      errorCount:   employeeErrors.length,
      errors:       employeeErrors,
    };

  } catch (err) {
    // ── 更新 sync_log（失敗）─────────────────────────────────
    await supabase
      .from('sync_logs')
      .update({
        status:       SYNC_STATUS.FAILED,
        error_details: [{ error: err.message }],
        finished_at:  new Date().toISOString(),
      })
      .eq('id', logId);

    console.error('[Sync] 同步失敗：', err.message);

    return {
      logId,
      success:      false,
      totalCount:   0,
      successCount: 0,
      errorCount:   1,
      errors:       [{ error: err.message }],
    };
  }
}

module.exports = { runEmployeeSync };
