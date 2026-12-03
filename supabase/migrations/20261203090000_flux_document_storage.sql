-- Fase 5: armazenamento privado para PDFs, OFX e CSV do usuário.
insert into storage.buckets (id, name, public) values ('flux-financial-documents', 'flux-financial-documents', false) on conflict (id) do nothing;
drop policy if exists flux_documents_storage_select on storage.objects;
create policy flux_documents_storage_select on storage.objects for select to authenticated using (bucket_id = 'flux-financial-documents' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists flux_documents_storage_insert on storage.objects;
create policy flux_documents_storage_insert on storage.objects for insert to authenticated with check (bucket_id = 'flux-financial-documents' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists flux_documents_storage_update on storage.objects;
create policy flux_documents_storage_update on storage.objects for update to authenticated using (bucket_id = 'flux-financial-documents' and (storage.foldername(name))[1] = (select auth.uid())::text) with check (bucket_id = 'flux-financial-documents' and (storage.foldername(name))[1] = (select auth.uid())::text);
