-- Recorrências que geram lançamentos + alertas de vencimento.
--
-- Hoje flux_transactions não tem status (tudo é "realizado") e o check
-- de source não aceita 'recurring' — sem isso, uma ocorrência gerada
-- nasceria indistinguível de um lançamento pago e inflaria os totais.
-- Esta migration é o mínimo:
--   1. status text not null default 'paid'
--      check (status in ('paid','pending','ignored'))
--      - paid: realizado (default; linhas existentes não mudam)
--      - pending: ocorrência de recorrência a vencer
--      - ignored: ocorrência descartada pelo dono (não renasce na
--        próxima geração, porque a external_key continua existindo)
--   2. source passa a aceitar 'recurring' (external_key estável
--      recurring:<id>:<data> + unique (user_id, source, external_key)
--      já existente = geração idempotente).
--   3. Índice para a lista de vencimentos.
--
-- Idempotente e conservadora: não apaga nem altera dados. Os checks
-- antigos são localizados pelo conteúdo (o nome em produção pode
-- divergir do repo — lição dos apelidos) e recriados com os valores
-- novos. O app detecta a ausência de status/source e NÃO gera
-- ocorrências até esta migration ser aplicada.
alter table public.flux_transactions
  add column if not exists status text not null default 'paid';

do $$
declare
  constraint_name text;
begin
  -- Remove checks antigos de status/source, qualquer que seja o nome.
  for constraint_name in
    select conname
    from pg_constraint
    where conrelid = 'public.flux_transactions'::regclass
      and contype = 'c'
      and (
        pg_get_constraintdef(oid) ilike '%status%'
        or pg_get_constraintdef(oid) ilike '%source%'
      )
  loop
    execute format('alter table public.flux_transactions drop constraint %I', constraint_name);
  end loop;

  alter table public.flux_transactions
    add constraint flux_transactions_status_check
    check (status in ('paid', 'pending', 'ignored'));

  alter table public.flux_transactions
    add constraint flux_transactions_source_check
    check (source in ('manual', 'ofx', 'csv', 'email', 'document', 'recurring'));
end $$;

create index if not exists flux_transactions_user_status_date_idx
  on public.flux_transactions(user_id, status, occurred_on);
