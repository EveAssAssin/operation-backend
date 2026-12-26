-- 068：會計科目「DM 印製」（企劃品底下；2026-12-26 Louis）
--   市場部諮詢頻道「DM 申請」通過時填總金額 → /api/external/expense/dm-fee → ledger_manual_entries（expense_ref 'market-dm:<id>'）
insert into ledger_subjects (ledger_code, name, is_default, is_active, sort_order, note, created_by)
select 'planning_goods', 'DM 印製', false, true, 120, '市場部 DM 申請通過自動入帳', 'migration 068'
where not exists (select 1 from ledger_subjects where ledger_code = 'planning_goods' and name = 'DM 印製');
