import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountBalance,
  addMonths,
  currentMonthKey,
  formatDateKey,
  formatMoneyCents,
  fromCents,
  localDateKey,
  monthKeyFromDateKey,
  monthBounds,
  monthLabel,
  suggestedDateForMonth,
  toCents,
  totalsForMonth,
} from '../src/finance.ts';

test('toCents converte reais para centavos inteiros', () => {
  assert.equal(toCents(0), 0);
  assert.equal(toCents(19.99), 1999);
  assert.equal(toCents(286.4), 28640);
  assert.equal(toCents(4200), 420000);
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.throws(() => toCents(Number.NaN));
});

test('fromCents e formatMoneyCents voltam para reais formatados', () => {
  assert.equal(fromCents(1999), 19.99);
  assert.equal(fromCents(-500), -5);
  assert.match(formatMoneyCents(123456), /R\$\s?1\.234,56/);
  assert.match(formatMoneyCents(0), /R\$\s?0,00/);
});

test('localDateKey usa a data local, sem virar o dia por fuso', () => {
  assert.equal(localDateKey(new Date(2026, 11, 11, 23, 59)), '2026-12-11');
  assert.equal(localDateKey(new Date(2027, 0, 1, 0, 1)), '2027-01-01');
  assert.equal(localDateKey(new Date(2026, 1, 3, 12)), '2026-02-03');
});

test('chave e rótulo do mês atual', () => {
  assert.equal(currentMonthKey(new Date(2026, 11, 31, 23)), '2026-12');
  assert.equal(currentMonthKey(new Date(2027, 0, 1, 1)), '2027-01');
  assert.equal(monthKeyFromDateKey('2027-01-15'), '2027-01');
  assert.equal(monthLabel('2026-12'), 'dezembro de 2026');
  assert.equal(monthLabel('2027-01'), 'janeiro de 2027');
  assert.throws(() => monthLabel('2027-13'));
});

test('formatDateKey não depende de fuso', () => {
  assert.equal(formatDateKey('2026-12-02'), '02/12/2026');
  assert.equal(formatDateKey('2027-01-31'), '31/01/2027');
});

test('totalsForMonth soma só o mês pedido, em centavos', () => {
  const rows = [
    { kind: 'income', date: '2026-12-01', amountCents: 420000 },
    { kind: 'expense', date: '2026-12-02', amountCents: 28640 },
    { kind: 'expense', date: '2026-12-31', amountCents: 10000 },
    { kind: 'income', date: '2026-11-30', amountCents: 99900 },
    { kind: 'expense', date: '2027-01-01', amountCents: 5000 },
  ];
  assert.deepEqual(totalsForMonth(rows, '2026-12'), {
    incomeCents: 420000,
    expenseCents: 38640,
    balanceCents: 381360,
    count: 3,
    pendingIncomeCents: 0,
    pendingExpenseCents: 0,
    pendingCount: 0,
  });
  assert.deepEqual(totalsForMonth(rows, '2027-02'), {
    incomeCents: 0,
    expenseCents: 0,
    balanceCents: 0,
    count: 0,
    pendingIncomeCents: 0,
    pendingExpenseCents: 0,
    pendingCount: 0,
  });
  assert.deepEqual(totalsForMonth([], '2026-12'), {
    incomeCents: 0,
    expenseCents: 0,
    balanceCents: 0,
    count: 0,
    pendingIncomeCents: 0,
    pendingExpenseCents: 0,
    pendingCount: 0,
  });
});

test('totalsForMonth separa realizado de a vencer e ignora descartados', () => {
  const rows = [
    { kind: 'income', date: '2026-12-05', amountCents: 420000, status: 'paid' },
    { kind: 'expense', date: '2026-12-10', amountCents: 150000, status: 'pending' },
    { kind: 'income', date: '2026-12-20', amountCents: 50000, status: 'pending' },
    { kind: 'expense', date: '2026-12-15', amountCents: 99900, status: 'ignored' },
    // Sem status (banco anterior à migration): conta como realizado.
    { kind: 'expense', date: '2026-12-02', amountCents: 28640 },
  ];
  assert.deepEqual(totalsForMonth(rows, '2026-12'), {
    incomeCents: 420000,
    expenseCents: 28640,
    balanceCents: 391360,
    count: 2,
    pendingIncomeCents: 50000,
    pendingExpenseCents: 150000,
    pendingCount: 2,
  });
});

test('addMonths atravessa a virada de ano nos dois sentidos', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -1), '2026-12');
  assert.equal(addMonths('2026-06', 12), '2027-06');
  assert.equal(addMonths('2026-06', -12), '2025-06');
  assert.equal(addMonths('2026-12', 0), '2026-12');
});

test('monthBounds fecha fevereiro certo, bissexto ou não', () => {
  assert.deepEqual(monthBounds('2026-02'), { start: '2026-02-01', end: '2026-02-28', days: 28 });
  assert.deepEqual(monthBounds('2028-02'), { start: '2028-02-01', end: '2028-02-29', days: 29 });
  assert.equal(monthBounds('2026-12').end, '2026-12-31');
});

test('data sugerida nasce dentro do mês navegado', () => {
  assert.equal(suggestedDateForMonth('2026-12', '2026-12-11'), '2026-12-11');
  assert.equal(suggestedDateForMonth('2026-11', '2026-12-11'), '2026-11-30');
  assert.equal(suggestedDateForMonth('2027-01', '2026-12-11'), '2027-01-01');
});

const balanceRows = [
  { accountId: 'a1', kind: 'income', date: '2026-11-05', amountCents: 500000, status: 'paid' },
  { accountId: 'a1', kind: 'expense', date: '2026-12-10', amountCents: 120000, status: 'paid' },
  { accountId: 'a1', kind: 'expense', date: '2026-12-20', amountCents: 30000, status: 'paid' }, // pago futuro
  { accountId: 'a1', kind: 'income', date: '2026-12-15', amountCents: 80000, status: 'pending' },
  { accountId: 'a1', kind: 'expense', date: '2026-12-12', amountCents: 45000, status: 'pending' },
  { accountId: 'a1', kind: 'expense', date: '2026-12-01', amountCents: 99900, status: 'ignored' },
  { accountId: 'a2', kind: 'income', date: '2026-12-01', amountCents: 77700, status: 'paid' },
  { accountId: null, kind: 'expense', date: '2026-12-03', amountCents: 55500, status: 'paid' }, // cartão/sem conta
];

test('saldo atual: inicial + pagos até hoje, pendente e ignorado fora', () => {
  const balance = accountBalance(100000, 'a1', balanceRows, '2026-12-11', '2026-12');
  assert.equal(balance.currentCents, 100000 + 500000 - 120000);
  assert.equal(balance.pendingIncomeCents, 80000);
  assert.equal(balance.pendingExpenseCents, 45000);
  assert.equal(balance.projectedCents, balance.currentCents + 80000 - 45000);
});

test('fechamento do mês navegado inclui pagos até o fim dele, sem pendentes', () => {
  const dez = accountBalance(100000, 'a1', balanceRows, '2026-12-11', '2026-12');
  assert.equal(dez.monthClosingCents, 100000 + 500000 - 120000 - 30000);
  const nov = accountBalance(100000, 'a1', balanceRows, '2026-12-11', '2026-11');
  assert.equal(nov.monthClosingCents, 100000 + 500000);
});

test('saldo inicial negativo e conta sem lançamentos', () => {
  const balance = accountBalance(-25050, 'a1', [], '2026-12-11', '2026-12');
  assert.equal(balance.currentCents, -25050);
  assert.equal(balance.projectedCents, -25050);
  assert.equal(balance.monthClosingCents, -25050);
});
