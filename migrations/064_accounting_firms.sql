-- 064：會計事務所＋會計師入口（2026-12-11 Louis）
--   廠商管理多一個「新增會計事務所」：基本資料＋負責的投保單位＋登入帳號密碼
--   會計師從獨立入口 /accountant/login 登入，只看得到負責的投保單位、而且營運部主管已確認鎖定的工資清冊，以及人資上傳的所有 e化網檔
--   清冊與檔案都在人資系統（/api/op-feed/acct/*，x-payroll-key）；這裡只管事務所、帳號、下載紀錄
create table if not exists accounting_firms (
  id bigserial primary key,
  name text not null unique,
  tax_id text, contact_name text, contact_phone text, contact_email text, notes text,
  insure_units text[] not null default '{}',
  is_active boolean not null default true,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists accounting_firm_accounts (
  id bigserial primary key,
  firm_id bigint not null references accounting_firms(id) on delete cascade,
  username text not null unique,
  password_hash text not null,
  is_active boolean not null default true,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists accounting_firm_logs (
  id bigserial primary key,
  firm_id bigint, account_id bigint,
  action text not null,          -- login／view／print／download_file
  target text,
  at timestamptz not null default now()
);
create index if not exists accounting_firm_logs_firm on accounting_firm_logs (firm_id, at desc);

alter table accounting_firms enable row level security;
alter table accounting_firm_accounts enable row level security;
alter table accounting_firm_logs enable row level security;
