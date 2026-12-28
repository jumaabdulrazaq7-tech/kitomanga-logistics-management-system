-- Direct Dr / Cr entries on the company's own accounts (T-account view).
--
-- post_account_entry() takes the account to debit, the account to credit and
-- one amount, so an entry always has both sides and cannot be out of balance.
-- It uses the existing workflow whenever there is one, so the entry also shows
-- where staff expect it:
--   Dr expense, Cr Cash/Bank  -> record_expense()       (Expenses screen)
--   Dr Cash/Bank, Cr income   -> create_other_income()  (other income)
--   anything else             -> a journal entry of type MANUAL
-- Accounts closed to manual posting (customer balances, cargo revenue...) are
-- refused: those only move through invoices, charges and payments, so a
-- customer's account always agrees with the books.

set lock_timeout = '5s';
set statement_timeout = '60s';

alter table public.journal_entries add column if not exists idempotency_key uuid;
create unique index if not exists journal_entries_idempotency_key_idx
  on public.journal_entries (idempotency_key) where idempotency_key is not null;

create or replace function public.post_account_entry(
  p_debit_account_code text,
  p_credit_account_code text,
  p_amount numeric,
  p_currency text,
  p_entry_date date,
  p_description text,
  p_idempotency_key uuid
)
returns public.journal_entries
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_role text;
  v_amount numeric(18,2) := round(p_amount, 2);
  v_description text := nullif(btrim(p_description), '');
  v_debit public.accounting_accounts%rowtype;
  v_credit public.accounting_accounts%rowtype;
  v_exchange_rate numeric(18,6);
  v_base_amount numeric(18,2);
  v_income public.other_income%rowtype;
  v_entry_id uuid;
  v_entry public.journal_entries%rowtype;
begin
  select name, role into v_actor_name, v_role from public.staff_profiles
  where id = v_actor and active and not must_change_password;
  if v_role is null or v_role not in ('Admin','Manager') then
    raise exception 'Posting an account entry requires Manager or Admin access.';
  end if;

  if p_idempotency_key is null then raise exception 'An idempotency key is required.'; end if;
  perform pg_advisory_xact_lock(hashtextextended('account-entry:' || p_idempotency_key::text, 0));

  select * into v_debit from public.accounting_accounts where code = p_debit_account_code and active;
  select * into v_credit from public.accounting_accounts where code = p_credit_account_code and active;
  if v_debit.id is null or v_credit.id is null then raise exception 'Choose an active account for both sides of the entry.'; end if;

  select * into v_entry from public.journal_entries where idempotency_key = p_idempotency_key;
  if v_entry.id is not null then
    if v_entry.original_amount is distinct from v_amount
       or v_entry.currency is distinct from p_currency
       or v_entry.entry_date is distinct from p_entry_date
       or not exists (select 1 from public.journal_lines where journal_entry_id = v_entry.id and account_id = v_debit.id and debit > 0)
       or not exists (select 1 from public.journal_lines where journal_entry_id = v_entry.id and account_id = v_credit.id and credit > 0) then
      raise exception 'Idempotency key was already used for a different account entry.';
    end if;
    return v_entry;
  end if;

  if v_debit.id = v_credit.id then raise exception 'The two sides of an entry must be different accounts.'; end if;
  if not v_debit.allow_manual_posting or not v_credit.allow_manual_posting then
    raise exception 'The account % does not take direct entries.',
      case when v_debit.allow_manual_posting then v_credit.name else v_debit.name end;
  end if;
  if v_amount is null or v_amount <= 0 then raise exception 'The amount must be greater than zero.'; end if;
  if p_currency is null or p_currency not in ('USD','TZS','AED') then raise exception 'Unsupported currency.'; end if;
  if p_entry_date is null then raise exception 'An entry date is required.'; end if;
  if v_description is null then raise exception 'Entry details are required.'; end if;

  v_exchange_rate := case when p_currency = 'USD' then 1 else (
    select case p_currency when 'TZS' then usd_to_tzs else usd_to_aed end
    from public.exchange_rates where rate_date <= p_entry_date order by rate_date desc limit 1
  ) end;
  if v_exchange_rate is null then
    raise exception 'There is no exchange rate for % on or before this date. Add one in Settings first.', p_currency;
  end if;
  v_base_amount := public.accounting_reporting_amount(p_currency, v_amount, v_exchange_rate);
  if v_base_amount <= 0 then raise exception 'The amount is too small to post.'; end if;

  if v_debit.account_type = 'EXPENSE' and v_credit.code in ('1000','1010') then
    v_entry_id := (public.record_expense(
      p_idempotency_key, p_entry_date,
      -- The Expenses screen's own category for this account.
      case v_debit.code
        when '5000' then 'Office Rent' when '5010' then 'Staff Salaries' when '5020' then 'Transport'
        when '5030' then 'Fuel' when '5040' then 'Packing Materials' when '5050' then 'Airport Charges'
        when '5060' then 'Port Charges' when '5070' then 'Customs & Duties' when '5080' then 'Utilities'
        when '5090' then 'Internet / Phone' when '5100' then 'Marketing' when '5110' then 'Banking Fees'
        when '5190' then 'General Expenses' else 'Other' end,
      v_description, v_amount, p_currency, v_debit.code,
      case when v_credit.code = '1000' then 'Cash' else 'Bank Transfer' end, v_credit.code
    ) -> 'expense' ->> 'accounting_journal_entry_id')::uuid;
  elsif v_debit.code in ('1000','1010') and v_credit.account_type = 'REVENUE' then
    v_income := public.create_other_income(
      p_entry_date, v_credit.code, v_debit.code, v_description, v_amount, p_currency, v_exchange_rate
    );
    v_entry_id := v_income.accounting_journal_entry_id;
  else
    insert into public.journal_entries (
      entry_number, entry_date, description, reference_type, reference_id,
      currency, exchange_rate, original_amount, base_amount, created_by
    ) values (
      'TJE-' || to_char(current_date, 'YYYY') || '-' || lpad(nextval('public.journal_entry_number_seq')::text, 6, '0'),
      p_entry_date, v_description, 'MANUAL', p_idempotency_key::text,
      p_currency, v_exchange_rate, v_amount, v_base_amount, v_actor
    ) returning id into v_entry_id;
    insert into public.journal_lines
      (journal_entry_id, account_id, description, debit, credit, original_debit, original_credit)
    values
      (v_entry_id, v_debit.id, v_description, v_base_amount, 0, v_amount, 0),
      (v_entry_id, v_credit.id, v_description, 0, v_base_amount, 0, v_amount);
    update public.journal_entries set status = 'POSTED', posted_by = v_actor where id = v_entry_id;
    insert into public.business_audit_log (action, entity_type, entity_id, actor_id, actor_name, details)
    values ('ACCOUNT_ENTRY_POSTED', 'journal_entry', v_entry_id::text, v_actor, v_actor_name,
      jsonb_build_object('debit', v_debit.code, 'credit', v_credit.code, 'amount', v_amount, 'currency', p_currency));
  end if;

  update public.journal_entries set idempotency_key = p_idempotency_key where id = v_entry_id returning * into v_entry;
  return v_entry;
end;
$$;

revoke all on function public.post_account_entry(text, text, numeric, text, date, text, uuid) from public, anon;
grant execute on function public.post_account_entry(text, text, numeric, text, date, text, uuid) to authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('20261228210000', 'account_entries') on conflict (version) do nothing;
