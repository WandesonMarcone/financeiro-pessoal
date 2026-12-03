-- Fase 4: cadastros financeiros e contas mensais.
create table if not exists public.flux_credit_cards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  institution text,
  last_four text,
  limit_cents bigint not null default 0 check (limit_cents >= 0),
  closing_day smallint check (closing_day between 1 and 31),
  due_day smallint check (due_day between 1 and 31),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.flux_recurring_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid references public.flux_accounts(id) on delete set null,
  category_id uuid references public.flux_categories(id) on delete set null,
  kind text not null check (kind in ('income','expense')),
  description text not null,
  amount_cents bigint not null check (amount_cents > 0),
  frequency text not null default 'monthly' check (frequency in ('monthly','yearly')),
  day_of_month smallint check (day_of_month between 1 and 31),
  next_due_on date not null,
  variable_amount boolean not null default false,
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists flux_credit_cards_user_idx on public.flux_credit_cards(user_id, active);
create index if not exists flux_recurring_user_due_idx on public.flux_recurring_transactions(user_id, active, next_due_on);
alter table public.flux_credit_cards enable row level security;
alter table public.flux_recurring_transactions enable row level security;
drop policy if exists flux_credit_cards_owner on public.flux_credit_cards;
create policy flux_credit_cards_owner on public.flux_credit_cards for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists flux_recurring_transactions_owner on public.flux_recurring_transactions;
create policy flux_recurring_transactions_owner on public.flux_recurring_transactions for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
