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

// Lacuna conhecida (fase 1 não altera schema): o app usa
// flux_document_aliases, mas nenhuma migration do repositório cria essa
// tabela. Avisamos sem falhar; criar/aplicar a migration é decisão à parte.
if (!sql.includes('flux_document_aliases')) {
  console.warn(
    'Aviso: flux_document_aliases é usada pelo app, mas não há migration dela no repositório.',
  );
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
