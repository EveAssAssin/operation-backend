-- 063：門市人力招募費用／招募廣告費用（2026-12-11 Louis）
--   店長在諮詢頻道申請人力招募 → 營運部通過 → recruitment_needs 一筆（daily_fee 100）；每天計 100 元到月報「人力招募費用」，直到營運部把這筆需求結案
--   有招募中的需求才能申請招募廣告（最多 5 天，每天 700）→ 營運部通過 → 月報「人力廣告費用」（通過那個月）
alter table recruitment_needs add column if not exists daily_fee integer not null default 0;
alter table recruitment_needs add column if not exists fee_from date;
alter table recruitment_needs add column if not exists closed_at timestamptz;
alter table recruitment_needs add column if not exists applied_app text;
alter table recruitment_needs add column if not exists applied_name text;

create or replace function recruitment_needs_closed_at() returns trigger language plpgsql as $$
begin
  if new.status = 'closed' and (old.status is distinct from 'closed') then new.closed_at := coalesce(new.closed_at, now());
  elsif new.status <> 'closed' and old.status = 'closed' then new.closed_at := null;
  end if;
  return new;
end $$;
drop trigger if exists trg_recruitment_needs_closed_at on recruitment_needs;
create trigger trg_recruitment_needs_closed_at before update on recruitment_needs for each row execute function recruitment_needs_closed_at();

create table if not exists recruitment_ads (
  id uuid primary key default gen_random_uuid(),
  need_id uuid references recruitment_needs(id) on delete set null,
  store_erpid text not null, store_name text,
  days integer not null check (days between 1 and 5),
  daily_fee integer not null default 700,
  amount integer not null,
  report_ym text not null,
  applied_app text, applied_name text, approved_by text,
  request_id text unique,
  created_at timestamptz not null default now()
);
create index if not exists recruitment_ads_store_ym on recruitment_ads (store_erpid, report_ym);

insert into ledger_accounts (code, name, group_code, kind, sort_order, is_active)
select 'recruit_fee', '人力招募費用', 'opex', 'expense', 141, true where not exists (select 1 from ledger_accounts where code = 'recruit_fee');
insert into ledger_accounts (code, name, group_code, kind, sort_order, is_active)
select 'recruit_ad', '人力廣告費用', 'ads', 'expense', 615, true where not exists (select 1 from ledger_accounts where code = 'recruit_ad');
