alter table public.flux_accounts
  add column if not exists pix_key text;

comment on column public.flux_accounts.pix_key is 'Chave Pix principal associada à conta do usuário';
