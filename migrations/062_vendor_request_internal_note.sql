-- 062：廠商請款「樂活內部備註」（2026-12-11 Louis：會計／營運部審核時自己加的備註，廠商看不到）
alter table vendor_payment_requests add column if not exists internal_note text;
alter table vendor_payment_requests add column if not exists internal_note_by text;
alter table vendor_payment_requests add column if not exists internal_note_at timestamptz;
