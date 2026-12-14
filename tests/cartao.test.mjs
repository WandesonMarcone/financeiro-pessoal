import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInvoices,
  cardUsageCents,
  closingDateForCycle,
  dueDateForCycle,
  invoiceCycleForDate,
  invoiceDues,
  planInstallments,
  splitInstallments,
} from '../src/cartao.ts';
import { accountBalance, totalsForMonth } from '../src/finance.ts';
import { createBackup, parseBackup, planRestore, serializeBackup } from '../src/backup.ts';

const card = { id: 'card-1', name: 'Cartão principal', limit_cents: 500000, closing_day: 10, due_day: 17 };
const compra = (over = {}) => ({
  id: over.id ?? 'tx-1', description: 'Compra', kind: 'expense', amountCents: 10000,
  date: '2026-12-05', status: 'paid', accountId: null, creditCardId: 'card-1',
  invoiceCycle: null, isInvoicePayment: false, ...over,
});

test('ciclo: compra no dia do fechamento entra nesta fatura, no dia seguinte na próxima', () => {
  assert.equal(invoiceCycleForDate('2026-12-10', 10), '2026-12');
  assert.equal(invoiceCycleForDate('2026-12-11', 10), '2027-01');
  assert.equal(invoiceCycleForDate('2026-12-01', 10), '2026-12');
  // Fechamento dia 31 em fevereiro: fecha no último dia.
  assert.equal(closingDateForCycle('2027-02', 31), '2027-02-28');
  assert.equal(invoiceCycleForDate('2027-02-28', 31), '2027-02');
  assert.equal(invoiceCycleForDate('2027-03-01', 31), '2027-03');
});

test('vencimento: depois do fechamento vence no mês; antes, no mês seguinte; mês curto prende', () => {
  assert.equal(dueDateForCycle('2026-12', 10, 17), '2026-12-17');
  assert.equal(dueDateForCycle('2026-12', 25, 5), '2027-01-05');
  assert.equal(dueDateForCycle('2026-12', 10, 10), '2027-01-10');
  assert.equal(dueDateForCycle('2027-01', 10, 31), '2027-01-31');
  assert.equal(dueDateForCycle('2027-02', 10, 31), '2027-02-28');
  assert.equal(dueDateForCycle('2028-02', 10, 31), '2028-02-29');
});

test('parcelas: 3x de R$ 100,00 com resto na primeira e soma exata', () => {
  assert.deepEqual(splitInstallments(10000, 3), [3334, 3333, 3333]);
  assert.deepEqual(splitInstallments(9999, 3), [3333, 3333, 3333]);
  assert.throws(() => splitInstallments(10000, 1));
  assert.throws(() => splitInstallments(10000, 25));
  assert.throws(() => splitInstallments(10, 24));
});

test('parcelas por valor da parcela: total é parcela x N, todas iguais', () => {
  const rows = planInstallments({
    description: 'Geladeira', installmentCents: 25000, count: 4,
    firstDate: '2026-12-05', closingDay: 10, groupId: 'grupo-1',
  });
  assert.deepEqual(rows.map((row) => row.amountCents), [25000, 25000, 25000, 25000]);
  assert.equal(rows[0].description, 'Geladeira (1/4)');
  assert.equal(rows[3].externalKey, 'installment:grupo-1:4');
  assert.throws(() => planInstallments({
    description: 'X', totalCents: 100, installmentCents: 50, count: 2,
    firstDate: '2026-12-05', closingDay: 10, groupId: 'g',
  }));
});

test('parcelas cruzam dez->jan, prendem dia 31 no mês curto e caem no ciclo certo', () => {
  const rows = planInstallments({
    description: 'TV', totalCents: 30000, count: 3,
    firstDate: '2026-12-31', closingDay: 10, groupId: 'grupo-2',
  });
  assert.deepEqual(rows.map((row) => row.date), ['2026-12-31', '2027-01-31', '2027-02-28']);
  // Dia 31 é depois do fechamento (10): cada parcela fecha no mês seguinte.
  assert.deepEqual(rows.map((row) => row.invoiceCycle), ['2027-01', '2027-02', '2027-03']);
  const virada = planInstallments({
    description: 'Sofá', totalCents: 20000, count: 2,
    firstDate: '2026-12-05', closingDay: 10, groupId: 'grupo-3',
  });
  assert.deepEqual(virada.map((row) => row.date), ['2026-12-05', '2027-01-05']);
  assert.deepEqual(virada.map((row) => row.invoiceCycle), ['2026-12', '2027-01']);
});

test('fatura aberta, fechada, parcial e paga; vencida sinalizada', () => {
  const rows = [compra(), compra({ id: 'tx-2', amountCents: 5000, date: '2026-12-09' })];
  const aberta = buildInvoices(card, rows, '2026-12-09')[0];
  assert.equal(aberta.status, 'aberta');
  assert.equal(aberta.totalCents, 15000);
  assert.equal(aberta.dueDate, '2026-12-17');
  const fechada = buildInvoices(card, rows, '2026-12-11')[0];
  assert.equal(fechada.status, 'fechada');
  assert.equal(fechada.overdue, false);
  const vencida = buildInvoices(card, rows, '2026-12-18')[0];
  assert.equal(vencida.overdue, true);

  const parcial = buildInvoices(card, [...rows, compra({
    id: 'pay-1', description: 'Pagamento fatura', amountCents: 6000,
    date: '2026-12-15', accountId: 'conta-1', invoiceCycle: '2026-12', isInvoicePayment: true,
  })], '2026-12-16')[0];
  assert.equal(parcial.status, 'parcial');
  assert.equal(parcial.paidCents, 6000);
  assert.equal(parcial.remainingCents, 9000);

  const paga = buildInvoices(card, [...rows, compra({
    id: 'pay-2', description: 'Pagamento fatura', amountCents: 15000,
    date: '2026-12-15', accountId: 'conta-1', invoiceCycle: '2026-12', isInvoicePayment: true,
  })], '2026-12-20')[0];
  assert.equal(paga.status, 'paga');
  assert.equal(paga.remainingCents, 0);
  assert.equal(paga.overdue, false);
});

test('anti-dupla-contagem: compra conta no mês, pagamento fora dos totais e dentro do saldo', () => {
  const rows = [
    { kind: 'expense', date: '2026-12-05', amountCents: 15000, status: 'paid', accountId: null },
    { kind: 'expense', date: '2026-12-17', amountCents: 15000, status: 'paid', accountId: 'conta-1', isInvoicePayment: true },
  ];
  const totals = totalsForMonth(rows, '2026-12');
  assert.equal(totals.expenseCents, 15000);
  assert.equal(totals.count, 1);
  const balance = accountBalance(100000, 'conta-1', rows, '2026-12-20', '2026-12');
  assert.equal(balance.currentCents, 85000);
});

test('uso do limite soma faturas não pagas e parcelas futuras; dues só de fatura fechada', () => {
  const rows = [
    compra(),
    compra({ id: 'tx-futura', amountCents: 20000, date: '2027-01-05', invoiceCycle: '2027-01' }),
    compra({ id: 'pay-1', amountCents: 4000, date: '2026-12-12', accountId: 'conta-1', invoiceCycle: '2026-12', isInvoicePayment: true }),
  ];
  assert.equal(cardUsageCents(card, rows, '2026-12-12'), 6000 + 20000);
  const dues = invoiceDues([card], rows, '2026-12-12');
  assert.equal(dues.length, 1);
  assert.equal(dues[0].amountCents, 6000);
  assert.equal(dues[0].date, '2026-12-17');
  // Antes do fechamento a fatura aberta não vira vencimento.
  assert.equal(invoiceDues([card], [compra()], '2026-12-09').length, 0);
  // Cartão sem fechamento/vencimento não calcula fatura.
  assert.equal(buildInvoices({ id: 'c', name: 'Sem dias' }, rows, '2026-12-12').length, 0);
});

test('backup: parcelas e pagamento viajam e restaurar de novo não duplica', () => {
  const data = {
    accounts: [{ id: 'conta-1', name: 'Conta', account_type: 'checking' }],
    categories: [],
    creditCards: [{ id: 'card-1', name: 'Cartão principal', limit_cents: 500000, closing_day: 10, due_day: 17 }],
    recurring: [],
    transactions: [
      { id: 't1', account_id: null, credit_card_id: 'card-1', kind: 'expense', description: 'TV (1/2)', amount_cents: 10000, occurred_on: '2026-12-05', source: 'manual', external_key: 'installment:grupo-9:1', installment_group_id: 'grupo-9', installment_number: 1, installment_count: 2, invoice_cycle: '2026-12' },
      { id: 't2', account_id: null, credit_card_id: 'card-1', kind: 'expense', description: 'TV (2/2)', amount_cents: 10000, occurred_on: '2027-01-05', source: 'manual', external_key: 'installment:grupo-9:2', installment_group_id: 'grupo-9', installment_number: 2, installment_count: 2, invoice_cycle: '2027-01' },
      { id: 't3', account_id: 'conta-1', credit_card_id: 'card-1', kind: 'expense', description: 'Pagamento fatura Cartão principal 2026-12', amount_cents: 10000, occurred_on: '2026-12-17', source: 'manual', external_key: 'invoice-payment:abc', invoice_cycle: '2026-12', is_invoice_payment: true },
    ],
    aliases: [],
    documents: [],
  };
  const backup = parseBackup(serializeBackup(createBackup(data, '2026-12-14T00:00:00Z')));
  assert.equal(backup.data.transactions[0].installment_number, 1);
  assert.equal(backup.data.transactions[2].is_invoice_payment, true);
  // Restaurar sobre os mesmos dados: tudo já existe.
  const again = planRestore(backup, data);
  assert.equal(again.summary.transactions.inserted, 0);
  assert.equal(again.summary.transactions.skipped, 3);
  assert.equal(again.creditCardIdMap.get('card-1'), 'card-1');
  // Restaurar em base vazia: tudo entra.
  const fresh = planRestore(backup, { accounts: [], categories: [], creditCards: [], recurring: [], transactions: [], aliases: [], documents: [] });
  assert.equal(fresh.summary.transactions.inserted, 3);
  // Backup antigo, sem campos de cartão, continua válido.
  const old = parseBackup(serializeBackup(createBackup({
    ...data,
    transactions: [{ id: 'x', account_id: 'conta-1', kind: 'expense', description: 'Mercado', amount_cents: 5000, occurred_on: '2026-12-01' }],
  }, '2026-12-14T00:00:00Z')));
  assert.equal(old.data.transactions.length, 1);
});
