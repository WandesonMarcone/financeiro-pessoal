// Cartão de crédito do Fluxo: fatura por ciclo e compras parceladas.
// Lógica pura, sem rede e sem relógio escondido: quem chama passa "hoje"
// (data em America/Sao_Paulo). Testado em tests/cartao.test.mjs.
//
// REGRA ANTI-DUPLA-CONTAGEM (a regra de ouro desta frente):
// - A COMPRA no cartão é a despesa: entra nos totais do mês da
//   compra/parcela, com a categoria dela, e NÃO mexe no saldo de
//   nenhuma conta (account_id nulo, credit_card_id preenchido).
// - O PAGAMENTO da fatura não é despesa de novo: é a saída da conta
//   que quita a fatura (is_invoice_payment = true). Ele entra no saldo
//   da conta e fica FORA dos totais de receita/despesa do mês
//   (ver totalsForMonth em finance.ts).
//
// Modelo (migration 20261214170000, sem aplicar automaticamente):
// flux_transactions ganha credit_card_id, installment_group_id,
// installment_number/count, invoice_cycle (YYYY-MM do fechamento) e
// is_invoice_payment. Fechamento/vencimento/limite já existiam em
// flux_credit_cards (closing_day/due_day/limit_cents).

import { addMonths } from './finance.ts';

export type CardLike = {
  id?: string;
  name: string;
  limit_cents?: number | null;
  closing_day?: number | null;
  due_day?: number | null;
  active?: boolean;
};

export type CardTransactionLike = {
  id?: string;
  description: string;
  kind: 'income' | 'expense' | 'transfer';
  amountCents: number;
  /** YYYY-MM-DD */
  date: string;
  status?: 'paid' | 'pending' | 'ignored' | string | null;
  accountId?: string | null;
  creditCardId?: string | null;
  /** YYYY-MM do fechamento da fatura; ausente = derivar da data. */
  invoiceCycle?: string | null;
  isInvoicePayment?: boolean | null;
  installmentGroupId?: string | null;
  installmentNumber?: number | null;
  installmentCount?: number | null;
};

const pad2 = (value: number) => String(value).padStart(2, '0');
const dateKey = (year: number, month: number, day: number) =>
  `${year}-${pad2(month)}-${pad2(day)}`;

export const lastDayOfMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

const parseMonth = (monthKey: string) => {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey ?? '');
  if (!match) throw new Error(`Mês inválido: ${monthKey}`);
  return { year: Number(match[1]), month: Number(match[2]) };
};

const parseDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) throw new Error(`Data inválida: ${value}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
};

/** Dia válido (1–31); null/ausente vira null (cartão sem fechamento). */
export function validDay(day: number | null | undefined): number | null {
  return Number.isInteger(day) && (day as number) >= 1 && (day as number) <= 31
    ? (day as number)
    : null;
}

/** Data de fechamento do ciclo (mês curto cai no último dia). */
export function closingDateForCycle(cycle: string, closingDay: number): string {
  const { year, month } = parseMonth(cycle);
  return dateKey(year, month, Math.min(closingDay, lastDayOfMonth(year, month)));
}

/**
 * Vencimento da fatura do ciclo: se o dia de vencimento é menor ou
 * igual ao de fechamento, vence no mês seguinte ao fechamento; senão,
 * no mesmo mês. Mês curto cai no último dia (vencimento dia 31 em
 * fevereiro vira 28/29).
 */
export function dueDateForCycle(cycle: string, closingDay: number, dueDay: number): string {
  const dueCycle = dueDay <= closingDay ? addMonths(cycle, 1) : cycle;
  const { year, month } = parseMonth(dueCycle);
  return dateKey(year, month, Math.min(dueDay, lastDayOfMonth(year, month)));
}

/**
 * Ciclo (mês de fechamento) de uma compra: compra até o dia de
 * fechamento (inclusive) entra na fatura que fecha neste mês; depois
 * do fechamento, cai na fatura seguinte.
 */
export function invoiceCycleForDate(date: string, closingDay: number): string {
  const { year, month, day } = parseDate(date);
  const closing = Math.min(closingDay, lastDayOfMonth(year, month));
  const monthKey = `${year}-${pad2(month)}`;
  return day <= closing ? monthKey : addMonths(monthKey, 1);
}

/**
 * Divide o total em N parcelas em centavos, soma exata: o resto da
 * divisão vai na PRIMEIRA parcela (3x de R$ 100,00 = 33,34 + 33,33 +
 * 33,33).
 */
export function splitInstallments(totalCents: number, count: number): number[] {
  if (!Number.isInteger(totalCents) || totalCents <= 0) {
    throw new Error('Valor total da compra parcelada inválido.');
  }
  if (!Number.isInteger(count) || count < 2 || count > 24) {
    throw new Error('Parcelamento deve ser de 2 a 24 vezes.');
  }
  const base = Math.floor(totalCents / count);
  if (base <= 0) throw new Error('Valor pequeno demais para parcelar em tantas vezes.');
  const remainder = totalCents - base * count;
  return Array.from({ length: count }, (_, index) => (index === 0 ? base + remainder : base));
}

export type PlannedInstallment = {
  number: number;
  count: number;
  description: string;
  amountCents: number;
  /** Data da parcela (mensal a partir da compra, dia preso ao mês curto). */
  date: string;
  invoiceCycle: string;
  externalKey: string;
};

/**
 * Planeja as parcelas de uma compra. Informe o total OU o valor da
 * parcela (nunca os dois). As datas avançam um mês por parcela a
 * partir da compra, mantendo o dia original (31/01 -> 28/02 -> 31/03)
 * e cruzando o ano (dez -> jan). Cada parcela cai no ciclo da fatura
 * da própria data. A external_key estável por grupo+parcela, com a
 * unique (user_id, source, external_key), impede duplicar ao gerar
 * de novo.
 */
export function planInstallments(input: {
  description: string;
  totalCents?: number;
  installmentCents?: number;
  count: number;
  firstDate: string;
  closingDay: number;
  groupId: string;
}): PlannedInstallment[] {
  const { description, count, firstDate, closingDay, groupId } = input;
  if (!description.trim()) throw new Error('Informe a descrição da compra.');
  if (!groupId) throw new Error('Grupo do parcelamento ausente.');
  const hasTotal = input.totalCents != null;
  const hasInstallment = input.installmentCents != null;
  if (hasTotal === hasInstallment) {
    throw new Error('Informe o valor total OU o valor da parcela.');
  }
  const amounts = hasInstallment
    ? splitInstallments((input.installmentCents as number) * count, count)
    : splitInstallments(input.totalCents as number, count);
  const anchor = parseDate(firstDate);
  return amounts.map((amountCents, index) => {
    const monthKey = addMonths(`${anchor.year}-${pad2(anchor.month)}`, index);
    const { year, month } = parseMonth(monthKey);
    const date = dateKey(year, month, Math.min(anchor.day, lastDayOfMonth(year, month)));
    return {
      number: index + 1,
      count,
      description: `${description.trim()} (${index + 1}/${count})`,
      amountCents,
      date,
      invoiceCycle: invoiceCycleForDate(date, closingDay),
      externalKey: `installment:${groupId}:${index + 1}`,
    };
  });
}

export type InvoiceStatus = 'aberta' | 'fechada' | 'parcial' | 'paga';

export type Invoice = {
  cardId: string;
  /** YYYY-MM do fechamento. */
  cycle: string;
  closingDate: string;
  dueDate: string;
  items: CardTransactionLike[];
  payments: CardTransactionLike[];
  /** Compras do ciclo (estorno/receita no cartão abate). */
  totalCents: number;
  paidCents: number;
  remainingCents: number;
  status: InvoiceStatus;
  /** Fechada, com saldo restante e vencimento já passado. */
  overdue: boolean;
};

/**
 * Monta as faturas de um cartão a partir dos lançamentos: agrupa as
 * compras pelo ciclo gravado (ou derivado da data, para compra antiga
 * sem invoice_cycle) e soma os pagamentos daquele ciclo. Ignorados
 * ficam fora. Cartão sem dia de fechamento/vencimento não tem fatura
 * calculável: retorna vazio (a tela pede para configurar).
 */
export function buildInvoices(
  card: CardLike,
  rows: CardTransactionLike[],
  today: string,
): Invoice[] {
  const closingDay = validDay(card.closing_day);
  const dueDay = validDay(card.due_day);
  if (!card.id || closingDay == null || dueDay == null) return [];
  const byCycle = new Map<string, { items: CardTransactionLike[]; payments: CardTransactionLike[] }>();
  const bucket = (cycle: string) => {
    const found = byCycle.get(cycle) ?? { items: [], payments: [] };
    byCycle.set(cycle, found);
    return found;
  };
  for (const row of rows) {
    if (row.creditCardId !== card.id || row.status === 'ignored') continue;
    // Transferência entre contas nunca é item nem pagamento de fatura.
    if (row.kind === 'transfer') continue;
    const cycle = row.invoiceCycle || invoiceCycleForDate(row.date, closingDay);
    if (row.isInvoicePayment) bucket(cycle).payments.push(row);
    else bucket(cycle).items.push(row);
  }
  return [...byCycle.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cycle, { items, payments }]) => {
      const totalCents = items.reduce(
        (sum, row) => sum + (row.kind === 'income' ? -row.amountCents : row.amountCents),
        0,
      );
      const paidCents = payments.reduce((sum, row) => sum + row.amountCents, 0);
      const remainingCents = totalCents - paidCents;
      const closingDate = closingDateForCycle(cycle, closingDay);
      const dueDate = dueDateForCycle(cycle, closingDay, dueDay);
      const status: InvoiceStatus = remainingCents <= 0 && totalCents > 0
        ? 'paga'
        : paidCents > 0
          ? 'parcial'
          : today <= closingDate
            ? 'aberta'
            : 'fechada';
      return {
        cardId: card.id as string,
        cycle,
        closingDate,
        dueDate,
        items: [...items].sort((a, b) => a.date.localeCompare(b.date)),
        payments: [...payments].sort((a, b) => a.date.localeCompare(b.date)),
        totalCents,
        paidCents,
        remainingCents,
        status,
        overdue: remainingCents > 0 && today > closingDate && dueDate < today,
      };
    })
    .filter((invoice) => invoice.items.length > 0 || invoice.payments.length > 0);
}

/**
 * Uso do limite: soma o que ainda falta pagar de todas as faturas
 * (aberta, fechada e parcelas futuras comprometem o limite).
 */
export function cardUsageCents(card: CardLike, rows: CardTransactionLike[], today: string): number {
  return buildInvoices(card, rows, today)
    .reduce((sum, invoice) => sum + Math.max(0, invoice.remainingCents), 0);
}

export type InvoiceDue = {
  cardId: string;
  cardName: string;
  cycle: string;
  /** Vencimento da fatura (para classifyDue). */
  date: string;
  kind: 'expense';
  amountCents: number;
  overdue: boolean;
};

/**
 * Faturas fechadas (ou parciais) com saldo restante, no formato dos
 * Vencimentos: vencida/atrasada e a vencer entram no mesmo bloco e
 * contador das recorrências. Fatura ainda aberta não entra — o total
 * dela ainda muda. Sem conta vinculada ao cartão, a fatura é um
 * compromisso separado: NÃO entra na projeção de nenhuma conta (não
 * inventamos de qual conta ela sai); só sai do saldo quando o
 * pagamento for registrado escolhendo a conta.
 */
export function invoiceDues(
  cards: CardLike[],
  rows: CardTransactionLike[],
  today: string,
): InvoiceDue[] {
  const dues: InvoiceDue[] = [];
  for (const card of cards) {
    for (const invoice of buildInvoices(card, rows, today)) {
      if (invoice.remainingCents <= 0 || today <= invoice.closingDate) continue;
      dues.push({
        cardId: invoice.cardId,
        cardName: card.name,
        cycle: invoice.cycle,
        date: invoice.dueDate,
        kind: 'expense',
        amountCents: invoice.remainingCents,
        overdue: invoice.overdue,
      });
    }
  }
  return dues.sort((a, b) => a.date.localeCompare(b.date));
}

/** Ciclo da fatura aberta hoje (para a navegação de faturas). */
export function currentCycle(card: CardLike, today: string): string | null {
  const closingDay = validDay(card.closing_day);
  return closingDay == null ? null : invoiceCycleForDate(today, closingDay);
}
