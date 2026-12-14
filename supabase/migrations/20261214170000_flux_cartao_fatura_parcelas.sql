-- Fatura de cartão + compras parceladas.
--
-- Hoje a compra no cartão não tem vínculo no lançamento: o cartão
-- existe (flux_credit_cards com limit_cents/closing_day/due_day desde
-- 20261202200000) e documentos apontam para ele, mas
-- flux_transactions não tem credit_card_id — a compra importada de
-- fatura nascia sem conta e sem cartão, fora de qualquer fatura.
--
-- Esta migration é o mínimo, idempotente e sem apagar/alterar dados:
--   1. credit_card_id: compra no cartão (account_id continua nulo —
--      a compra é a despesa e não mexe no saldo de conta).
--   2. installment_group_id/number/count: parcelas de uma compra
--      (external_key installment:<grupo>:<parcela> + unique já
--      existente = gerar de novo não duplica).
--   3. invoice_cycle (YYYY-MM do fechamento): em qual fatura a compra
--      ou o pagamento cai, gravado na criação — mudar o dia de
--      fechamento depois não reescreve o histórico.
--   4. is_invoice_payment: pagamento da fatura. É a saída da conta
--      que quita a fatura (account_id + credit_card_id +
--      invoice_cycle), fora dos totais de despesa do mês para não
--      contar a compra duas vezes.
--   5. closing_day/due_day/limit_cents em flux_credit_cards só se
--      faltarem em produção (schema pode divergir do repo).
--
-- Sem esta migration aplicada, o app detecta a ausência de
-- credit_card_id e desativa compra no cartão/fatura com aviso —
-- nunca grava a compra como despesa de conta disfarçada.
alter table public.flux_credit_cards
  add column if not exists limit_cents bigint not null default 0 check (limit_cents >= 0),
  add column if not exists closing_day smallint check (closing_day between 1 and 31),
  add column if not exists due_day smallint check (due_day between 1 and 31);

alter table public.flux_transactions
  add column if not exists credit_card_id uuid references public.flux_credit_cards(id) on delete set null,
  add column if not exists installment_group_id uuid,
  add column if not exists installment_number smallint check (installment_number between 1 and 24),
  add column if not exists installment_count smallint check (installment_count between 2 and 24),
  add column if not exists invoice_cycle text check (invoice_cycle ~ '^[0-9]{4}-[0-9]{2}$'),
  add column if not exists is_invoice_payment boolean not null default false;

create index if not exists flux_transactions_user_card_cycle_idx
  on public.flux_transactions(user_id, credit_card_id, invoice_cycle);

create index if not exists flux_transactions_installment_group_idx
  on public.flux_transactions(user_id, installment_group_id);
