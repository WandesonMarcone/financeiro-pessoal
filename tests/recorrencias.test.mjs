import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PER_RUN,
  classifyDue,
  nextOccurrences,
  occurrenceDates,
  planGeneration,
  todayInSaoPaulo,
} from '../src/recorrencias.ts';

const rec = (overrides = {}) => ({
  id: 'rec-1',
  kind: 'expense',
  description: 'Condomínio',
  amount_cents: 85000,
  frequency: 'monthly',
  day_of_month: 10,
  next_due_on: '2026-12-10',
  active: true,
  ...overrides,
});

test('mensal dia 31 cai no último dia do mês curto sem pular nem duplicar', () => {
  const dates = occurrenceDates(
    rec({ day_of_month: 31, next_due_on: '2027-01-31' }),
    '2027-05-31',
  );
  assert.deepEqual(dates, ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
});

test('fevereiro bissexto: dia 29/30/31 viram 29/02 e voltam em março', () => {
  for (const day of [29, 30, 31]) {
    const dates = occurrenceDates(
      rec({ day_of_month: day, next_due_on: `2028-01-${day}` }),
      '2028-03-31',
    );
    assert.deepEqual(dates, [`2028-01-${day}`, '2028-02-29', `2028-03-${day}`]);
  }
});

test('virada de ano mensal e anual 29/02 -> 28/02', () => {
  assert.deepEqual(
    occurrenceDates(rec({ day_of_month: 5, next_due_on: '2026-12-05' }), '2027-02-05'),
    ['2026-12-05', '2027-01-05', '2027-02-05'],
  );
  assert.deepEqual(
    occurrenceDates(
      rec({ frequency: 'yearly', day_of_month: 29, next_due_on: '2028-02-29' }),
      '2032-03-01',
    ),
    ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'],
  );
});

test('geração: vencidas e de hoje entram, futuras não', () => {
  const { planned } = planGeneration([rec()], new Set(), '2027-02-10');
  assert.deepEqual(planned.map(row => row.date), ['2026-12-10', '2027-01-10', '2027-02-10']);
  assert.equal(planned[0].externalKey, 'recurring:rec-1:2026-12-10');
});

test('idempotência: gerar duas vezes não planeja duplicado', () => {
  const first = planGeneration([rec()], new Set(), '2027-01-15').planned;
  const existing = new Set(first.map(row => row.externalKey));
  const second = planGeneration([rec()], existing, '2027-01-15').planned;
  assert.equal(first.length, 2);
  assert.equal(second.length, 0);
});

test('inativa não gera; âncora futura não gera', () => {
  assert.equal(planGeneration([rec({ active: false })], new Set(), '2027-03-01').planned.length, 0);
  assert.equal(planGeneration([rec({ next_due_on: '2027-03-10' })], new Set(), '2027-02-01').planned.length, 0);
});

test('teto retroativo de 92 dias não inunda o histórico', () => {
  // Âncora 1 ano atrás: só os últimos 92 dias são gerados.
  const { planned } = planGeneration(
    [rec({ day_of_month: 10, next_due_on: '2025-12-10' })],
    new Set(),
    '2026-12-11',
  );
  // Janela inclusiva: 92 dias antes de 11/12 é 10/09.
  assert.deepEqual(planned.map(row => row.date), ['2026-09-10', '2026-10-10', '2026-11-10', '2026-12-10']);
});

test('teto por rodada limita e sinaliza capped', () => {
  const many = Array.from({ length: 80 }, (_, index) => rec({
    id: `rec-${index}`,
    description: `Conta ${index}`,
    day_of_month: 1,
    next_due_on: '2026-09-01',
  }));
  const { planned, capped } = planGeneration(many, new Set(), '2026-12-11');
  assert.equal(planned.length, MAX_PER_RUN);
  assert.equal(capped, true);
});

test('próximas ocorrências são previsão futura, sem gerar antecipado', () => {
  assert.deepEqual(nextOccurrences(rec(), '2026-12-11', 3), ['2027-01-10', '2027-02-10', '2027-03-10']);
  assert.deepEqual(nextOccurrences(rec({ next_due_on: '2027-01-10' }), '2026-12-11', 2), ['2027-01-10', '2027-02-10']);
  assert.deepEqual(nextOccurrences(rec({ active: false }), '2026-12-11'), []);
});

test('classificação atrasado / hoje / próximos 7 dias', () => {
  const rows = [
    { date: '2026-12-01', kind: 'expense', amountCents: 10000 },
    { date: '2026-12-11', kind: 'expense', amountCents: 20000 },
    { date: '2026-12-18', kind: 'expense', amountCents: 30000 },
    { date: '2026-12-19', kind: 'expense', amountCents: 40000 },
    { date: '2026-12-05', kind: 'income', amountCents: 500000 },
  ];
  const buckets = classifyDue(rows, '2026-12-11');
  assert.deepEqual(buckets.overdue.map(row => row.date), ['2026-12-01', '2026-12-05']);
  assert.deepEqual(buckets.today.map(row => row.date), ['2026-12-11']);
  assert.deepEqual(buckets.next7.map(row => row.date), ['2026-12-18']);
  assert.equal(buckets.overdueExpenseCents, 10000);
  assert.equal(buckets.todayExpenseCents, 20000);
  assert.equal(buckets.next7ExpenseCents, 30000);
  assert.equal(buckets.totalPending, 4);
});

test('hoje em America/Sao_Paulo não vira com o UTC', () => {
  // 2026-12-12T02:30Z ainda é 2026-12-11 23:30 em Brasília.
  assert.equal(todayInSaoPaulo(new Date('2026-12-12T02:30:00Z')), '2026-12-11');
  assert.equal(todayInSaoPaulo(new Date('2026-12-12T03:30:00Z')), '2026-12-12');
  assert.equal(todayInSaoPaulo(new Date('2026-12-11T15:00:00Z')), '2026-12-11');
});
