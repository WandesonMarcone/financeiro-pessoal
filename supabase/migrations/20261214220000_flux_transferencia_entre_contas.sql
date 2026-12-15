-- Transferência entre contas.
--
-- flux_transactions já aceita kind 'transfer' desde a migration
-- inicial (20261202172000), mas não tinha como ligar as duas pernas
-- nem dizer a direção: uma transferência importada de documento
-- nascia solta, invisível na tela e sem efeito no saldo.
--
-- Esta migration é o mínimo, idempotente e sem apagar/alterar dados:
--   1. transfer_group_id: liga o par (perna que sai + perna que
--      entra). Editar/excluir mexe nas duas juntas; nunca sobra
--      perna órfã de uma transferência criada pelo app.
--   2. transfer_leg ('out'/'in'): o sinal no saldo da conta. A perna
--      'out' sai da origem, a 'in' entra no destino. Transferência
--      não é receita nem despesa: fica fora dos totais do mês e dos
--      relatórios por categoria, dentro do saldo das duas contas.
--   3. transfer_counterpart_account_id: a outra conta, para mostrar
--      "origem → destino" sem caçar a perna irmã.
--   4. O check de kind é localizado pelo conteúdo e recriado com
--      'transfer' incluído, caso o schema em produção divirja do
--      repo (lição dos apelidos). external_key estável
--      transfer:<grupo>:out|in + unique já existente = gravar de
--      novo não duplica.
--
-- Sem esta migration aplicada, o app detecta a ausência de
-- transfer_group_id e desativa a transferência com aviso — nunca
-- grava como despesa/receita disfarçada. Os relatórios por categoria
-- são só leitura e funcionam sem ela.
alter table public.flux_transactions
  add column if not exists transfer_group_id uuid,
  add column if not exists transfer_leg text check (transfer_leg in ('out', 'in')),
  add column if not exists transfer_counterpart_account_id uuid references public.flux_accounts(id) on delete set null;

do $$
declare
  constraint_name text;
begin
  -- Remove checks antigos de kind, qualquer que seja o nome.
  for constraint_name in
    select conname
    from pg_constraint
    where conrelid = 'public.flux_transactions'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%kind%'
  loop
    execute format('alter table public.flux_transactions drop constraint %I', constraint_name);
  end loop;

  alter table public.flux_transactions
    add constraint flux_transactions_kind_check
    check (kind in ('income', 'expense', 'transfer'));
end $$;

create index if not exists flux_transactions_transfer_group_idx
  on public.flux_transactions(user_id, transfer_group_id);
