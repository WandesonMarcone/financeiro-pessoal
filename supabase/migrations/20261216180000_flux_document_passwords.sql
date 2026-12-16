-- Senhas de PDF por tipo de documento.
--
-- A maioria das faturas/contas em PDF vem protegida por senha (em
-- geral o CPF do titular). O usuário cadastra a senha uma vez por
-- tipo/rótulo (ex.: "Fatura cartão", "Conta de luz") e o Fluxo abre
-- o documento sozinho na análise.
--
-- Segurança, mesmo padrão de flux_email_tokens:
-- - A senha fica CIFRADA (AES-GCM, chave só nos secrets da edge
--   function document-passwords — reusando EMAIL_TOKEN_ENCRYPTION_KEY,
--   já cadastrada). Mesmo um vazamento do banco não entrega senha
--   utilizável sem a chave.
-- - RLS ligado e NENHUMA política: anon/authenticated não leem nem
--   escrevem; só a service role da edge function acessa. O cliente
--   vê apenas rótulo + "salva" (via função), nunca o valor, e a
--   senha nunca entra no backup.
-- - Um rótulo por usuário (label_normalized sem acento/caixa):
--   cadastrar de novo com o mesmo rótulo substitui a senha.
--
-- Migration idempotente e sem apagar dados. Sem ela aplicada (e sem
-- o deploy da função), a tela mostra "aguardando configuração" e PDF
-- protegido continua pendente com aviso honesto — nada é fingido.

create table if not exists public.flux_document_passwords (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null,
  label_normalized text not null,
  password_ciphertext text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists flux_document_passwords_user_label_uidx
  on public.flux_document_passwords(user_id, label_normalized);
create index if not exists flux_document_passwords_user_idx
  on public.flux_document_passwords(user_id);

alter table public.flux_document_passwords enable row level security;
revoke all on public.flux_document_passwords from anon, authenticated;
grant all on public.flux_document_passwords to service_role;

comment on table public.flux_document_passwords is
  'Senhas de PDF por tipo de documento, cifradas (AES-GCM). Sem políticas: só a service role da edge function document-passwords acessa; o cliente nunca lê o valor e a senha não entra no backup.';
