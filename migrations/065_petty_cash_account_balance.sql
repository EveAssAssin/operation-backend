-- 065：零用金「帳戶餘額」改成單純記錄（2026-12-11 Louis／營運部）
--   營運部會一直補零用金，「更新帳戶餘額」只是記下零用金本子目前有多少錢，不是一筆收支。
--   金庫卡片的金額＝收入－支出（現場零用金），不受帳戶餘額影響。
alter table petty_cash_funds add column if not exists account_balance numeric(12,2);
alter table petty_cash_funds add column if not exists account_balance_date date;
alter table petty_cash_funds add column if not exists account_balance_note text;
alter table petty_cash_funds add column if not exists account_balance_by text;
alter table petty_cash_funds add column if not exists account_balance_at timestamptz;
create table if not exists petty_cash_account_balances (
  id bigserial primary key,
  fund_id uuid not null references petty_cash_funds(id) on delete cascade,
  balance numeric(12,2) not null,
  balance_date date not null,
  note text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists petty_cash_account_balances_fund on petty_cash_account_balances (fund_id, created_at desc);
alter table petty_cash_account_balances enable row level security;
