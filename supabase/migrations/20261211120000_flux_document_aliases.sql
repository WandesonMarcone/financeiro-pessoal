-- Fase 2: apelidos de documentos (flux_document_aliases).
-- O app já usa esta tabela (listAliases/saveAlias em src/fluxData.ts, com
-- upsert onConflict user_id,raw_description), mas nenhuma migration do
-- repositório a criava. Migration idempotente: pode ser aplicada mesmo se a
-- tabela já existir em produção (criada manualmente), sem apagar dados.
create table if not exists public.flux_document_aliases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  raw_description text not null,
  alias text not null,
  installment_current smallint check (installment_current is null or installment_current > 0),
  installment_total smallint check (installment_total is null or installment_total > 0),
  created_at timestamptz not null default now()
);
-- Se a tabela já existia sem alguma coluna, completa sem tocar nos dados.
alter table public.flux_document_aliases add column if not exists installment_current smallint;
alter table public.flux_document_aliases add column if not exists installment_total smallint;
alter table public.flux_document_aliases add column if not exists created_at timestamptz not null default now();
create unique index if not exists flux_document_aliases_user_raw_uidx
  on public.flux_document_aliases(user_id, raw_description);
alter table public.flux_document_aliases enable row level security;
drop policy if exists flux_document_aliases_owner on public.flux_document_aliases;
create policy flux_document_aliases_owner on public.flux_document_aliases
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.flux_document_aliases from anon;
grant select, insert, update, delete on public.flux_document_aliases to authenticated;
