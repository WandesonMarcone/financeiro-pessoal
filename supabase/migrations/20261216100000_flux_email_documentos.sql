-- E-mail (Gmail/Outlook) somente leitura para buscar documentos.
--
-- flux_email_connections já existe desde a migration inicial
-- (20261202172000), mas era só um esqueleto: uma conexão por usuário,
-- política owner de leitura E escrita e nenhum lugar seguro para o
-- refresh token. Esta migration, idempotente e sem apagar dados:
--
-- 1. flux_email_connections vira a parte SEGURA da conexão: provedor,
--    e-mail mascarado, status, última sincronização, termos/janela.
--    O cliente (authenticated) só LÊ as próprias linhas; escrever é
--    só da edge function (service role). Assim ninguém forja status
--    nem lê token pela API do cliente.
-- 2. flux_email_tokens guarda o refresh token CIFRADO (AES-GCM, chave
--    só nos secrets da edge function). RLS ligado e NENHUMA política:
--    anon/authenticated não leem nem escrevem; só service role.
--    Mesmo um vazamento do banco não entrega token utilizável sem a
--    chave de cifragem.
-- 3. flux_email_oauth_states guarda o state anti-CSRF (só o hash) e
--    o code_verifier do PKCE por 10 minutos, também sem política
--    para o cliente.
-- 4. flux_documents ganha email_message_id/email_attachment_id com
--    índice único de dedupe: o mesmo anexo da mesma mensagem nunca
--    vira dois documentos, nem se sincronizar de novo.
--
-- Sem esta migration aplicada (e sem secrets/apps OAuth), o app
-- mostra "aguardando configuração" e nada é fingido como conectado.

alter table public.flux_email_connections
  add column if not exists email_masked text,
  add column if not exists provider_account_id text,
  add column if not exists search_terms jsonb not null default '[]'::jsonb,
  add column if not exists window_days integer not null default 30,
  add column if not exists last_sync_summary jsonb;

-- Janela de busca entre 1 e 90 dias (o app e a edge function também
-- limitam; o banco é a última trava).
alter table public.flux_email_connections
  drop constraint if exists flux_email_connections_window_days_check;
alter table public.flux_email_connections
  add constraint flux_email_connections_window_days_check
  check (window_days between 1 and 90);

-- Status ganha needs_reconnect (token expirado/revogado no provedor:
-- a tela pede para reconectar em vez de falhar em silêncio).
alter table public.flux_email_connections
  drop constraint if exists flux_email_connections_status_check;
alter table public.flux_email_connections
  add constraint flux_email_connections_status_check
  check (status in ('pending', 'active', 'needs_reconnect', 'revoked', 'error'));

-- Uma conexão por provedor (Gmail E Outlook ao mesmo tempo), não mais
-- uma por usuário. A unique antiga era inline em user_id.
alter table public.flux_email_connections
  drop constraint if exists flux_email_connections_user_id_key;
create unique index if not exists flux_email_connections_user_provider_uidx
  on public.flux_email_connections(user_id, provider);
create index if not exists flux_email_connections_user_idx
  on public.flux_email_connections(user_id);

-- Cliente só lê as próprias conexões (colunas seguras, sem token);
-- escrita só via service role nas edge functions.
alter table public.flux_email_connections enable row level security;
drop policy if exists flux_email_connections_owner on public.flux_email_connections;
drop policy if exists flux_email_connections_select_own on public.flux_email_connections;
create policy flux_email_connections_select_own
  on public.flux_email_connections
  for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.flux_email_connections from anon, authenticated;
grant select on public.flux_email_connections to authenticated;
grant all on public.flux_email_connections to service_role;

-- Refresh token cifrado: sem política nenhuma para o cliente.
create table if not exists public.flux_email_tokens (
  connection_id uuid primary key
    references public.flux_email_connections(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  refresh_token_ciphertext text not null,
  token_scope text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.flux_email_tokens enable row level security;
revoke all on public.flux_email_tokens from anon, authenticated;
grant all on public.flux_email_tokens to service_role;
comment on table public.flux_email_tokens is
  'Refresh tokens de e-mail cifrados (AES-GCM). Sem políticas: só a service role das edge functions acessa; o cliente nunca lê token.';

-- State anti-CSRF + PKCE, vida curta, só hash do state guardado.
create table if not exists public.flux_email_oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('gmail', 'outlook')),
  code_verifier_ciphertext text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.flux_email_oauth_states enable row level security;
revoke all on public.flux_email_oauth_states from anon, authenticated;
grant all on public.flux_email_oauth_states to service_role;
create index if not exists flux_email_oauth_states_expiry_idx
  on public.flux_email_oauth_states(expires_at);
comment on table public.flux_email_oauth_states is
  'States OAuth de uso único (hash) + code_verifier PKCE cifrado. Sem políticas para o cliente; só service role.';

-- Dedupe do documento vindo de e-mail.
alter table public.flux_documents
  add column if not exists email_message_id text,
  add column if not exists email_attachment_id text;
create unique index if not exists flux_documents_email_dedupe_uidx
  on public.flux_documents(user_id, source, email_message_id, email_attachment_id)
  where email_message_id is not null and email_attachment_id is not null;

comment on table public.flux_email_connections is
  'Conexões de e-mail somente leitura (parte segura: provedor, e-mail mascarado, status, última sincronização). Tokens ficam cifrados em flux_email_tokens, inacessíveis ao cliente.';
