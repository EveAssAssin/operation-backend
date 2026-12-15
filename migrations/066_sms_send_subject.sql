-- 066：會計科目「簡訊發送」（廣告費底下；2026-12-15 Louis）
--   市場部諮詢頻道「簡訊群發」（只有店長能發，一次最多 500 則）成功後，市場部呼叫 /api/external/expense/sms-fee
--   → ledger_manual_entries（entry_type 'expense'、expense_ref 'market-sms:<id>'）列入該店當月月報：成功則數 × 1.5 元
insert into ledger_subjects (ledger_code, name, is_default, is_active, sort_order, note, created_by)
select 'ad_budget', '簡訊發送', false, true, 120, '市場部簡訊群發自動入帳（每則 1.5 元）', 'migration 066'
where not exists (select 1 from ledger_subjects where ledger_code = 'ad_budget' and name = '簡訊發送');
