// services/ledgerLineDetail.js —— 月報一筆明細點開看底層（2026-12-23 Louis：「點開要能看到底層的內容，知道發生了什麼」）
// detail({ source, ref_id, store, ym }, { photos }) → { facts: [[欄位, 值]], items: [{ name, note, date, no, qty, amount, link, photos }], warnings: [] }
//   只讀；月報畫面點開那一筆才查。沒有資料表可查的來源（刷卡費率、薪資、倉庫…）回 null，前端就顯示列本身的說明與品項。
//   photos＝看得到憑證的人才給現場照片（同 ledgerVouchers.canSee）
const supabase = require('../config/supabase');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;
const must = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
const day = (t) => (!t ? null : /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : new Date(Date.parse(t) + 8 * 3600e3).toISOString().slice(0, 10));
const money = (n) => Math.round(Number(n) || 0).toLocaleString('zh-TW');
const num = (n) => (n === null || n === undefined || n === '' ? null : Number(n));
const facts = (list) => list.filter(([, v]) => v !== null && v !== undefined && v !== '');
const REQ_STATUS = { pending: '待審核', submitted: '待審核', approved: '已核准、待付款', paid: '已付款', rejected: '已退回' };
const one = async (table, id, cols = '*') => must(await supabase.from(table).select(cols).eq('id', id).maybeSingle());

async function who(id) {
  if (!id || !/^\d+$/.test(String(id))) return id || null;
  const u = must(await supabase.from('system_users').select('name').eq('member_id', String(id)).limit(1));
  return (u[0] && u[0].name) || id;
}
/** 修繕單 id → 外部師傅請款單裡的同一張（有＝同一筆修繕可能開了兩次帳） */
async function ticketsOf(ids) {
  const out = {};
  await Promise.all(ids.map(async (id) => {
    const rs = must(await supabase.from('vendor_payment_requests').select('request_no, title, engineer_name, status, linked_bill_id, ticket_details')
      .contains('ticket_details', JSON.stringify([{ raw: { id } }])).not('linked_bill_id', 'is', null).limit(1));
    if (rs[0]) out[id] = { req: rs[0], raw: (rs[0].ticket_details || []).map((t) => t.raw || {}).find((r) => r.id === id) || {} };
  }));
  return out;
}

const HANDLERS = {
  async bill(id, { store, photos }) {
    const b = await one('bills', id, 'id, bill_no, title, period, total_amount, invoice_no, invoice_date, received_at, submitted_at, created_at, items, source_id');
    if (!b) return null;
    const [src, als, reqs] = await Promise.all([
      b.source_id ? one('billing_sources', b.source_id, 'name') : null,
      supabase.from('bill_allocations').select('store_erpid, allocated_amount, allocation_note').eq('bill_id', id).then(must),
      supabase.from('vendor_payment_requests').select('request_no, engineer_name, status, submitted_at, approved_at, paid_at, ticket_details').eq('linked_bill_id', id).limit(1).then(must),
    ]);
    const r = reqs[0] || null, mine = als.filter((a) => String(a.store_erpid) === store);
    const all = Array.isArray(b.items) ? b.items : [];
    const own = all.filter((i) => String(i.store_erpid || '') === store);
    const list = own.length ? own : all.some((i) => i.store_erpid) ? [] : all;   // 整張都沒寫門市（一店一張）→ 全列
    const tk = {}; for (const t of (r && Array.isArray(r.ticket_details) ? r.ticket_details : [])) if (t.number) tk[t.number] = t.raw || {};
    const ids = list.map((i) => (tk[i.doc_number] || {}).id).filter(Boolean);
    const dup = ids.length ? must(await supabase.from('billing_orders').select('order_id, amount').in('order_id', ids).eq('store_erpid', store)).filter((o) => Number(o.amount)) : [];
    return {
      facts: facts([['廠商', src && src.name], ['工務師', r && r.engineer_name], ['帳單編號', b.bill_no], ['帳單月份', b.period], ['收到日', day(b.received_at || b.submitted_at || b.created_at)],
        ['發票', [b.invoice_no, day(b.invoice_date)].filter(Boolean).join('　')], ['請款單', r && `${r.request_no}（${REQ_STATUS[r.status] || r.status}${r.paid_at ? ` ${day(r.paid_at)}` : ''}）`],
        ['整張帳單', `${money(b.total_amount)}（分給 ${new Set(als.map((a) => a.store_erpid)).size} 個單位，這家 ${money(mine.reduce((s, a) => s + Number(a.allocated_amount || 0), 0))}）`],
        ['分配備註', mine.map((a) => a.allocation_note).filter(Boolean).join('；')]]),
      items: list.map((i) => { const t = tk[i.doc_number] || {}; return { name: i.product_spec || i.name || '', note: [t.description, i.customer_order].filter(Boolean).join('｜'), date: i.item_date || null, no: i.doc_number || null,
        qty: num(i.quantity), amount: num(i.total), link: i.detail_url || t.detail_url || null, photos: photos ? t.photos || [] : [] }; }),
      warnings: [...(dup.length ? [`其中 ${dup.length} 張修繕單（${money(dup.reduce((s, o) => s + Number(o.amount), 0))}）工程部也開過帳，同一筆可能算了兩次。`] : []),
        ...(own.length || list.length || !all.length ? [] : ['帳單品項沒有標到這家店，金額是會計分配的。'])],
    };
  },

  async billing_order(id, { photos }) {
    const o = await one('billing_orders', id);
    if (!o) return null;
    const raw = o.raw_data || {}, items = Array.isArray(o.items) ? o.items : [];
    const t = o.source_type === 'repair' || o.source_type === 'maintenance' ? (await ticketsOf([o.order_id]))[o.order_id] : null;
    return {
      facts: facts([['開帳部門', o.billing_category], ['單號', t ? t.raw.number : UUID.test(o.order_id) ? null : o.order_id], ['說明', o.remark], ['完工', day(raw.completed_at)], ['門市簽收', day(o.signed_at)], ['開帳月份', o.billing_month]]),
      items: items.map((i, n) => ({ name: i.item_name || '', note: [i.description, i.completion_notes && `處理：${i.completion_notes}`,
        Number(i.labor_cost) || Number(i.material_cost) ? `工資 ${money(i.labor_cost)}＋材料 ${money(i.material_cost)}` : ''].filter(Boolean).join('\n'),
      qty: num(i.quantity), amount: num(i.amount), link: n === 0 && t ? t.raw.detail_url || null : null, photos: n === 0 && t && photos ? t.raw.photos || [] : [] })),
      warnings: t && Number(o.amount) ? [`同一張修繕單（${t.raw.number}）也在「${t.req.title}」${t.req.request_no} 裡請款，可能重複開帳。`] : [],
    };
  },

  async opex(id, { store, ym }) {
    const e = await one('operational_expenses', id);
    if (!e) return null;
    const [cat, als, by] = await Promise.all([e.category_id ? one('entity_fact_categories', e.category_id, 'name') : null,
      supabase.from('operational_expense_allocations').select('year_month, amount, notes').eq('operational_expense_id', id).eq('store_erpid', store).order('year_month').then(must), who(e.created_by)]);
    return {
      facts: facts([['項目', cat && cat.name], ['帳單期間', [e.period_from, e.period_to].filter(Boolean).join(' ～ ')], ['帳單總額', money(e.total_amount)], ['登記日', e.entry_date], ['備註', e.notes], ['登記人', by]]),
      items: als.map((a) => ({ name: `${a.year_month} 分攤${a.year_month === ym ? '（這個月）' : ''}`, note: a.notes || '', amount: num(a.amount) })), warnings: [],
    };
  },

  async recurring(id, { ym }) {
    const e = await one('recurring_expenses', id);
    if (!e) return null;
    const ps = must(await supabase.from('recurring_expense_payments').select('due_date, amount, status, paid_at, check_no').eq('expense_id', id).eq('year_month', ym));
    return { facts: facts([['項目', e.name], ['收款人', e.payee_name], ['每期金額', money(e.amount)], ['期間', [e.start_year_month, e.end_year_month || '未設結束'].filter(Boolean).join(' ～ ')], ['說明', e.description], ['備註', e.note]]),
      items: ps.map((p) => ({ name: `本月付款：${p.status === 'paid' ? '已付' : '未付'}`, note: p.check_no ? `支票 ${p.check_no}` : '', date: day(p.paid_at) || p.due_date, amount: num(p.amount) })), warnings: [] };
  },

  async fixed(id) {
    const f = await one('store_fixed_items', id);
    return f && { facts: facts([['每月固定金額', money(f.amount)], ['適用月份', `${f.from_ym} ～ ${f.to_ym || '未設結束'}`], ['備註', f.note], ['設定人', await who(f.created_by)], ['設定日', day(f.created_at)]]), items: [], warnings: [] };
  },

  async contract(id) {
    const c = await one('contracts', id.replace(/^ct-/, ''));
    return c && { facts: facts([['合約', c.name], ['對方', c.party_name], ['期間', `${c.start_date || ''} ～ ${c.end_date || ''}`], ['每月金額', c.monthly_amount == null ? null : money(c.monthly_amount)], ['備註', c.note]]), items: [], warnings: [] };
  },

  async manual(id) {
    const m = await one('ledger_manual_entries', id);
    if (!m) return null;
    const [by, group, petty, vouchers] = await Promise.all([who(m.created_by),
      m.amort_group ? supabase.from('ledger_manual_entries').select('amort_seq, report_ym, amount').eq('amort_group', m.amort_group).eq('store_erpid', m.store_erpid).is('void_at', null).order('amort_seq').then(must) : [],
      m.petty_txn_id ? one('petty_cash_txns', m.petty_txn_id) : null,
      supabase.from('expense_vouchers').select('voucher_no, applicant_name, voucher_date, purpose, items, no_receipt_reason').eq('ledger_entry_id', id).is('void_at', null).limit(1).then(must)]);
    const v = vouchers[0] || null;
    return {
      facts: facts([['對象', m.vendor], ['原因', m.reason], ['列入月份', m.report_ym], ['記帳人', by], ['記帳日', day(m.created_at)],
        ['分攤', m.amort_n ? `總額 ${money(m.amort_total)}，分 ${m.amort_n} 個月，這是第 ${m.amort_seq} 個月` : null],
        ['零用金', petty && [petty.txn_date, petty.category, petty.description, petty.payee, petty.receipt_no && `單據 ${petty.receipt_no}`, petty.handled_by && `經手 ${petty.handled_by}`, `總額 ${money(petty.amount)}`].filter(Boolean).join('｜')],
        ['支出憑證', v && v.voucher_no], ['申請人', v && v.applicant_name], ['支出日', v && v.voucher_date], ['用途', v && v.purpose], ['沒有單據的原因', v && v.no_receipt_reason]]),
      items: v && Array.isArray(v.items) && v.items.length ? v.items.map((i) => ({ name: i.desc || i.name || '', note: i.qty ? `${i.qty}` : '', date: i.date || null, amount: num(i.amount) }))
        : group.map((g) => ({ name: `${g.report_ym}（第 ${g.amort_seq} 個月）`, amount: num(g.amount) })), warnings: [],
    };
  },
};

async function detail({ source, ref_id, store, ym }, opts = {}) {
  const key = String(source || '').startsWith('manual_') ? 'manual' : source;
  const h = Object.prototype.hasOwnProperty.call(HANDLERS, key) ? HANDLERS[key] : null;
  if (!h || !UUID.test(String(ref_id || '').replace(/^ct-/, ''))) return null;
  return h(String(ref_id), { store: String(store || ''), ym: String(ym || ''), photos: !!opts.photos });
}

/** 部門開帳沒有備註時，標題只有一串編號 → 換成品項（原地改 ref_title） */
async function nameOrders(lines) {
  const ls = lines.filter((l) => l.source === 'billing_order' && UUID.test(String(l.ref_title || '').split('｜')[1] || ''));
  if (!ls.length) return;
  const { data, error } = await supabase.from('billing_orders').select('id, items').in('id', ls.map((l) => l.ref_id));
  if (error) { console.warn('[ledgerLineDetail nameOrders]', error.message); return; }
  const by = Object.fromEntries((data || []).map((o) => [o.id, o.items]));
  for (const l of ls) {
    const its = Array.isArray(by[l.ref_id]) ? by[l.ref_id] : [];
    const t = its.map((i) => [i.item_name, String(i.description || '').replace(/\s+/g, ' ').slice(0, 40)].filter(Boolean).join('：')).filter(Boolean).join('、');
    if (t) l.ref_title = `${l.ref_title.split('｜')[0]}｜${t}`;
  }
}

module.exports = { detail, nameOrders };
