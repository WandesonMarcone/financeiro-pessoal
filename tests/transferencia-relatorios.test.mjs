import assert from 'node:assert/strict';
import test from 'node:test';
import { collapseTransferLegs, planTransfer } from '../src/transferencia.ts';
import { categoryReport } from '../src/relatorios.ts';
import { accountBalance, totalsForMonth } from '../src/finance.ts';
import { createBackup, parseBackup, planRestore, serializeBackup } from '../src/backup.ts';

const legs = () => planTransfer({
  fromAccountId: 'conta-a', toAccountId: 'conta-b',
  fromName: 'Banco A', toName: 'Poupança B',
  amountCents: 50000, date: '2026-12-10', groupId: 'grupo-1',
});
const asRows = () => legs().map((leg) => ({
  kind: 'transfer', date: leg.date, amountCents: leg.amountCents,
  status: 'paid', accountId: leg.accountId, transferLeg: leg.leg,
  transferGroupId: 'grupo-1', categoryId: null, categoryLabel: 'Sem categoria',
}));

test('transferência: duas pernas ligadas, chaves estáveis, descrição padrão origem → destino', () => {
  const [out, into] = legs();
  assert.equal(out.leg, 'out');
  assert.equal(out.accountId, 'conta-a');
  assert.equal(out.counterpartAccountId, 'conta-b');
  assert.equal(out.externalKey, 'transfer:grupo-1:out');
  assert.equal(into.leg, 'in');
  assert.equal(into.accountId, 'conta-b');
  assert.equal(into.counterpartAccountId, 'conta-a');
  assert.equal(into.externalKey, 'transfer:grupo-1:in');
  assert.equal(out.description, 'Transferência Banco A → Poupança B');
  assert.equal(into.amountCents, 50000);
});

test('transferência: origem = destino, valor zero e conta faltando são recusados', () => {
  assert.throws(
    () => planTransfer({ fromAccountId: 'a', toAccountId: 'a', amountCents: 100, date: '2026-12-10', groupId: 'g' }),
    /diferente da conta de origem/,
  );
  assert.throws(
    () => planTransfer({ fromAccountId: 'a', toAccountId: 'b', amountCents: 0, date: '2026-12-10', groupId: 'g' }),
    /maior que zero/,
  );
  assert.throws(
    () => planTransfer({ fromAccountId: '', toAccountId: 'b', amountCents: 100, date: '2026-12-10', groupId: 'g' }),
    /conta de origem/,
  );
  assert.throws(
    () => planTransfer({ fromAccountId: 'a', toAccountId: 'b', amountCents: 100, date: '10/12/2026', groupId: 'g' }),
    /data/,
  );
});

test('transferência: fora dos totais do mês e do relatório, dentro dos dois saldos', () => {
  const rows = [
    ...asRows(),
    { kind: 'expense', date: '2026-12-05', amountCents: 10000, status: 'paid', accountId: 'conta-a', categoryId: 'mercado', categoryLabel: 'Mercado' },
    { kind: 'income', date: '2026-12-05', amountCents: 200000, status: 'paid', accountId: 'conta-a', categoryId: 'salario', categoryLabel: 'Salário' },
  ];
  const totals = totalsForMonth(rows, '2026-12');
  assert.equal(totals.incomeCents, 200000);
  assert.equal(totals.expenseCents, 10000);
  assert.equal(totals.count, 2);

  const report = categoryReport(rows, '2026-12');
  assert.equal(report.expense.totalCents, 10000);
  assert.equal(report.income.totalCents, 200000);

  const saldoA = accountBalance(100000, 'conta-a', rows, '2026-12-14', '2026-12');
  assert.equal(saldoA.currentCents, 100000 + 200000 - 10000 - 50000);
  const saldoB = accountBalance(0, 'conta-b', rows, '2026-12-14', '2026-12');
  assert.equal(saldoB.currentCents, 50000);
  assert.equal(saldoB.monthClosingCents, 50000);
});

test('transferência sem direção (antiga/importada) não move saldo nem entra nos totais', () => {
  const rows = [{ kind: 'transfer', date: '2026-12-10', amountCents: 50000, status: 'paid', accountId: 'conta-a', transferLeg: null }];
  assert.equal(accountBalance(1000, 'conta-a', rows, '2026-12-14', '2026-12').currentCents, 1000);
  assert.equal(totalsForMonth(rows, '2026-12').count, 0);
});

test('lista: par colapsa numa linha só; perna sem irmã continua visível', () => {
  const [out, into] = asRows();
  const despesa = { kind: 'expense', date: '2026-12-05', amountCents: 100, transferGroupId: null, transferLeg: null };
  assert.deepEqual(collapseTransferLegs([out, into, despesa]), [out, despesa]);
  assert.deepEqual(collapseTransferLegs([into, despesa]), [into, despesa]);
});

const reportRows = () => [
  // Dezembro realizado
  { kind: 'expense', date: '2026-12-03', amountCents: 60000, status: 'paid', categoryId: 'mercado', categoryLabel: 'Mercado · Alimentação' },
  { kind: 'expense', date: '2026-12-04', amountCents: 30000, status: 'paid', categoryId: 'moradia', categoryLabel: 'Moradia · Energia' },
  { kind: 'expense', date: '2026-12-05', amountCents: 10000, status: 'paid', categoryId: null, categoryLabel: 'Sem categoria' },
  // Pendente: fora do realizado, separado
  { kind: 'expense', date: '2026-12-20', amountCents: 15000, status: 'pending', categoryId: 'moradia', categoryLabel: 'Moradia · Energia' },
  // Fora de tudo: ignorado, transferência, pagamento de fatura
  { kind: 'expense', date: '2026-12-06', amountCents: 99900, status: 'ignored', categoryId: 'mercado', categoryLabel: 'Mercado · Alimentação' },
  { kind: 'transfer', date: '2026-12-07', amountCents: 50000, status: 'paid', categoryId: null },
  { kind: 'expense', date: '2026-12-08', amountCents: 80000, status: 'paid', categoryId: null, isInvoicePayment: true },
  { kind: 'income', date: '2026-12-01', amountCents: 300000, status: 'paid', categoryId: 'salario', categoryLabel: 'Receitas · Salário' },
  // Novembro realizado (comparação)
  { kind: 'expense', date: '2026-11-03', amountCents: 50000, status: 'paid', categoryId: 'mercado', categoryLabel: 'Mercado · Alimentação' },
  { kind: 'expense', date: '2026-11-04', amountCents: 40000, status: 'paid', categoryId: 'lazer', categoryLabel: 'Lazer' },
  { kind: 'income', date: '2026-11-01', amountCents: 300000, status: 'paid', categoryId: 'salario', categoryLabel: 'Receitas · Salário' },
  // Outro mês não vaza
  { kind: 'expense', date: '2027-01-03', amountCents: 77700, status: 'paid', categoryId: 'mercado', categoryLabel: 'Mercado · Alimentação' },
];

test('relatório: soma, percentual, sem categoria e ordenação por valor', () => {
  const report = categoryReport(reportRows(), '2026-12');
  assert.equal(report.previousMonthKey, '2026-11');
  assert.equal(report.hasData, true);
  assert.equal(report.expense.totalCents, 100000);
  const [mercado, moradia, sem, lazer] = report.expense.lines;
  assert.equal(mercado.label, 'Mercado · Alimentação');
  assert.equal(mercado.totalCents, 60000);
  assert.equal(mercado.percent, 60);
  assert.equal(moradia.percent, 30);
  assert.equal(sem.categoryId, null);
  assert.equal(sem.label, 'Sem categoria');
  assert.equal(sem.totalCents, 10000);
  assert.equal(sem.percent, 10);
  // Categoria só do mês anterior continua visível, zerada no mês.
  assert.equal(lazer.label, 'Lazer');
  assert.equal(lazer.totalCents, 0);
  assert.equal(report.income.totalCents, 300000);
  assert.equal(report.income.lines[0].percent, 100);
});

test('relatório: comparação com mês anterior, anterior zero sem percentual inventado', () => {
  const report = categoryReport(reportRows(), '2026-12');
  const byLabel = new Map(report.expense.lines.map((line) => [line.label, line]));
  const mercado = byLabel.get('Mercado · Alimentação');
  assert.equal(mercado.previousCents, 50000);
  assert.equal(mercado.deltaCents, 10000);
  assert.equal(mercado.deltaPercent, 20);
  const moradia = byLabel.get('Moradia · Energia');
  assert.equal(moradia.previousCents, 0);
  assert.equal(moradia.deltaCents, 30000);
  assert.equal(moradia.deltaPercent, null);
  const lazer = byLabel.get('Lazer');
  assert.equal(lazer.deltaCents, -40000);
  assert.equal(lazer.deltaPercent, -100);
  assert.equal(report.expense.previousTotalCents, 90000);
});

test('relatório: pendente fora do realizado, separado por categoria e no total', () => {
  const report = categoryReport(reportRows(), '2026-12');
  const moradia = report.expense.lines.find((line) => line.label === 'Moradia · Energia');
  assert.equal(moradia.totalCents, 30000);
  assert.equal(moradia.pendingCents, 15000);
  assert.equal(report.expense.pendingCents, 15000);
  // Mês só com pendente: hasData, realizado zero, percentual zero.
  const soPendente = categoryReport(
    [{ kind: 'expense', date: '2026-12-20', amountCents: 15000, status: 'pending', categoryId: 'moradia', categoryLabel: 'Moradia' }],
    '2026-12',
  );
  assert.equal(soPendente.hasData, true);
  assert.equal(soPendente.expense.totalCents, 0);
  assert.equal(soPendente.expense.lines[0].percent, 0);
  assert.equal(soPendente.expense.lines[0].pendingCents, 15000);
});

test('relatório: mês vazio é honesto (sem linhas, sem dados)', () => {
  const report = categoryReport(reportRows(), '2026-10');
  assert.equal(report.hasData, false);
  assert.deepEqual(report.expense.lines, []);
  assert.deepEqual(report.income.lines, []);
  // Virada de ano na comparação: janeiro compara com dezembro anterior.
  assert.equal(categoryReport([], '2027-01').previousMonthKey, '2026-12');
});

test('backup: pernas de transferência viajam com grupo e restaurar de novo não duplica', () => {
  const data = {
    accounts: [
      { id: 'conta-a', name: 'Banco A', account_type: 'checking', opening_balance_cents: 0 },
      { id: 'conta-b', name: 'Poupança B', account_type: 'savings', opening_balance_cents: 0 },
    ],
    categories: [], creditCards: [], recurring: [], aliases: [], documents: [],
    transactions: legs().map((leg) => ({
      id: `tx-${leg.leg}`, account_id: leg.accountId, category_id: null,
      kind: 'transfer', description: leg.description, amount_cents: leg.amountCents,
      occurred_on: leg.date, source: 'manual', external_key: leg.externalKey,
      status: 'paid', transfer_group_id: 'grupo-1', transfer_leg: leg.leg,
      transfer_counterpart_account_id: leg.counterpartAccountId,
    })),
  };
  const backup = parseBackup(serializeBackup(createBackup(data, '2026-12-14T22:00:00Z')));
  // Restaurar sobre o mesmo conteúdo: tudo já existe, nada entra.
  const again = planRestore(backup, data);
  assert.equal(again.summary.transactions.inserted, 0);
  assert.equal(again.summary.transactions.skipped, 2);
  // Restaurar em base vazia: as duas pernas entram com grupo/direção.
  const fresh = planRestore(backup, { accounts: [], categories: [], creditCards: [], recurring: [], transactions: [], aliases: [], documents: [] });
  assert.equal(fresh.summary.transactions.inserted, 2);
  assert.deepEqual(
    fresh.transactionsToInsert.map((row) => [row.transfer_group_id, row.transfer_leg, row.transfer_counterpart_account_id]),
    [['grupo-1', 'out', 'conta-b'], ['grupo-1', 'in', 'conta-a']],
  );
  // Direção inválida no arquivo é recusada na validação.
  const broken = serializeBackup(createBackup({
    ...data,
    transactions: [{ ...data.transactions[0], transfer_leg: 'sideways' }],
  }, '2026-12-14T22:00:00Z'));
  assert.throws(() => parseBackup(broken), /direção de transferência/);
});
