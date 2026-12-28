-- 諮詢頻道送審的出款：會計通過才建請款單＋帳單；ext_ref＝flow:<送審編號>，同一筆重按不會重複（2026-12-29 Louis）
alter table vendor_payment_requests add column if not exists ext_ref text;
create unique index if not exists vendor_payment_requests_ext_ref_uq on vendor_payment_requests(ext_ref) where ext_ref is not null;
