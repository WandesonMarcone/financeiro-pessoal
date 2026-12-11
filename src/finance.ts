// Funções puras de dinheiro e datas do Fluxo.
// Sem rede, sem Supabase e sem relógio escondido: quem chama passa a data,
// o que permite testar tudo com node:test (tests/finance.test.mjs).

export type TransactionKind = 'income' | 'expense';

export type MonthlyTransaction = {
  kind: TransactionKind;
  /** Data no formato YYYY-MM-DD (data local, sem hora). */
  date: string;
  amountCents: number;
  /**
   * paid = realizado; pending = a vencer (ocorrência de recorrência
   * ainda não paga); ignored = ocorrência descartada pelo dono.
   * Ausente (banco anterior à migration de status) conta como paid.
   */
  status?: 'paid' | 'pending' | 'ignored' | string | null;
};

export type MonthlyTotals = {
  /** Realizado (status paid ou ausente). */
  incomeCents: number;
  expenseCents: number;
  balanceCents: number;
  count: number;
  /** A vencer no mês (status pending), fora do realizado. */
  pendingIncomeCents: number;
  pendingExpenseCents: number;
  pendingCount: number;
};

/** Converte um valor em reais (ex.: 19.99) para centavos inteiros (1999). */
export function toCents(reais: number): number {
  if (!Number.isFinite(reais)) throw new Error('Valor monetário inválido.');
  // O epsilon corrige casos como 2.675 * 100 = 267.49999999999997.
  return Math.round((reais + Number.EPSILON) * 100);
}

/** Converte centavos inteiros para reais. */
export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) throw new Error('Valor em centavos inválido.');
  return cents / 100;
}

/** Formata centavos como moeda brasileira: 123456 -> "R$ 1.234,56". */
export function formatMoneyCents(cents: number): string {
  return fromCents(cents).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

const pad2 = (value: number) => String(value).padStart(2, '0');

/**
 * Data local no formato YYYY-MM-DD.
 * Usa os componentes locais da data (não toISOString, que é UTC e pode
 * virar o dia anterior/seguinte dependendo do fuso).
 */
export function localDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Mês local no formato YYYY-MM. */
export function currentMonthKey(date: Date = new Date()): string {
  return localDateKey(date).slice(0, 7);
}

/** Extrai a chave de mês (YYYY-MM) de uma data YYYY-MM-DD. */
export function monthKeyFromDateKey(dateKey: string): string {
  return dateKey.slice(0, 7);
}

/** Rótulo do mês em pt-BR a partir da chave YYYY-MM. */
export function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  if (!year || !month || month < 1 || month > 12) throw new Error(`Mês inválido: ${monthKey}`);
  // Dia 1 ao meio-dia local: nunca cruza para o mês vizinho por fuso.
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' })
    .format(new Date(year, month - 1, 1, 12));
}

/** Formata YYYY-MM-DD como DD/MM/YYYY, sem passar por Date/fuso. */
export function formatDateKey(dateKey: string): string {
  const [year, month, day] = dateKey.split('-');
  if (!year || !month || !day) return dateKey;
  return `${day}/${month}/${year}`;
}

/** Soma receitas e despesas (em centavos) apenas do mês informado. */
export function totalsForMonth(rows: MonthlyTransaction[], monthKey: string): MonthlyTotals {
  let incomeCents = 0;
  let expenseCents = 0;
  let count = 0;
  let pendingIncomeCents = 0;
  let pendingExpenseCents = 0;
  let pendingCount = 0;
  for (const row of rows) {
    if (monthKeyFromDateKey(row.date) !== monthKey) continue;
    if (row.status === 'ignored') continue;
    if (row.status === 'pending') {
      pendingCount += 1;
      if (row.kind === 'income') pendingIncomeCents += row.amountCents;
      else pendingExpenseCents += row.amountCents;
      continue;
    }
    count += 1;
    if (row.kind === 'income') incomeCents += row.amountCents;
    else expenseCents += row.amountCents;
  }
  return {
    incomeCents, expenseCents, balanceCents: incomeCents - expenseCents, count,
    pendingIncomeCents, pendingExpenseCents, pendingCount,
  };
}
