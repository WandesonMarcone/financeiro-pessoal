// Funções puras de dinheiro e datas do Fluxo.
// Sem rede, sem Supabase e sem relógio escondido: quem chama passa a data,
// o que permite testar tudo com node:test (tests/finance.test.mjs).

export type TransactionKind = 'income' | 'expense' | 'transfer';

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
  /**
   * Pagamento de fatura de cartão: a compra já foi a despesa (mês da
   * compra/parcela), então o pagamento fica fora dos totais do mês
   * para não contar duas vezes. No saldo da conta ele entra (é a
   * saída que quita a fatura) — ver accountBalance.
   */
  isInvoicePayment?: boolean | null;
  /**
   * Transferência entre contas (kind 'transfer'): a perna 'out' sai
   * da conta de origem e a 'in' entra na de destino. Não é receita
   * nem despesa — fora dos totais do mês e dos relatórios, dentro do
   * saldo das duas contas. Perna sem direção (transferência antiga
   * importada de documento, sem par) não move saldo: não adivinhamos
   * para onde o dinheiro foi.
   */
  transferLeg?: 'out' | 'in' | string | null;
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
    // Pagamento de fatura não é despesa de novo (anti-dupla-contagem).
    if (row.isInvoicePayment) continue;
    // Transferência só move saldo entre contas: não é receita/despesa.
    if (row.kind === 'transfer') continue;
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

/** Soma meses a uma chave YYYY-MM, com virada de ano (2026-12 + 1 = 2027-01). */
export function addMonths(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split('-').map(Number);
  if (!year || !month || month < 1 || month > 12 || !Number.isInteger(delta)) {
    throw new Error(`Mês inválido: ${monthKey}`);
  }
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  return `${nextYear}-${pad2(nextMonth)}`;
}

/** Primeiro e último dia do mês (YYYY-MM-DD), fevereiro incluído. */
export function monthBounds(monthKey: string): { start: string; end: string; days: number } {
  const [year, month] = monthKey.split('-').map(Number);
  if (!year || !month || month < 1 || month > 12) throw new Error(`Mês inválido: ${monthKey}`);
  const days = new Date(year, month, 0).getDate();
  return { start: `${monthKey}-01`, end: `${monthKey}-${pad2(days)}`, days };
}

/**
 * Data sugerida para um novo lançamento no mês navegado:
 * mês atual -> hoje; mês passado -> último dia dele; mês futuro -> dia 1.
 * Assim o lançamento nasce dentro do mês que a pessoa está olhando.
 */
export function suggestedDateForMonth(monthKey: string, todayKey: string): string {
  const todayMonth = monthKeyFromDateKey(todayKey);
  if (monthKey === todayMonth) return todayKey;
  const bounds = monthBounds(monthKey);
  return monthKey < todayMonth ? bounds.end : bounds.start;
}

export type BalanceTransaction = MonthlyTransaction & {
  accountId?: string | null;
};

export type AccountBalance = {
  /** Saldo inicial + receitas pagas − despesas pagas até hoje. */
  currentCents: number;
  /** Pendentes conhecidos (a receber / a vencer), fora do saldo atual. */
  pendingIncomeCents: number;
  pendingExpenseCents: number;
  /** Saldo atual + pendentes. É projeção, não saldo. */
  projectedCents: number;
  /** Fechamento do mês navegado: saldo inicial + pagos até o fim dele. */
  monthClosingCents: number;
};

/**
 * Saldo de uma conta. Só entram lançamentos da conta; ignorados ficam
 * fora de tudo e pendentes nunca entram no saldo atual nem no fechamento.
 * Compra de cartão (sem conta) não mexe em saldo de conta; quem sai
 * da conta é o pagamento da fatura (isInvoicePayment, despesa com
 * conta), que entra aqui normalmente e fica fora dos totais do mês.
 * Transferência entra com o sinal da perna ('out' sai, 'in' entra);
 * perna sem direção não move saldo.
 */
export function accountBalance(
  openingBalanceCents: number,
  accountId: string,
  rows: BalanceTransaction[],
  todayKey: string,
  monthKey: string,
): AccountBalance {
  const monthEnd = monthBounds(monthKey).end;
  let currentCents = openingBalanceCents;
  let monthClosingCents = openingBalanceCents;
  let pendingIncomeCents = 0;
  let pendingExpenseCents = 0;
  for (const row of rows) {
    if (row.accountId !== accountId || row.status === 'ignored') continue;
    const signed = row.kind === 'income'
      ? row.amountCents
      : row.kind === 'expense'
        ? -row.amountCents
        : row.transferLeg === 'in'
          ? row.amountCents
          : row.transferLeg === 'out'
            ? -row.amountCents
            : 0;
    if (row.status === 'pending') {
      if (signed > 0) pendingIncomeCents += signed;
      else if (signed < 0) pendingExpenseCents += -signed;
      continue;
    }
    if (row.date <= todayKey) currentCents += signed;
    if (row.date <= monthEnd) monthClosingCents += signed;
  }
  return {
    currentCents,
    pendingIncomeCents,
    pendingExpenseCents,
    projectedCents: currentCents + pendingIncomeCents - pendingExpenseCents,
    monthClosingCents,
  };
}
