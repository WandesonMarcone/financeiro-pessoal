-- Fase 2: apelidos de documentos (flux_document_aliases).
-- Verificação somente leitura em produção (11/12/2026): a tabela JÁ EXISTE
-- (criada manualmente, fora das migrations), vazia e com RLS ativado, mas
-- com schema diferente do que o app assumia:
--   alias            = descrição bruta como veio no documento
--   alias_normalized = descrição bruta normalizada (chave do unique)
--   canonical_name   = nome de exibição escolhido pelo usuário
--   document_type    = tipo do documento (opcional)
-- Não existem colunas raw_description nem installment_*; o app foi
-- alinhado a este schema (mapeamento em src/aliases.ts).
-- Esta migration registra o schema real de forma idempotente: aplicada em
-- produção, é quase um no-op — só fecha o acesso de anon (hoje com grants
-- amplos, incl. TRUNCATE) e troca as 4 políticas na role public por uma
-- política owner para authenticated. Não apaga dados.
create table if not exists public.flux_document_aliases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  alias text not null,
  alias_normalized text not null,
  canonical_name text not null,
  document_type text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists flux_document_aliases_user_alias_norm_key
  on public.flux_document_aliases(user_id, alias_normalized);
create index if not exists flux_document_aliases_user_id_idx
  on public.flux_document_aliases(user_id);
create index if not exists flux_document_aliases_user_type_idx
  on public.flux_document_aliases(user_id, document_type);
alter table public.flux_document_aliases enable row level security;
drop policy if exists "Users can view own document aliases" on public.flux_document_aliases;
drop policy if exists "Users can insert own document aliases" on public.flux_document_aliases;
drop policy if exists "Users can update own document aliases" on public.flux_document_aliases;
drop policy if exists "Users can delete own document aliases" on public.flux_document_aliases;
drop policy if exists flux_document_aliases_owner on public.flux_document_aliases;
create policy flux_document_aliases_owner on public.flux_document_aliases
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.flux_document_aliases from anon;
grant select, insert, update, delete on public.flux_document_aliases to authenticated;
