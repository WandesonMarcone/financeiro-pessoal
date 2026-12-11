import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackup,
  parseBackup,
  planRestore,
  serializeBackup,
  transactionsToCsv,
} from '../src/backup.ts';

const sampleData = () => ({
  accounts: [
    { id: 'acc-1', user_id: 'user-1', name: 'Conta corrente', institution: 'Banco X', account_type: 'checking', opening_balance_cents: 10000, active: true },
  ],
  categories: [
    { id: 'cat-root', user_id: 'user-1', name: 'Moradia', kind: 'expense', parent_id: null },
    { id: 'cat-1', user_id: 'user-1', name: 'Energia', kind: 'expense', parent_id: 'cat-root' },
    { id: 'cat-2', user_id: 'user-1', name: 'Salário', kind: 'income', parent_id: null },
  ],
  creditCards: [
    { id: 'card-1', user_id: 'user-1', name: 'Cartão principal', institution: 'Banco X', last_four: '1234', limit_cents: 500000, active: true },
  ],
  recurring: [
    { id: 'rec-1', user_id: 'user-1', account_id: 'acc-1', category_id: 'cat-1', kind: 'expense', description: 'Conta de luz', amount_cents: 18000, frequency: 'monthly', day_of_month: 10, next_due_on: '2027-01-10', variable_amount: true, active: true },
  ],
  transactions: [
    { id: 'tx-1', user_id: 'user-1', account_id: 'acc-1', category_id: 'cat-2', kind: 'income', description: 'Salário de dezembro', amount_cents: 420000, occurred_on: '2026-12-05', source: 'manual', external_key: null },
    { id: 'tx-2', user_id: 'user-1', account_id: 'acc-1', category_id: 'cat-1', kind: 'expense', description: 'Energia', amount_cents: 18000, occurred_on: '2026-12-10', source: 'document', external_key: 'doc-1|2026-12-10|energia|18000' },
    // Repetido de verdade: mesmo café, mesmo dia, mesmo valor.
    { id: 'tx-3', user_id: 'user-1', account_id: 'acc-1', category_id: 'cat-1', kind: 'expense', description: 'Café', amount_cents: 1200, occurred_on: '2026-12-11', source: 'manual', external_key: null },
    { id: 'tx-4', user_id: 'user-1', account_id: 'acc-1', category_id: 'cat-1', kind: 'expense', description: 'Café', amount_cents: 1200, occurred_on: '2026-12-11', source: 'manual', external_key: null },
  ],
  aliases: [
    { id: 'alias-1', user_id: 'user-1', raw_description: 'CEMIG DISTRIBUICAO', alias: 'Energia (Cemig)', installment_current: null, installment_total: null },
  ],
  documents: [
    { id: 'doc-1', user_id: 'user-1', file_name: 'Fatura dez.pdf', storage_path: 'user-1/2026/12/abc.pdf', drive_file_id: 'drive-123', status: 'linked' },
  ],
});

const emptyData = () => ({
  accounts: [], categories: [], creditCards: [], recurring: [],
  transactions: [], aliases: [], documents: [],
});

test('round-trip export -> import preserva os dados e remove user_id/caminhos', () => {
  const backup = createBackup(sampleData(), '2026-12-11T13:00:00.000Z');
  const text = serializeBackup(backup);
  assert.ok(!text.includes('user-1'), 'backup não deve conter o user_id');
  assert.ok(!text.includes('storage_path'), 'backup não deve conter storage_path');
  assert.ok(!text.includes('drive-123'), 'backup não deve conter IDs do Drive');
  const parsed = parseBackup(text);
  assert.equal(parsed.format, 'fluxo-backup');
  assert.equal(parsed.version, 1);
  assert.equal(parsed.exported_at, '2026-12-11T13:00:00.000Z');
  assert.equal(parsed.documents, 'metadata-only');
  assert.equal(parsed.data.transactions.length, 4);
  assert.equal(parsed.data.accounts[0].name, 'Conta corrente');
  assert.equal(parsed.data.documents[0].file_name, 'Fatura dez.pdf');
});

test('parseBackup recusa arquivo inválido, formato errado e versão desconhecida', () => {
  assert.throws(() => parseBackup('não é json'), /não é um JSON/);
  assert.throws(() => parseBackup('{"format":"outro","version":1,"data":{}}'), /não é um backup do Fluxo/);
  const backup = createBackup(sampleData(), '2026-12-11T13:00:00.000Z');
  assert.throws(
    () => parseBackup(JSON.stringify({ ...backup, version: 99 })),
    /Versão de backup não suportada \(99\)/,
  );
  const broken = createBackup(sampleData(), '2026-12-11T13:00:00.000Z');
  broken.data.transactions[0].amount_cents = -5;
  assert.throws(() => parseBackup(serializeBackup(broken)), /lançamento com dados incompletos/);
  const missing = createBackup(sampleData(), '2026-12-11T13:00:00.000Z');
  delete missing.data.aliases;
  assert.throws(() => parseBackup(serializeBackup(missing)), /lista "aliases"/);
});

test('restaurar em base vazia insere tudo (documentos só metadados, não recriados)', () => {
  const backup = parseBackup(serializeBackup(createBackup(sampleData(), '2026-12-11T13:00:00.000Z')));
  const plan = planRestore(backup, emptyData());
  assert.deepEqual(plan.summary, {
    accounts: { inserted: 1, skipped: 0 },
    categories: { inserted: 3, skipped: 0 },
    creditCards: { inserted: 1, skipped: 0 },
    recurring: { inserted: 1, skipped: 0 },
    transactions: { inserted: 4, skipped: 0 },
    aliases: { inserted: 1, skipped: 0 },
    documentsNotRestored: 1,
  });
});

test('restaurar por cima dos mesmos dados não duplica nada e remapeia IDs', () => {
  const existing = sampleData();
  // IDs diferentes no banco atual, mesmo conteúdo.
  existing.accounts[0].id = 'acc-novo';
  existing.categories.forEach((row, index) => { row.id = `cat-nova-${index}`; });
  existing.transactions.forEach((row) => {
    row.account_id = 'acc-novo';
    row.category_id = row.category_id === 'cat-2' ? 'cat-nova-2' : 'cat-nova-1';
  });
  existing.recurring[0].account_id = 'acc-novo';
  existing.recurring[0].category_id = 'cat-nova-1';
  const backup = parseBackup(serializeBackup(createBackup(sampleData(), '2026-12-11T13:00:00.000Z')));
  const plan = planRestore(backup, existing);
  assert.equal(plan.summary.accounts.inserted, 0);
  assert.equal(plan.summary.categories.inserted, 0);
  assert.equal(plan.summary.creditCards.inserted, 0);
  assert.equal(plan.summary.recurring.inserted, 0);
  assert.equal(plan.summary.transactions.inserted, 0);
  assert.equal(plan.summary.transactions.skipped, 4);
  assert.equal(plan.summary.aliases.inserted, 0);
  assert.equal(plan.accountIdMap.get('acc-1'), 'acc-novo');
});

test('dedupe por contagem: repetido de verdade entra só o excedente', () => {
  const existing = emptyData();
  existing.accounts = [{ id: 'acc-1', name: 'Conta corrente', institution: 'Banco X', account_type: 'checking' }];
  existing.categories = [
    { id: 'cat-1', name: 'Energia', kind: 'expense' },
    { id: 'cat-2', name: 'Salário', kind: 'income' },
  ];
  // Já existe UM dos dois cafés idênticos.
  existing.transactions = [
    { id: 'tx-x', account_id: 'acc-1', category_id: 'cat-1', kind: 'expense', description: 'Café', amount_cents: 1200, occurred_on: '2026-12-11', external_key: null },
  ];
  const backup = parseBackup(serializeBackup(createBackup(sampleData(), '2026-12-11T13:00:00.000Z')));
  const plan = planRestore(backup, existing);
  // Entram: salário, energia (external_key) e o segundo café.
  assert.equal(plan.summary.transactions.inserted, 3);
  assert.equal(plan.summary.transactions.skipped, 1);
});

test('CSV de lançamentos: separador ;, vírgula decimal, sinal e escape', () => {
  const data = sampleData();
  data.transactions.push({
    id: 'tx-5', account_id: 'acc-1', category_id: 'cat-1', kind: 'expense',
    description: 'Mercado; "promoção"', amount_cents: 28640, occurred_on: '2026-12-02',
    notes: 'linha1\nlinha2',
  });
  const csv = transactionsToCsv(data.transactions, data.accounts, data.categories);
  assert.ok(csv.startsWith('\uFEFFData;Descrição;Categoria;Conta;Tipo;Valor (R$);Observações'));
  assert.ok(csv.includes('05/12/2026;"Salário de dezembro";"Salário";"Conta corrente";Receita;4200,00;'));
  assert.ok(csv.includes('10/12/2026;"Energia";"Moradia · Energia";"Conta corrente";Despesa;-180,00;'));
  assert.ok(csv.includes('"Mercado; ""promoção"""'));
  assert.ok(csv.includes('-286,40'));
});
