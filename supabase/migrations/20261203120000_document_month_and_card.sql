-- Fase 6: identificação do cartão e organização mensal dos documentos.
alter table public.flux_documents
  add column if not exists credit_card_id uuid references public.flux_credit_cards(id) on delete set null,
  add column if not exists document_month date;

create index if not exists flux_documents_user_month_idx
  on public.flux_documents(user_id, document_month desc);

create index if not exists flux_documents_card_idx
  on public.flux_documents(credit_card_id);
