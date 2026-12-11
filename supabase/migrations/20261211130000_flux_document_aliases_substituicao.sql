-- Fase 2 (corretiva): substituição da tabela de apelidos se o schema
-- estiver errado.
--
-- Episódio (11/12/2026): a verificação somente leitura das 10:43 BRT
-- mostrou public.flux_document_aliases vazia, com RLS e no schema
-- aprovado (alias/alias_normalized/canonical_name/document_type). Ao
-- aplicar a migration 20261211120000, por volta das 10:58 BRT, a
-- aplicação falhou: a tabela havia sido recriada entre 10:43 e 10:57,
-- por origem desconhecida, no schema antigo (coluna de descrição bruta
-- + installment_current/installment_total, políticas aliases_*_own),
-- continuando vazia (0 linhas). Nada foi alterado pela tentativa que
-- falhou. O dono aprovou substituir a tabela vazia pelo schema
-- aprovado.
--
-- Timestamp posterior ao da 20261211120000 de propósito: a 120000 é o
-- registro do schema aprovado para quem aplica as migrations em ordem
-- num banco são; esta corretiva vem depois e só age se a tabela tiver
-- voltado/estiver no schema antigo. Se a 120000 falhar justamente por
-- a tabela estar no schema antigo (foi o que aconteceu), esta
-- migration pode — e deve — ser aplicada sozinha: ela recria a tabela
-- vazia no schema aprovado e reaplica as mesmas garantias da 120000
-- (índices, RLS, política owner, revoke de anon).
--
-- Trava de segurança (bloco DO abaixo):
--   * tabela já no schema aprovado (tem alias_normalized, sem a coluna
--     antiga): no-op no bloco; o restante é idempotente;
--   * tabela no schema antigo (tem a coluna antiga, sem
--     alias_normalized) e VAZIA: drop + recriação no schema aprovado;
--   * tabela no schema antigo COM linhas: aborta com exceção, sem
--     apagar nada — exige decisão manual do dono;
--   * schema híbrido/desconhecido (as duas colunas presentes): aborta
--     para revisão manual, sem apagar nada;
--   * tabela inexistente: o CREATE TABLE IF NOT EXISTS abaixo cria no
--     schema aprovado.
-- Idempotente: rodar de novo depois de aplicada é no-op + garantias
-- (índices, RLS, política owner, revoke de anon).
do $$
declare
  tem_aprovada boolean;
  tem_antiga boolean;
  linhas bigint;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'flux_document_aliases'
      and column_name = 'alias_normalized'
  ) into tem_aprovada;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'flux_document_aliases'
      and column_name = 'raw_description'
  ) into tem_antiga;

  if tem_antiga and tem_aprovada then
    raise exception 'flux_document_aliases em schema híbrido (alias_normalized e coluna antiga presentes); substituição abortada para revisão manual, nada foi apagado';
  end if;

  if tem_antiga and not tem_aprovada then
    execute 'select count(*) from public.flux_document_aliases' into linhas;
    if linhas > 0 then
      raise exception 'flux_document_aliases no schema antigo com % linha(s); substituição abortada para não apagar dados, exige decisão manual do dono', linhas;
    end if;
    -- Vazia e no schema antigo: substituição aprovada pelo dono.
    drop table public.flux_document_aliases;
  end if;
end
$$;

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
drop policy if exists aliases_select_own on public.flux_document_aliases;
drop policy if exists aliases_insert_own on public.flux_document_aliases;
drop policy if exists aliases_update_own on public.flux_document_aliases;
drop policy if exists aliases_delete_own on public.flux_document_aliases;
drop policy if exists flux_document_aliases_owner on public.flux_document_aliases;
create policy flux_document_aliases_owner on public.flux_document_aliases
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.flux_document_aliases from anon;
grant select, insert, update, delete on public.flux_document_aliases to authenticated;
