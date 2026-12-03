-- Fase 6: identificação do cartão e organização mensal dos documentos.
alter table public.flux_documents
  add column if not exists credit_card_id uuid references public.flux_credit_cards(id) on delete set null,
  add column if not exists account_id uuid references public.flux_accounts(id) on delete set null,
  add column if not exists institution text,
  add column if not exists document_month date,
  add column if not exists period_start date,
  add column if not exists period_end date,
  add column if not exists drive_file_id text,
  add column if not exists drive_folder_id text,
  add column if not exists annual_sheet_id text,
  add column if not exists drive_sync_status text not null default 'pending',
  add column if not exists drive_sync_error text,
  add column if not exists drive_synced_at timestamptz;

create index if not exists flux_documents_user_month_idx
  on public.flux_documents(user_id, document_month desc);

create index if not exists flux_documents_card_idx
  on public.flux_documents(credit_card_id);

create index if not exists flux_documents_account_idx
  on public.flux_documents(account_id);

create index if not exists flux_documents_drive_file_idx
  on public.flux_documents(drive_file_id);
