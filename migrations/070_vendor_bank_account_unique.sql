-- 收款帳號不可重複建檔（2026-12-30 Louis）；比對規則同 services/bankAccounts.js key()。建之前查過 43 筆沒有重複
create unique index if not exists vendor_bank_accounts_acct_uq
  on vendor_bank_accounts (bank_code, (ltrim(regexp_replace(account_no, '\D', '', 'g'), '0')));
