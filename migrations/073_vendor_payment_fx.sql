-- 073：外幣出款（2026-12-30 Louis）：{cur, amount, rate}；total_amount 是預估台幣。有值＝不進元大檔，會計另外匯
alter table vendor_payment_requests add column if not exists fx jsonb;
