// Checagem local e honesta das migrations do Fluxo (sem rede, sem banco).
// Não prova o estado do Supabase em produção; prova que o repositório
// contém as tabelas flux_* usadas pelo app, com RLS e política por usuário.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'supabase', 'migrations');
const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
const sql = files.map((name) => readFileSync(join(dir, name), 'utf8')).join('\n').toLowerCase();

const tables = [
  'flux_accounts',
  'flux_categories',
  'flux_transactions',
  'flux_credit_cards',
  'flux_recurring_transactions',
  'flux_documents',
  'flux_document_aliases',
];

const failures = [];
for (const table of tables) {
  if (!sql.includes(`create table if not exists public.${table}`) && !sql.includes(`create table public.${table}`)) {
    failures.push(`${table}: CREATE TABLE não encontrado nas migrations`);
  }
  if (!sql.includes(`alter table public.${table} enable row level security`)) {
    failures.push(`${table}: RLS (enable row level security) não encontrado`);
  }
  const hasPolicy =
    sql.includes(`create policy ${table}_owner on public.${table}`) ||
    // A migration inicial cria as políticas *_owner num loop sobre os nomes.
    (sql.includes(`'${table}'`) && sql.includes("t || '_owner'"));
  if (!hasPolicy) {
    failures.push(`${table}: política *_owner por usuário não encontrada`);
  }
}

// Apelidos: o schema real (produção) é alias/alias_normalized/
// canonical_name, com unique(user_id, alias_normalized) sustentando o
// upsert do app; anon não pode ter acesso nenhum à tabela.
if (!sql.includes('create unique index if not exists flux_document_aliases_user_alias_norm_key')) {
  failures.push('flux_document_aliases: índice único (user_id, alias_normalized) não encontrado');
}
if (!sql.includes('alias_normalized text not null') || !sql.includes('canonical_name text not null')) {
  failures.push('flux_document_aliases: colunas reais (alias_normalized/canonical_name) não encontradas');
}
if (sql.includes('raw_description text')) {
  failures.push('flux_document_aliases: migration menciona raw_description, coluna que não existe em produção');
}
if (!sql.includes('revoke all on public.flux_document_aliases from anon')) {
  failures.push('flux_document_aliases: revoke de anon não encontrado');
}

// Corretiva de substituição (20261211130000): a tabela em produção foi
// recriada no schema antigo entre a verificação e a aplicação. O
// DROP TABLE dessa migration só é aceito atrás da trava de tabela
// vazia — detectar o schema antigo via information_schema, contar as
// linhas e abortar com exceção se houver qualquer linha. Sem a trava,
// a checagem falha; não é uma liberação genérica de drop.
const corretiva = files.find((name) => name.includes('flux_document_aliases_substituicao'));
if (!corretiva) {
  failures.push('flux_document_aliases: migration corretiva de substituição não encontrada');
} else {
  const texto = readFileSync(join(dir, corretiva), 'utf8').toLowerCase();
  const trava = [
    "column_name = 'raw_description'",
    "column_name = 'alias_normalized'",
    'select count(*) from public.flux_document_aliases',
    'if linhas > 0 then',
    'raise exception',
  ];
  for (const trecho of trava) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_document_aliases: trava da corretiva sem "${trecho}"`);
    }
  }
  const posTrava = texto.indexOf('if linhas > 0 then');
  const posDrop = texto.indexOf('drop table public.flux_document_aliases');
  if (posDrop === -1 || posTrava === -1 || posDrop < posTrava) {
    failures.push('flux_document_aliases: DROP TABLE da corretiva fora/depois da trava de tabela vazia');
  }
}
// Nenhuma outra migration pode dropar tabela flux_*.
for (const name of files) {
  if (name === corretiva) continue;
  const texto = readFileSync(join(dir, name), 'utf8').toLowerCase();
  if (/drop table (if exists )?public\.flux_/.test(texto)) {
    failures.push(`${name}: DROP TABLE de tabela flux_* fora da corretiva com trava`);
  }
}

// Recorrências (20261211140000): status paid/pending/ignored com
// default 'paid' (linhas existentes não mudam) e source aceitando
// 'recurring'. Sem isso a geração de ocorrências não pode existir —
// o app detecta a ausência e não gera.
const statusMigration = files.find((name) => name.includes('flux_transactions_status_recorrencias'));
if (!statusMigration) {
  failures.push('flux_transactions: migration de status/recorrências não encontrada');
} else {
  const texto = readFileSync(join(dir, statusMigration), 'utf8').toLowerCase();
  const trechos = [
    'add column if not exists status text not null default \'paid\'',
    "check (status in ('paid', 'pending', 'ignored'))",
    "'recurring'",
    'flux_transactions_user_status_date_idx',
  ];
  for (const trecho of trechos) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_transactions: migration de status sem "${trecho}"`);
    }
  }
  if (/drop table|delete from|truncate/.test(texto)) {
    failures.push('flux_transactions: migration de status não pode apagar dados');
  }
}


// Cartão/fatura/parcelas (20261214170000): vínculo do lançamento com o
// cartão, grupo de parcelas, ciclo da fatura e pagamento de fatura.
// Sem isso o app desativa compra no cartão com aviso — nunca grava
// como despesa de conta.
const cartaoMigration = files.find((name) => name.includes('flux_cartao_fatura_parcelas'));
if (!cartaoMigration) {
  failures.push('flux_transactions: migration de cartão/fatura/parcelas não encontrada');
} else {
  const texto = readFileSync(join(dir, cartaoMigration), 'utf8').toLowerCase();
  const trechos = [
    'add column if not exists credit_card_id uuid references public.flux_credit_cards(id) on delete set null',
    'add column if not exists installment_group_id uuid',
    'add column if not exists installment_number smallint',
    'add column if not exists installment_count smallint',
    'add column if not exists invoice_cycle text',
    'add column if not exists is_invoice_payment boolean not null default false',
    'flux_transactions_user_card_cycle_idx',
    'flux_transactions_installment_group_idx',
  ];
  for (const trecho of trechos) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_transactions: migration de cartão sem "${trecho}"`);
    }
  }
  if (/drop table|delete from|truncate/.test(texto)) {
    failures.push('flux_transactions: migration de cartão não pode apagar dados');
  }
}

// Transferência entre contas (20261214220000): grupo que liga as
// duas pernas, direção ('out'/'in') e conta contrapartida; kind
// aceitando 'transfer'. Sem isso o app desativa a transferência com
// aviso — nunca grava como despesa/receita.
const transferenciaMigration = files.find((name) => name.includes('flux_transferencia_entre_contas'));
if (!transferenciaMigration) {
  failures.push('flux_transactions: migration de transferência entre contas não encontrada');
} else {
  const texto = readFileSync(join(dir, transferenciaMigration), 'utf8').toLowerCase();
  const trechos = [
    'add column if not exists transfer_group_id uuid',
    "add column if not exists transfer_leg text check (transfer_leg in ('out', 'in'))",
    'add column if not exists transfer_counterpart_account_id uuid references public.flux_accounts(id) on delete set null',
    "check (kind in ('income', 'expense', 'transfer'))",
    'flux_transactions_transfer_group_idx',
  ];
  for (const trecho of trechos) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_transactions: migration de transferência sem "${trecho}"`);
    }
  }
  if (/drop table|delete from|truncate/.test(texto)) {
    failures.push('flux_transactions: migration de transferência não pode apagar dados');
  }
}

// Categorias próprias (20261215210000): archived_at para arquivar sem
// apagar histórico. Criar/renomear/cor/tipo/excluir usam colunas que
// já existem; sem a migration, só o arquivar fica desligado com aviso.
const categoriasMigration = files.find((name) => name.includes('flux_categorias_proprias'));
if (!categoriasMigration) {
  failures.push('flux_categories: migration de categorias próprias não encontrada');
} else {
  const texto = readFileSync(join(dir, categoriasMigration), 'utf8').toLowerCase();
  const trechos = [
    'add column if not exists archived_at timestamptz',
    'flux_categories_user_kind_archived_idx',
  ];
  for (const trecho of trechos) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_categories: migration de categorias sem "${trecho}"`);
    }
  }
  if (/drop table|delete from|truncate/.test(texto)) {
    failures.push('flux_categories: migration de categorias não pode apagar dados');
  }
}

// E-mail somente leitura (20261216100000): conexão segura legível pelo
// dono, token cifrado SEM política para o cliente (só service role),
// state OAuth idem e dedupe de documento por mensagem+anexo.
const emailMigration = files.find((name) => name.includes('flux_email_documentos'));
if (!emailMigration) {
  failures.push('flux_email_connections: migration de e-mail não encontrada');
} else {
  const texto = readFileSync(join(dir, emailMigration), 'utf8').toLowerCase();
  const trechos = [
    'create table if not exists public.flux_email_tokens',
    'alter table public.flux_email_tokens enable row level security',
    'revoke all on public.flux_email_tokens from anon, authenticated',
    'grant all on public.flux_email_tokens to service_role',
    'create table if not exists public.flux_email_oauth_states',
    'revoke all on public.flux_email_oauth_states from anon, authenticated',
    'create policy flux_email_connections_select_own',
    'for select to authenticated',
    'revoke all on public.flux_email_connections from anon, authenticated',
    'grant select on public.flux_email_connections to authenticated',
    'flux_email_connections_user_provider_uidx',
    'add column if not exists email_message_id text',
    'add column if not exists email_attachment_id text',
    'flux_documents_email_dedupe_uidx',
    "'needs_reconnect'",
  ];
  for (const trecho of trechos) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_email: migration sem "${trecho}"`);
    }
  }
  // Nenhuma política pode abrir tokens/states para o cliente.
  if (/create policy [^;]*on public\.flux_email_(tokens|oauth_states)/.test(texto)) {
    failures.push('flux_email: política em tabela de token/state expõe segredo ao cliente');
  }
  if (/drop table|delete from|truncate/.test(texto)) {
    failures.push('flux_email: migration não pode apagar dados');
  }
}

// Senhas de documentos (20261216180000): senha de PDF cifrada SEM
// política para o cliente (só service role), um rótulo por usuário.
// Qualquer política nessa tabela exporia a senha ao cliente.
const senhasMigration = files.find((name) => name.includes('flux_document_passwords'));
if (!senhasMigration) {
  failures.push('flux_document_passwords: migration de senhas de documentos não encontrada');
} else {
  const texto = readFileSync(join(dir, senhasMigration), 'utf8').toLowerCase();
  const trechos = [
    'create table if not exists public.flux_document_passwords',
    'password_ciphertext text not null',
    'label_normalized text not null',
    'alter table public.flux_document_passwords enable row level security',
    'revoke all on public.flux_document_passwords from anon, authenticated',
    'grant all on public.flux_document_passwords to service_role',
    'flux_document_passwords_user_label_uidx',
  ];
  for (const trecho of trechos) {
    if (!texto.includes(trecho)) {
      failures.push(`flux_document_passwords: migration sem "${trecho}"`);
    }
  }
  if (/create policy [^;]*on public\.flux_document_passwords/.test(texto)) {
    failures.push('flux_document_passwords: política na tabela de senhas expõe segredo ao cliente');
  }
  if (/grant [^;]*on public\.flux_document_passwords to (anon|authenticated)/.test(texto)) {
    failures.push('flux_document_passwords: grant para anon/authenticated expõe segredo ao cliente');
  }
  if (/drop table|delete from|truncate/.test(texto)) {
    failures.push('flux_document_passwords: migration não pode apagar dados');
  }
}

if (!sql.includes('auth.uid()')) {
  failures.push('nenhuma política usa auth.uid()');
}

if (failures.length) {
  console.error('Checagem de migrations falhou:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(
  `Migrations OK: ${tables.length} tabelas flux_* com CREATE TABLE, RLS e política por usuário ` +
    `(${files.length} arquivos .sql lidos, sem acessar o banco).`,
);
