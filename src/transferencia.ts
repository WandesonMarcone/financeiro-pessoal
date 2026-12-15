// Transferência entre contas do Fluxo. Lógica pura, sem rede e sem
// relógio escondido. Testado em tests/transferencia-relatorios.test.mjs.
//
// REGRA DE OURO (igual à do pagamento de fatura): transferência NÃO é
// receita nem despesa. Ela só move saldo de uma conta para outra:
// - fora dos totais do mês (totalsForMonth ignora kind 'transfer');
// - fora dos relatórios por categoria (src/relatorios.ts);
// - dentro do saldo das duas contas: a perna 'out' sai da origem e a
//   perna 'in' entra no destino (ver accountBalance em finance.ts).
//
// Modelo (migration 20261214220000, sem aplicar automaticamente):
// flux_transactions já aceitava kind 'transfer' desde a migration
// inicial, mas não tinha como ligar as duas pernas. A migration
// adiciona transfer_group_id (liga o par), transfer_leg ('out'/'in',
// o sinal no saldo) e transfer_counterpart_account_id (a outra conta,
// para mostrar "origem → destino" sem caçar a perna irmã).
// Sem a migration, o app sonda a coluna e desativa a transferência
// com aviso — nunca grava como despesa/receita disfarçada, porque
// isso inflaria os totais do mês.

export type TransferLeg = 'out' | 'in';

export type PlannedTransferLeg = {
  leg: TransferLeg;
  /** Conta desta perna (origem no 'out', destino no 'in'). */
  accountId: string;
  /** A outra conta da transferência. */
  counterpartAccountId: string;
  description: string;
  amountCents: number;
  /** YYYY-MM-DD */
  date: string;
  /** transfer:<grupo>:out|in — gerar de novo não duplica. */
  externalKey: string;
};

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Planeja as duas pernas de uma transferência. Origem e destino têm
 * de ser contas diferentes, o valor é positivo em centavos e a data é
 * a mesma nas duas pernas (o dinheiro sai e entra no mesmo dia).
 * Descrição vazia vira "Transferência <origem> → <destino>" quando os
 * nomes são conhecidos.
 */
export function planTransfer(input: {
  fromAccountId: string;
  toAccountId: string;
  fromName?: string | null;
  toName?: string | null;
  amountCents: number;
  date: string;
  description?: string | null;
  groupId: string;
}): PlannedTransferLeg[] {
  const { fromAccountId, toAccountId, amountCents, date, groupId } = input;
  if (!fromAccountId) throw new Error('Selecione a conta de origem da transferência.');
  if (!toAccountId) throw new Error('Selecione a conta de destino da transferência.');
  if (fromAccountId === toAccountId) {
    throw new Error('A conta de destino tem de ser diferente da conta de origem.');
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Informe um valor de transferência maior que zero.');
  }
  if (!DATE_KEY.test(date)) throw new Error('Informe a data da transferência.');
  if (!groupId) throw new Error('Grupo da transferência ausente.');
  const fallback = input.fromName && input.toName
    ? `Transferência ${input.fromName} → ${input.toName}`
    : 'Transferência entre contas';
  const description = input.description?.trim() || fallback;
  return [
    {
      leg: 'out', accountId: fromAccountId, counterpartAccountId: toAccountId,
      description, amountCents, date, externalKey: `transfer:${groupId}:out`,
    },
    {
      leg: 'in', accountId: toAccountId, counterpartAccountId: fromAccountId,
      description, amountCents, date, externalKey: `transfer:${groupId}:in`,
    },
  ];
}

export type TransferRowLike = {
  kind: string;
  transferGroupId?: string | null;
  transferLeg?: string | null;
};

/**
 * Para a lista de lançamentos: o par aparece UMA vez (a perna 'out',
 * que sabe origem → destino), não como saída e entrada soltas. Perna
 * 'in' sem a irmã na lista (ex.: transferência antiga/importada sem
 * par) continua visível — nada some da tela.
 */
export function collapseTransferLegs<T extends TransferRowLike>(rows: T[]): T[] {
  const groupsWithOut = new Set(
    rows
      .filter((row) => row.kind === 'transfer' && row.transferLeg === 'out' && row.transferGroupId)
      .map((row) => row.transferGroupId as string),
  );
  return rows.filter(
    (row) => !(row.kind === 'transfer' && row.transferLeg === 'in'
      && row.transferGroupId && groupsWithOut.has(row.transferGroupId)),
  );
}
