-- 072：關帳審核改成每家先確認、全部門市都確認才一次關整個月（2026-12-30 Louis：門市之間的帳會連動，先關的那家就改不到了）
--   approved_at＝總經理按過「確認 OK」（還沒凍結）；approved_seen＝{ rows: { 項目代碼: [名稱, 金額] } }，關帳前比對，變了就要重新確認
alter table store_month_reports
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by text,
  add column if not exists approved_seen jsonb;
