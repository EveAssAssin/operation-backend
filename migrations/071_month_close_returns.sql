-- 071：總經理退回月報時勾選異常項目＋備註，營運部逐項確認後才能重送（2026-12-30 Louis；services/monthClose.js）
--   returns＝[{ at, by, note, items:[{ code, name, amount, note, done, reply, done_by, done_at }], resent_at, resent_by }]，最後一筆沒有 resent_at＝退回處理中
alter table store_month_reports add column if not exists returns jsonb;
