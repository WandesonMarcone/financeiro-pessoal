// Recorrências do Fluxo: calendário, geração planejada e alertas.
// Lógica pura, sem rede e sem relógio escondido: quem chama passa "hoje"
// (data em America/Sao_Paulo). Testado em tests/recorrencias.test.mjs.
//
// Modelo real (flux_recurring_transactions): frequency monthly|yearly,
// day_of_month, next_due_on (âncora = próximo vencimento cadastrado),
// active, conta/categoria. Não há data de início/fim nem cartão: a
// âncora é a primeira ocorrência e recorrência inativa não gera.

export type RecurringLike = {
  id?: string;
  account_id?: string | null;
  category_id?: string | null;
  kind: 'income' | 'expense';
  description: string;
  amount_cents: number;
  frequency?: 'monthly' | 'yearly' | string | null;
  day_of_month?: number | null;
  next_due_on: string;
  variable_amount?: boolean;
  active?: boolean;
  notes?: string | null;
};

export type PlannedOccurrence = {
  recurringId: string;
  description: string;
  kind: 'income' | 'expense';
  amountCents: number;
  accountId: string | null;
  categoryId: string | null;
  /** Vencimento da ocorrência, YYYY-MM-DD. */
  date: string;
  externalKey: string;
  variableAmount: boolean;
};

/** Janela retroativa máxima: ocorrências mais antigas não são geradas. */
export const RETROACTIVE_DAYS = 92;
/** Teto de ocorrências geradas por rodada (todas as recorrências). */
export const MAX_PER_RUN = 200;

const pad2 = (value: number) => String(value).padStart(2, '0');
const key = (year: number, month: number, day: number) =>
  `${year}-${pad2(month)}-${pad2(day)}`;

export function parseDateKey(dateKey: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey ?? '');
  if (!match) return null;
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

const lastDayOfMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Soma dias a uma data YYYY-MM-DD sem depender de fuso. */
export function addDays(dateKey: string, days: number): string {
  const parsed = parseDateKey(dateKey);
  if (!parsed) throw new Error(`Data inválida: ${dateKey}`);
  const date = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return key(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Dias de `from` até `to` (positivo se `to` é depois). */
export function diffDays(from: string, to: string): number {
  const a = parseDateKey(from); const b = parseDateKey(to);
  if (!a || !b) throw new Error('Data inválida.');
  const ms = Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day);
  return Math.round(ms / 86_400_000);
}

/**
 * "Hoje" em America/Sao_Paulo no formato YYYY-MM-DD, independente do
 * fuso do aparelho/servidor (UTC viraria o dia às 21h de Brasília).
 */
export function todayInSaoPaulo(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const occurrenceExternalKey = (recurringId: string, date: string) =>
  `recurring:${recurringId}:${date}`;

/**
 * Datas de ocorrência a partir da âncora (next_due_on), em ordem.
 * A primeira é a própria âncora; as seguintes seguem day_of_month
 * (ou o dia da âncora), com dia 29/30/31 caindo no último dia do mês
 * curto sem pular mês nem duplicar (31/01 -> 28/02 -> 31/03).
 * Anual: mesmo mês/dia; 29/02 vira 28/02 em ano não bissexto.
 * Gera no máximo `limit` datas, parando depois de `until` (inclusive).
 */
export function occurrenceDates(
  recurring: RecurringLike,
  until: string,
  limit = 500,
): string[] {
  const anchor = parseDateKey(recurring.next_due_on);
  if (!anchor || !parseDateKey(until)) return [];
  const dayOfMonth = Math.min(31, Math.max(1, recurring.day_of_month ?? anchor.day));
  const yearly = recurring.frequency === 'yearly';
  const dates: string[] = [];
  for (let step = 0; step < limit; step += 1) {
    let date: string;
    if (step === 0) {
      date = recurring.next_due_on;
    } else if (yearly) {
      const year = anchor.year + step;
      date = key(year, anchor.month, Math.min(dayOfMonth, lastDayOfMonth(year, anchor.month)));
    } else {
      const monthIndex = (anchor.year * 12 + (anchor.month - 1)) + step;
      const year = Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;
      date = key(year, month, Math.min(dayOfMonth, lastDayOfMonth(year, month)));
    }
    if (date > until) break;
    if (!dates.includes(date)) dates.push(date);
  }
  return dates;
}

/**
 * Planeja a geração: ocorrências vencidas e de hoje, dentro da janela
 * retroativa (92 dias — cobre um trimestre sem abrir o app sem inundar
 * o histórico; ocorrências mais antigas que isso não são geradas),
 * excluindo as que já existem (external_key) e recorrências inativas.
 * Teto de MAX_PER_RUN por rodada, das mais antigas para as recentes;
 * o restante entra na próxima rodada.
 */
export function planGeneration(
  recurrings: RecurringLike[],
  existingExternalKeys: ReadonlySet<string>,
  today: string,
): { planned: PlannedOccurrence[]; capped: boolean } {
  const windowStart = addDays(today, -RETROACTIVE_DAYS);
  const all: PlannedOccurrence[] = [];
  for (const recurring of recurrings) {
    if (!recurring.id || recurring.active === false) continue;
    if (!(recurring.amount_cents > 0)) continue;
    for (const date of occurrenceDates(recurring, today)) {
      if (date < windowStart) continue;
      const externalKey = occurrenceExternalKey(recurring.id, date);
      if (existingExternalKeys.has(externalKey)) continue;
      all.push({
        recurringId: recurring.id,
        description: recurring.description,
        kind: recurring.kind,
        amountCents: recurring.amount_cents,
        accountId: recurring.account_id ?? null,
        categoryId: recurring.category_id ?? null,
        date,
        externalKey,
        variableAmount: Boolean(recurring.variable_amount),
      });
    }
  }
  all.sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description));
  return { planned: all.slice(0, MAX_PER_RUN), capped: all.length > MAX_PER_RUN };
}

/**
 * Próximas ocorrências futuras (previsão, sem gerar lançamento):
 * as `count` primeiras datas depois de hoje.
 */
export function nextOccurrences(recurring: RecurringLike, today: string, count = 3): string[] {
  if (recurring.active === false) return [];
  // Horizonte generoso: mensal precisa de poucos meses; anual, de anos.
  const horizon = addDays(today, recurring.frequency === 'yearly' ? 366 * (count + 1) : 40 * (count + 1));
  return occurrenceDates(recurring, horizon, 500)
    .filter(date => date > today)
    .slice(0, count);
}

export type DueRow = {
  date: string;
  kind: 'income' | 'expense';
  amountCents: number;
};

export type DueBuckets<T extends DueRow> = {
  overdue: T[];
  today: T[];
  next7: T[];
  overdueExpenseCents: number;
  todayExpenseCents: number;
  next7ExpenseCents: number;
  totalPending: number;
};

/** Classifica pendentes em atrasados / vence hoje / próximos 7 dias. */
export function classifyDue<T extends DueRow>(rows: T[], today: string): DueBuckets<T> {
  const overdue: T[] = []; const dueToday: T[] = []; const next7: T[] = [];
  const sumExpense = (list: T[]) =>
    list.filter(row => row.kind === 'expense').reduce((sum, row) => sum + row.amountCents, 0);
  for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
    const diff = diffDays(today, row.date);
    if (diff < 0) overdue.push(row);
    else if (diff === 0) dueToday.push(row);
    else if (diff <= 7) next7.push(row);
  }
  return {
    overdue, today: dueToday, next7,
    overdueExpenseCents: sumExpense(overdue),
    todayExpenseCents: sumExpense(dueToday),
    next7ExpenseCents: sumExpense(next7),
    totalPending: overdue.length + dueToday.length + next7.length,
  };
}
