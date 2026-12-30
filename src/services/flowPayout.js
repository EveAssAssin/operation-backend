// services/flowPayout.js —— 諮詢頻道「出款送審」會計通過 → 請款單＋門市月報帳單＋排出款日（2026-12-29 Louis）
// 送審人 → 部門主管 → Louis 都在市場部諮詢頻道審（market-backend routes/chatFlow.js）；這裡只在「會計通過」時被呼叫。
// 會計通過就入帳（進門市月報），不等付款；付款照原本「今日出款」匯網銀檔、按已出款。
// 分段都可以重跑：同一個 ref（ext_ref）只會有一張請款單、一張帳單；中途失敗再按一次會接著做。
const supabase = require('../config/supabase');
const vp = require('./vendorPaymentService');
const payout = require('./vendorPayoutService');
const LS = require('./ledgerSubjects');
const LP = require('./ledgerPost');
const { insertRequest } = require('./requestNo');
const BA = require('./bankAccounts');

const clip = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
const tail = (s) => digits(s).slice(-4);

/** 純函式：檢查入帳內容，不對就丟錯（市場部送來的金額、分攤這裡再驗一次） */
function check(b) {
  if (!/^flow:\d+$/.test(String(b.ref || ''))) throw new Error('ref 不對');
  const total = Number(b.amount);
  if (!Number.isInteger(total) || total <= 0) throw new Error('金額要是大於 0 的整數');
  if (!LP.YM.test(String(b.report_ym || ''))) throw new Error('請選列帳月份');
  if (!b.subject_id) throw new Error('請選會計科目');
  const rows = Array.isArray(b.alloc) ? b.alloc : [];
  if (!rows.length) throw new Error('請選開帳給哪些門市');
  if (rows.some((r) => !r.store_erpid || !Number.isInteger(Number(r.amount)) || Number(r.amount) <= 0)) throw new Error('每一家的金額都要是大於 0 的整數');
  if (new Set(rows.map((r) => String(r.store_erpid))).size !== rows.length) throw new Error('同一家門市只能一列');
  const sum = rows.reduce((s, r) => s + Number(r.amount), 0);
  if (sum !== total) throw new Error(`分攤合計 ${sum} 跟核准金額 ${total} 不一樣`);
  if (!b.payout_date) throw new Error('請選出款日');
  if (b.fx && (!/^[A-Z]{3}$/.test(String(b.fx.cur)) || Math.round(Number(b.fx.amount) * Number(b.fx.rate)) !== total)) throw new Error('外幣金額、匯率跟台幣對不起來');
  return { ref: String(b.ref), total, rows: rows.map((r) => ({ store_erpid: String(r.store_erpid), amount: Number(r.amount) })) };
}
/** 純函式：新收款人的帳戶資料 */
function checkPayee(p) {
  const out = { name: clip(p && p.name, 60), bank_code: digits(p && p.bank_code), branch_code: digits(p && p.branch_code) || null, account_no: digits(p && p.account_no), account_name: clip(p && p.account_name, 60) };
  if (!out.name || !out.account_name) throw new Error('請填收款人名稱和戶名');
  if (!/^\d{3}$/.test(out.bank_code)) throw new Error('銀行代碼要 3 碼數字');
  if (out.branch_code && !/^\d{4}$/.test(out.branch_code)) throw new Error('分行代碼要 4 碼數字');
  if (out.account_no.length < 8 || out.account_no.length > 16) throw new Error('帳號要 8～16 碼數字');
  return out;
}

/** 不能從這裡出款的原因；有對帳單拆分或回饋％的廠商金額會被系統重算，只能走廠商請款 */
const blockedOf = (s) => (s.is_active === false ? '已停用，請會計重新啟用' : (Array.isArray(s.split_rules) && s.split_rules.length) || Number(s.rebate_pct) ? '要走廠商請款' : null);
/** 新收款人先查一次：同帳號 → existing（直接用那一筆）；同名不同帳號 → same_name（提醒） */
async function payeeCheck(p) {
  const n = checkPayee(p); const s = await BA.findSame(n);
  if (s) { const why = blockedOf(s); if (why) throw new Error(`這個帳號是「${s.name}」，${why}`); return { existing: { bank_id: s.id, source_id: s.source_id, name: s.name, tail: tail(s.account_no) }, same_name: [] }; }
  const { data, error } = await supabase.from('billing_sources').select('id').eq('source_type', 'vendor').eq('name', n.name).limit(20); if (error) throw new Error(error.message);
  if (!data || !data.length) return { existing: null, same_name: [] };
  const { data: acc, error: e2 } = await supabase.from('vendor_bank_accounts').select('account_no').in('source_id', data.map((x) => x.id)); if (e2) throw new Error(e2.message);
  return { existing: null, same_name: (acc || []).map((a) => tail(a.account_no)) };
}

async function meta() {
  const [subs, targets, banks, { data: src, error: e1 }, { data: acc, error: e2 }, { data: reqs }] = await Promise.all([
    LS.all(), vp.listTargets(), payout.listBanks(),
    supabase.from('billing_sources').select('id, name, short_name, is_active, split_rules, rebate_pct').eq('is_active', true).eq('source_type', 'vendor').limit(1000),
    supabase.from('vendor_bank_accounts').select('id, source_id, bank_code, account_no, account_name, is_default').order('is_default', { ascending: false }).limit(1000),
    supabase.from('vendor_payment_requests').select('bank_account_id, total_amount, paid_at, approved_at').in('status', ['approved', 'paid']).order('approved_at', { ascending: false }).limit(500),
  ]);
  if (e1 || e2) throw new Error((e1 || e2).message);
  const { data: accts } = await supabase.from('ledger_accounts').select('code').eq('kind', 'expense');
  const exp = new Set((accts || []).map((a) => a.code));
  // 一個帳號一列（同一家可能有兩個帳號）；不能從這裡出款的也列出來並寫原因，免得找不到又去新增
  const srcOf = new Map((src || []).map((s) => [s.id, s]));
  const payees = (acc || []).map((a) => {
    const s = srcOf.get(a.source_id); if (!s) return null;
    const last = (reqs || []).find((r) => r.bank_account_id === a.id);
    return { bank_id: a.id, source_id: s.id, name: s.name, short_name: s.short_name, account_name: a.account_name, bank_code: a.bank_code, tail: tail(a.account_no), blocked: blockedOf(s), last: last ? { date: String(last.paid_at || last.approved_at || '').slice(0, 10), amount: Number(last.total_amount) } : null };
  }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  return { subjects: subs.filter((s) => s.is_active && exp.has(s.ledger_code)).map((s) => ({ id: s.id, name: s.name, ledger_code: s.ledger_code, ledger_name: s.ledger_name, is_default: !!s.is_default })),
    targets, banks: banks.map((b) => ({ id: b.id, label: b.label, is_default: !!b.is_default })), payees };
}

/** 收款人 → { source_id, bank_account_id }；同帳號已經有就用原本那家，不重建 */
async function payeeOf(p) {
  const usable = async (a) => {
    const { data: s, error } = await supabase.from('billing_sources').select('name, is_active, split_rules, rebate_pct').eq('id', a.source_id).maybeSingle(); if (error || !s) throw new Error(error ? error.message : '找不到收款人');
    const why = blockedOf(s); if (why) throw new Error(`「${s.name}」${why}`); return { source_id: a.source_id, bank_account_id: a.id };
  };
  if (p && p.bank_id) {
    const { data: a, error } = await supabase.from('vendor_bank_accounts').select('id, source_id').eq('id', p.bank_id).maybeSingle(); if (error) throw new Error(error.message);
    if (!a) throw new Error('這個收款帳號已經被刪掉，請退回重選'); return usable(a);
  }
  const n = checkPayee(p);
  const old = await BA.findSame(n); if (old) return usable(old);
  // 同名、還沒有帳號的廠商：帳號補在那一家，不另外建一家
  const { data: same, error: e0 } = await supabase.from('billing_sources').select('id').eq('source_type', 'vendor').eq('is_active', true).eq('name', n.name).limit(20); if (e0) throw new Error(e0.message);
  for (const x of same || []) {
    const { data: has, error: e } = await supabase.from('vendor_bank_accounts').select('id').eq('source_id', x.id).limit(1); if (e) throw new Error(e.message);
    if (has && has.length) continue;
    const { data: a, error: e3 } = await supabase.from('vendor_bank_accounts').insert({ source_id: x.id, bank_code: n.bank_code, branch_code: n.branch_code, account_no: n.account_no, account_name: n.account_name, is_default: true }).select('id, source_id').single();
    if (e3) throw new Error(`新增收款帳號失敗：${e3.message}`); return usable(a);
  }
  const { data: s, error: e1 } = await supabase.from('billing_sources').insert({ source_type: 'vendor', name: n.name, short_name: n.name.slice(0, 20), notes: '諮詢頻道送審新增的收款人' }).select('id').single();
  if (e1) throw new Error(`新增收款人失敗：${e1.message}`);
  const { data: a, error: e2 } = await supabase.from('vendor_bank_accounts').insert({ source_id: s.id, bank_code: n.bank_code, branch_code: n.branch_code, account_no: n.account_no, account_name: n.account_name, is_default: true }).select('id').single();
  if (e2) { await supabase.from('billing_sources').delete().eq('id', s.id); throw new Error(`新增收款帳號失敗：${e2.message}`); }
  return { source_id: s.id, bank_account_id: a.id };
}
/** 外幣收款人：只認名稱，帳號記在請款單快照（格式不是台灣的，不建進廠商帳號） */
async function foreignPayee(p) {
  const n = { name: clip(p && p.name, 60), bank_name: clip(p && p.bank_name, 100), account_no: clip(p && p.account_no, 50), account_name: clip(p && p.account_name, 100) };
  if (Object.values(n).some((v) => !v)) throw new Error('外幣收款人的名稱、銀行、帳號、戶名都要填');
  const snap = { bank_name: n.bank_name, account_number: n.account_no, account_holder_name: n.account_name };
  const { data: same, error } = await supabase.from('billing_sources').select('id, name, is_active, split_rules, rebate_pct').eq('source_type', 'vendor').eq('is_active', true).eq('name', n.name).limit(1); if (error) throw new Error(error.message);
  if (same && same[0]) { const why = blockedOf(same[0]); if (why) throw new Error(`「${n.name}」${why}`); return { source_id: same[0].id, bank_account_id: null, bank_snapshot: snap }; }
  const { data: s, error: e1 } = await supabase.from('billing_sources').insert({ source_type: 'vendor', name: n.name, short_name: n.name.slice(0, 20), notes: '諮詢頻道送審新增的外幣收款人' }).select('id').single();
  if (e1) throw new Error(`新增收款人失敗：${e1.message}`); return { source_id: s.id, bank_account_id: null, bank_snapshot: snap };
}
const load = async (ref) => { const { data, error } = await supabase.from('vendor_payment_requests').select('*').eq('ext_ref', ref).maybeSingle(); if (error) throw new Error(error.message); return data; };

async function post(b) {
  const { ref, total, rows } = check(b);
  const by = clip(b.by, 60) || '會計';
  const subject = await LS.mustGet(b.subject_id);
  if (String(b.payout_date) < payout.twToday()) throw new Error('出款日不能早於今天');
  const bank = b.fx ? null : (await payout.listBanks()).find((x) => x.id === b.payout_bank_id); if (!b.fx && !bank) throw new Error('請選從哪個帳戶付');
  let row = await load(ref);
  if (!row) {
    const targets = new Set((await vp.listTargets()).map((t) => String(t.store_erpid)));
    if (rows.some((r) => !targets.has(r.store_erpid))) throw new Error('有門市不在開帳清單內');
    const pay = b.fx ? await foreignPayee(b.payee) : await payeeOf(b.payee);
    const { data: src } = await supabase.from('billing_sources').select('name, short_name').eq('id', pay.source_id).maybeSingle();
    const { data, error } = await insertRequest({ ...pay, ...(b.fx ? { fx: { cur: b.fx.cur, amount: Number(b.fx.amount), rate: Number(b.fx.rate) } } : {}), internal_note: `送審：${clip(b.submitter, 40)}${b.submitter_dept ? `（${clip(b.submitter_dept, 20)}）` : ''}｜審核：${clip(b.approvals, 300) || '沒有紀錄'}`, internal_note_by: '諮詢頻道送審', internal_note_at: new Date().toISOString(), ext_ref: ref, period: b.report_ym, title: clip(b.title, 100) || '送審出款', description: `諮詢頻道送審 #${ref.slice(5)}｜送審人 ${clip(b.submitter, 40)}\n${clip(b.description, 500)}`,
      total_amount: total, remit_memo: `${b.report_ym.slice(5)}-${clip((src && (src.short_name || src.name)) || '', 20)}`, status: 'submitted', submitted_at: new Date().toISOString(), created_by_type: 'system' });
    if (error) { row = await load(ref); if (!row) throw new Error(error.message); } else {
      row = data;
      for (const f of (Array.isArray(b.files) ? b.files : []).slice(0, 6)) {   // 單據抄一份給會計留底；抄不到不擋入帳
        try {
          const u = new URL(f.url); if (u.protocol !== 'https:' || !/\.supabase\.co$/.test(u.hostname)) continue;
          const r = await fetch(u, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
          await vp.uploadRequestFile(row.id, { buffer: Buffer.from(await r.arrayBuffer()), mimeType: r.headers.get('content-type') || '', originalName: clip(f.name, 100) || '單據.jpg', file_type: 'invoice' }, 'system');
        } catch (e) { console.warn('[flowPayout] 單據', row.request_no, e.message); }
      }
    }
  }
  if (row.status === 'paid') throw new Error('這筆已經付款');
  if (row.status === 'submitted') {
    await vp.saveAllocations(row.id, rows.map((r) => ({ ...r, item_name: clip(b.title, 100) || '送審出款', subject_id: subject.id })), { actorType: 'system', actorName: by });
    row = await vp.approveRequest(row.id, null, { report_ym: b.report_ym, subject_id: subject.id }, by);
  }
  const posting = await vp.postNow(row.id);   // 會計通過＝入帳（不等付款）
  if (!b.fx) await payout.setPayout(row.id, { payout_date: b.payout_date, payout_bank_id: bank.id }, by);
  const done = await load(ref);
  const { data: bill } = await supabase.from('bills').select('bill_no').eq('id', done.linked_bill_id).maybeSingle();
  return { request_id: done.id, request_no: done.request_no, bill_no: bill && bill.bill_no, report_ym: b.report_ym, notes: (posting && posting.shifted) || [], payout_date: b.payout_date };
}
/** 付款了沒（市場部每小時問，回報給送審人） */
async function status(refs) {
  const { data, error } = await supabase.from('vendor_payment_requests').select('ext_ref, status, paid_at').in('ext_ref', refs.slice(0, 200));
  if (error) throw new Error(error.message);
  return (data || []).map((r) => ({ ref: r.ext_ref, paid: r.status === 'paid', paid_at: r.paid_at }));
}
/** 外幣：Louis 自己匯完按「已匯款」（不經過會計的今日出款） */
async function paid(ref) {
  const row = await load(String(ref)); if (!row || !row.fx) throw new Error('找不到這筆外幣出款');
  if (row.status !== 'paid') await vp.markPaid(row.id, null); return true;
}
module.exports = { meta, post, status, paid, checkPayee, payeeCheck, _test: { check } };
