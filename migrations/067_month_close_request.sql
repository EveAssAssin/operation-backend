-- 067：月報關帳審核（2026-12-23 Louis）：營運副理按「月報確認完成」→ 發送關帳審核到諮詢頻道 → 總經理看過按關帳（services/monthClose.js）
--   close_request_ref＝諮詢頻道審核卡編號（一次送多家＝同一張卡）；退回／重開會清空
alter table store_month_reports
  add column if not exists close_request_ref text,
  add column if not exists close_request_at timestamptz,
  add column if not exists close_request_by text,
  add column if not exists close_request_app text;
