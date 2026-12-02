-- Nova camada do Fluxo. As tabelas usam o prefixo flux_ para não alterar
-- nem depender dos módulos antigos que foram preservados para segurança.
create extension if not exists pgcrypto;

create table if not exists public.flux_accounts (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, name text not null, institution text, account_type text not null default 'checking' check (account_type in ('checking','savings','wallet','cash','other')), opening_balance_cents bigint not null default 0, active boolean not null default true, created_at timestamptz not null default now());
create table if not exists public.flux_categories (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, name text not null, kind text not null check (kind in ('income','expense')), color text, created_at timestamptz not null default now(), unique (user_id, name, kind));
create table if not exists public.flux_transactions (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, account_id uuid references public.flux_accounts(id) on delete set null, category_id uuid references public.flux_categories(id) on delete set null, kind text not null check (kind in ('income','expense','transfer')), description text not null, amount_cents bigint not null check (amount_cents > 0), occurred_on date not null, source text not null default 'manual' check (source in ('manual','ofx','csv','email','document')), external_key text, notes text, created_at timestamptz not null default now(), unique (user_id, source, external_key));
create table if not exists public.flux_email_connections (id uuid primary key default gen_random_uuid(), user_id uuid not null unique references auth.users(id) on delete cascade, provider text not null default 'gmail' check (provider in ('gmail','outlook')), email text not null, status text not null default 'pending' check (status in ('pending','active','revoked','error')), last_sync_at timestamptz, last_error text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table if not exists public.flux_documents (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, email_connection_id uuid references public.flux_email_connections(id) on delete set null, transaction_id uuid references public.flux_transactions(id) on delete set null, source text not null check (source in ('upload','gmail','outlook')), storage_path text, file_name text not null, mime_type text, sender text, subject text, received_at timestamptz, document_type text not null default 'unknown' check (document_type in ('bill','invoice','statement','receipt','proof','unknown')), amount_cents bigint, due_on date, status text not null default 'pending' check (status in ('pending','review','linked','ignored','error')), extracted_data jsonb not null default '{}'::jsonb, created_at timestamptz not null default now());
create table if not exists public.flux_deliveries (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, delivered_on date not null, platform text, gross_cents bigint not null default 0 check (gross_cents >= 0), distance_km numeric(10,2) not null default 0 check (distance_km >= 0), notes text, created_at timestamptz not null default now());
create table if not exists public.flux_delivery_costs (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade, delivery_id uuid references public.flux_deliveries(id) on delete cascade, occurred_on date not null, kind text not null check (kind in ('fuel','maintenance','toll','other')), amount_cents bigint not null check (amount_cents > 0), notes text, created_at timestamptz not null default now());

create index if not exists flux_accounts_user_id_idx on public.flux_accounts(user_id);
create index if not exists flux_categories_user_id_idx on public.flux_categories(user_id);
create index if not exists flux_transactions_user_date_idx on public.flux_transactions(user_id, occurred_on desc);
create index if not exists flux_transactions_account_id_idx on public.flux_transactions(account_id);
create index if not exists flux_transactions_category_id_idx on public.flux_transactions(category_id);
create index if not exists flux_documents_user_status_idx on public.flux_documents(user_id, status, due_on);
create index if not exists flux_documents_email_connection_id_idx on public.flux_documents(email_connection_id);
create index if not exists flux_documents_transaction_id_idx on public.flux_documents(transaction_id);
create index if not exists flux_deliveries_user_date_idx on public.flux_deliveries(user_id, delivered_on desc);
create index if not exists flux_delivery_costs_user_id_idx on public.flux_delivery_costs(user_id);
create index if not exists flux_delivery_costs_delivery_id_idx on public.flux_delivery_costs(delivery_id);

alter table public.flux_accounts enable row level security;
alter table public.flux_categories enable row level security;
alter table public.flux_transactions enable row level security;
alter table public.flux_email_connections enable row level security;
alter table public.flux_documents enable row level security;
alter table public.flux_deliveries enable row level security;
alter table public.flux_delivery_costs enable row level security;

do $$ declare t text; begin foreach t in array array['flux_accounts','flux_categories','flux_transactions','flux_email_connections','flux_documents','flux_deliveries','flux_delivery_costs'] loop execute format('drop policy if exists %I on public.%I', t || '_owner', t); execute format('create policy %I on public.%I for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t || '_owner', t); end loop; end $$;
