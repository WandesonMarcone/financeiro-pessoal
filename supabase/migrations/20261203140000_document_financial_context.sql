alter table public.flux_documents
  add column if not exists category_id uuid references public.flux_categories(id) on delete set null,
  add column if not exists subcategory_id uuid references public.flux_categories(id) on delete set null,
  add column if not exists upload_fingerprint text;

create index if not exists flux_documents_category_idx on public.flux_documents(category_id);
create index if not exists flux_documents_subcategory_idx on public.flux_documents(subcategory_id);
create unique index if not exists flux_documents_fingerprint_uidx on public.flux_documents(user_id, upload_fingerprint) where upload_fingerprint is not null;
