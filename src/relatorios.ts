// Relatórios por categoria do Fluxo. Lógica pura, sem rede e sem
// relógio escondido: quem chama passa as linhas e o mês navegado.
// Testado em tests/transferencia-relatorios.test.mjs.
//
// O que entra: receita/despesa realizada (status paid ou ausente) do
// mês, agrupada por categoria, com % do total do tipo e comparação
// com o mês anterior. O que NÃO entra no realizado:
// - pendente (a vencer): aparece separado e rotulado por categoria;
// - ignorado (ocorrência descartada): fora de tudo;
// - transferência entre contas: não é receita nem despesa;
// - pagamento de fatura: a compra já foi a despesa (anti-dupla).
// "Sem categoria" é linha própria, honesta — nunca some nem é
// empurrada para uma categoria inventada. Comparação sem base
// (mês anterior zerado na categoria) não inventa percentual:
// deltaPercent vem null e a tela diz que é novo/sem base.

import { addMonths, monthKeyFromDateKey } from './finance.ts';

export type ReportRow = {
  kind: 'income' | 'expense' | 'transfer' | string;
  /** YYYY-MM-DD */
  date: string;
  amountCents: number;
  status?: 'paid' | 'pending' | 'ignored' | string | null;
  categoryId?: string | null;
  /** Rótulo pronto (ex.: "Moradia · Energia"); ausente = Sem categoria. */
  categoryLabel?: string | null;
  isInvoicePayment?: boolean | null;
};

export type CategoryReportLine = {
  /** null = Sem categoria. */
  categoryId: string | null;
  label: string;
  /** Realizado no mês. */
  totalCents: number;
  /** % do total realizado do tipo (0–100, uma casa). */
  percent: number;
  count: number;
  /** A vencer no mês nesta categoria, fora do realizado. */
  pendingCents: number;
  /** Realizado na mesma categoria no mês anterior. */
  previousCents: number;
  deltaCents: number;
  /** null quando o mês anterior é zero (sem base para percentual). */
  deltaPercent: number | null;
};

export type CategoryReportSide = {
  lines: CategoryReportLine[];
  totalCents: number;
  pendingCents: number;
  previousTotalCents: number;
};

export type CategoryReport = {
  monthKey: string;
  previousMonthKey: string;
  expense: CategoryReportSide;
  income: CategoryReportSide;
  /** false = mês sem realizado nem pendente para relatar. */
  hasData: boolean;
};

const NO_CATEGORY = '__sem_categoria__';
const round1 = (value: number) => Math.round(value * 10) / 10;

type Bucket = {
  categoryId: string | null;
  label: string;
  totalCents: number;
  count: number;
  pendingCents: number;
  previousCents: number;
};

function buildSide(
  rows: ReportRow[],
  kind: 'income' | 'expense',
  monthKey: string,
  previousMonthKey: string,
): CategoryReportSide {
  const buckets = new Map<string, Bucket>();
  const bucketFor = (row: ReportRow) => {
    const key = row.categoryId ?? NO_CATEGORY;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        categoryId: row.categoryId ?? null,
        label: row.categoryId ? (row.categoryLabel?.trim() || 'Sem categoria') : 'Sem categoria',
        totalCents: 0, count: 0, pendingCents: 0, previousCents: 0,
      };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  for (const row of rows) {
    if (row.kind !== kind) continue;
    if (row.status === 'ignored' || row.isInvoicePayment) continue;
    const rowMonth = monthKeyFromDateKey(row.date);
    if (rowMonth === monthKey) {
      const bucket = bucketFor(row);
      if (row.status === 'pending') bucket.pendingCents += row.amountCents;
      else { bucket.totalCents += row.amountCents; bucket.count += 1; }
    } else if (rowMonth === previousMonthKey && row.status !== 'pending') {
      bucketFor(row).previousCents += row.amountCents;
    }
  }

  const all = [...buckets.values()];
  const totalCents = all.reduce((sum, bucket) => sum + bucket.totalCents, 0);
  const lines: CategoryReportLine[] = all
    .map((bucket) => {
      const deltaCents = bucket.totalCents - bucket.previousCents;
      return {
        categoryId: bucket.categoryId,
        label: bucket.label,
        totalCents: bucket.totalCents,
        percent: totalCents > 0 ? round1((bucket.totalCents / totalCents) * 100) : 0,
        count: bucket.count,
        pendingCents: bucket.pendingCents,
        previousCents: bucket.previousCents,
        deltaCents,
        deltaPercent: bucket.previousCents > 0
          ? round1((deltaCents / bucket.previousCents) * 100)
          : null,
      };
    })
    // Maior gasto/receita primeiro; categoria só do mês anterior (caiu
    // a zero) continua visível no fim, ordenada pelo valor anterior.
    .sort((a, b) => b.totalCents - a.totalCents
      || b.previousCents - a.previousCents
      || a.label.localeCompare(b.label, 'pt-BR'));

  return {
    lines,
    totalCents,
    pendingCents: all.reduce((sum, bucket) => sum + bucket.pendingCents, 0),
    previousTotalCents: all.reduce((sum, bucket) => sum + bucket.previousCents, 0),
  };
}

/** Relatório do mês navegado, com comparação ao mês anterior. */
export function categoryReport(rows: ReportRow[], monthKey: string): CategoryReport {
  const previousMonthKey = addMonths(monthKey, -1);
  const expense = buildSide(rows, 'expense', monthKey, previousMonthKey);
  const income = buildSide(rows, 'income', monthKey, previousMonthKey);
  return {
    monthKey,
    previousMonthKey,
    expense,
    income,
    hasData: expense.totalCents > 0 || income.totalCents > 0
      || expense.pendingCents > 0 || income.pendingCents > 0,
  };
}
