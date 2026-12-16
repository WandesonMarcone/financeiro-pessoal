// Backup e restauração do Fluxo: lógica pura, sem rede e sem Supabase.
// Quem chama (fluxData.ts) busca/grava no banco; aqui só serializa, valida,
// planeja a mesclagem sem duplicar e gera o CSV. Testado em
// tests/backup.test.mjs com node:test.

import { normalizeAlias } from './aliases.ts';

export const BACKUP_FORMAT = 'fluxo-backup';
export const BACKUP_VERSION = 1;

export type BackupAccount = {
  id?: string; name: string; institution?: string | null; pix_key?: string | null;
  account_type?: string | null; opening_balance_cents?: number; active?: boolean;
};
export type BackupCategory = {
  id?: string; name: string; kind: 'income' | 'expense'; parent_id?: string | null;
  slug?: string | null; color?: string | null; is_system?: boolean; sort_order?: number;
  // Categoria arquivada (migration 20261215210000). Backup antigo não
  // tem o campo e continua restaurável (entra ativa).
  archived_at?: string | null;
};
export type BackupCreditCard = {
  id?: string; name: string; institution?: string | null; last_four?: string | null;
  limit_cents?: number; closing_day?: number | null; due_day?: number | null; active?: boolean;
};
export type BackupRecurring = {
  id?: string; account_id?: string | null; category_id?: string | null;
  kind: 'income' | 'expense'; description: string; amount_cents: number;
  frequency?: string | null; day_of_month?: number | null; next_due_on: string;
  variable_amount?: boolean; active?: boolean; notes?: string | null;
};
export type BackupTransaction = {
  id?: string; account_id?: string | null; category_id?: string | null;
  kind: 'income' | 'expense' | 'transfer'; description: string; amount_cents: number;
  occurred_on: string; source?: string | null; external_key?: string | null; notes?: string | null;
  status?: string | null;
  // Cartão/fatura/parcelas (migration 20261214170000). Backup antigo
  // não tem estes campos e continua restaurável.
  credit_card_id?: string | null;
  installment_group_id?: string | null;
  installment_number?: number | null;
  installment_count?: number | null;
  invoice_cycle?: string | null;
  is_invoice_payment?: boolean | null;
  // Transferência entre contas (migration 20261214220000): as duas
  // pernas viajam com o grupo; restaurar de novo não duplica
  // (external_key transfer:<grupo>:out|in). Backup antigo não tem
  // estes campos e continua restaurável.
  transfer_group_id?: string | null;
  transfer_leg?: string | null;
  transfer_counterpart_account_id?: string | null;
};
export type BackupAlias = {
  id?: string; raw_description: string; alias: string;
};
/** Metadados do documento. O arquivo binário NÃO entra no backup. */
export type BackupDocument = Record<string, unknown> & { id?: string; file_name?: string };

export type BackupData = {
  accounts: BackupAccount[];
  categories: BackupCategory[];
  creditCards: BackupCreditCard[];
  recurring: BackupRecurring[];
  transactions: BackupTransaction[];
  aliases: BackupAlias[];
  documents: BackupDocument[];
};

export type FluxoBackup = {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exported_at: string;
  /** Documentos entram só como metadados; os arquivos não são copiados. */
  documents: 'metadata-only';
  data: BackupData;
};

const stripUser = <T extends Record<string, unknown>>(row: T): T => {
  const { user_id: _userId, ...rest } = row as Record<string, unknown>;
  return rest as T;
};

/**
 * Monta o objeto de backup a partir das linhas do banco.
 * Remove user_id de tudo e, dos documentos, também storage_path e os IDs
 * do Drive (apontam para o espaço do usuário atual e não servem numa
 * restauração; o arquivo em si não é copiado).
 */
export function createBackup(data: BackupData, exportedAt: string): FluxoBackup {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: exportedAt,
    documents: 'metadata-only',
    data: {
      accounts: data.accounts.map((row) => stripUser({ ...row })),
      categories: data.categories.map((row) => stripUser({ ...row })),
      creditCards: data.creditCards.map((row) => stripUser({ ...row })),
      recurring: data.recurring.map((row) => stripUser({ ...row })),
      transactions: data.transactions.map((row) => stripUser({ ...row })),
      aliases: data.aliases.map((row) => stripUser({ ...row })),
      documents: data.documents.map((row) => {
        // Conexões/tokens de e-mail NUNCA entram no backup; do documento
        // vindo de e-mail ficam só os metadados (sem ids da caixa postal).
        const { storage_path: _path, drive_file_id: _drive, drive_folder_id: _folder,
          annual_sheet_id: _sheet, email_connection_id: _emailConnection,
          email_message_id: _emailMessage, email_attachment_id: _emailAttachment,
          ...rest } = stripUser({ ...row }) as Record<string, unknown>;
        return rest as BackupDocument;
      }),
    },
  };
}

export function serializeBackup(backup: FluxoBackup): string {
  return `${JSON.stringify(backup, null, 2)}\n`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function rowsOf(data: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = data[key];
  if (!Array.isArray(value) || value.some((row) => !isRecord(row))) {
    throw new Error(`Backup inválido: a lista "${key}" está ausente ou corrompida.`);
  }
  return value as Record<string, unknown>[];
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Lê e valida um backup do Fluxo. Lança erro em pt-BR se algo não conferir. */
export function parseBackup(text: string): FluxoBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Arquivo inválido: não é um JSON legível.');
  }
  if (!isRecord(parsed) || parsed.format !== BACKUP_FORMAT) {
    throw new Error('Arquivo inválido: não é um backup do Fluxo.');
  }
  if (parsed.version !== BACKUP_VERSION) {
    throw new Error(
      `Versão de backup não suportada (${String(parsed.version)}). ` +
      `Esta versão do Fluxo lê a versão ${BACKUP_VERSION}.`,
    );
  }
  if (!isRecord(parsed.data)) throw new Error('Backup inválido: seção de dados ausente.');
  const data = parsed.data;
  const accounts = rowsOf(data, 'accounts') as unknown as BackupAccount[];
  const categories = rowsOf(data, 'categories') as unknown as BackupCategory[];
  const creditCards = rowsOf(data, 'creditCards') as unknown as BackupCreditCard[];
  const recurring = rowsOf(data, 'recurring') as unknown as BackupRecurring[];
  const transactions = rowsOf(data, 'transactions') as unknown as BackupTransaction[];
  const aliases = rowsOf(data, 'aliases') as unknown as BackupAlias[];
  const documents = rowsOf(data, 'documents') as unknown as BackupDocument[];

  for (const account of accounts) {
    if (!account.name?.trim()) throw new Error('Backup inválido: conta sem nome.');
  }
  for (const category of categories) {
    if (!category.name?.trim() || (category.kind !== 'income' && category.kind !== 'expense')) {
      throw new Error('Backup inválido: categoria sem nome ou tipo.');
    }
  }
  for (const card of creditCards) {
    if (!card.name?.trim()) throw new Error('Backup inválido: cartão sem nome.');
  }
  for (const item of recurring) {
    if (!item.description?.trim() || !Number.isInteger(item.amount_cents) || item.amount_cents <= 0
      || !DATE_KEY.test(item.next_due_on ?? '')) {
      throw new Error('Backup inválido: conta recorrente com dados incompletos.');
    }
  }
  for (const row of transactions) {
    if (!row.description?.trim() || !Number.isInteger(row.amount_cents) || row.amount_cents <= 0
      || !DATE_KEY.test(row.occurred_on ?? '')
      || !['income', 'expense', 'transfer'].includes(row.kind)) {
      throw new Error('Backup inválido: lançamento com dados incompletos.');
    }
    if (row.invoice_cycle != null && !/^\d{4}-\d{2}$/.test(row.invoice_cycle)) {
      throw new Error('Backup inválido: ciclo de fatura inválido.');
    }
    if (row.installment_number != null
      && (!Number.isInteger(row.installment_number) || row.installment_number < 1 || row.installment_number > 24)) {
      throw new Error('Backup inválido: número de parcela inválido.');
    }
    if (row.installment_count != null
      && (!Number.isInteger(row.installment_count) || row.installment_count < 2 || row.installment_count > 24)) {
      throw new Error('Backup inválido: total de parcelas inválido.');
    }
    if (row.transfer_leg != null && row.transfer_leg !== 'out' && row.transfer_leg !== 'in') {
      throw new Error('Backup inválido: direção de transferência inválida.');
    }
  }
  for (const alias of aliases) {
    if (!alias.raw_description?.trim() || !alias.alias?.trim()) {
      throw new Error('Backup inválido: apelido de documento incompleto.');
    }
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: typeof parsed.exported_at === 'string' ? parsed.exported_at : '',
    documents: 'metadata-only',
    data: { accounts, categories, creditCards, recurring, transactions, aliases, documents },
  };
}

// ---------------------------------------------------------------------------
// Planejamento da restauração (mesclagem sem duplicar e sem apagar nada)
// ---------------------------------------------------------------------------

export type RestoreSummary = {
  accounts: { inserted: number; skipped: number };
  categories: { inserted: number; skipped: number };
  creditCards: { inserted: number; skipped: number };
  recurring: { inserted: number; skipped: number };
  transactions: { inserted: number; skipped: number };
  aliases: { inserted: number; skipped: number };
  /** Metadados de documentos não são recriados (sem o arquivo, não servem). */
  documentsNotRestored: number;
  /**
   * Lançamentos que entraram sem o vínculo de cartão/parcela porque a
   * migration do cartão ainda não foi aplicada no banco (o dinheiro
   * entra, o vínculo de fatura não). Preenchido por quem grava.
   */
  cardFieldsDropped?: number;
  /**
   * Pernas de transferência que entraram sem grupo/direção porque a
   * migration da transferência ainda não foi aplicada no banco (o
   * lançamento entra, mas não move saldo até a migration existir e
   * o backup ser restaurado de novo). Preenchido por quem grava.
   */
  transferFieldsDropped?: number;
  /**
   * Categorias arquivadas que entraram ativas porque a migration de
   * categorias (archived_at) ainda não foi aplicada no banco.
   * Preenchido por quem grava.
   */
  categoryArchiveDropped?: number;
};

export type RestorePlan = {
  accountsToInsert: BackupAccount[];
  categoriesToInsert: BackupCategory[];
  creditCardsToInsert: BackupCreditCard[];
  recurringToInsert: BackupRecurring[];
  transactionsToInsert: BackupTransaction[];
  aliasesToInsert: BackupAlias[];
  /** backupId -> id já existente no banco (para remapear referências). */
  accountIdMap: Map<string, string>;
  categoryIdMap: Map<string, string>;
  creditCardIdMap: Map<string, string>;
  summary: RestoreSummary;
};

const norm = (value: unknown) => String(value ?? '').trim().toLowerCase();

const accountKey = (row: BackupAccount) =>
  [norm(row.name), norm(row.institution), norm(row.account_type || 'checking')].join('|');
// Categoria deduplica por nome normalizado (sem acento/caixa) + tipo:
// "Alimentação" no backup e "alimentacao" no banco são a mesma.
const categoryKey = (row: BackupCategory) =>
  [normalizeAlias(row.name ?? ''), row.kind].join('|');
const cardKey = (row: BackupCreditCard) =>
  [norm(row.name), norm(row.institution), norm(row.last_four)].join('|');

/**
 * Decide o que entra e o que já existe. Nada é apagado ou sobrescrito:
 * linhas equivalentes às existentes são ignoradas e os IDs do backup são
 * remapeados para os IDs atuais. Lançamentos repetidos de verdade (mesmo
 * valor/descrição/dia) são preservados por contagem: só entra o excedente.
 */
export function planRestore(backup: FluxoBackup, existing: BackupData): RestorePlan {
  const data = backup.data;
  const summary: RestoreSummary = {
    accounts: { inserted: 0, skipped: 0 },
    categories: { inserted: 0, skipped: 0 },
    creditCards: { inserted: 0, skipped: 0 },
    recurring: { inserted: 0, skipped: 0 },
    transactions: { inserted: 0, skipped: 0 },
    aliases: { inserted: 0, skipped: 0 },
    documentsNotRestored: data.documents.length,
  };

  const accountIdMap = new Map<string, string>();
  const existingAccounts = new Map(existing.accounts.map((row) => [accountKey(row), row]));
  const accountsToInsert: BackupAccount[] = [];
  for (const row of data.accounts) {
    const found = existingAccounts.get(accountKey(row));
    if (found?.id) {
      if (row.id) accountIdMap.set(row.id, found.id);
      summary.accounts.skipped += 1;
    } else {
      accountsToInsert.push(row);
      existingAccounts.set(accountKey(row), row);
      summary.accounts.inserted += 1;
    }
  }

  const categoryIdMap = new Map<string, string>();
  const existingCategories = new Map(existing.categories.map((row) => [categoryKey(row), row]));
  const categoriesToInsert: BackupCategory[] = [];
  for (const row of data.categories) {
    const found = existingCategories.get(categoryKey(row));
    if (found?.id) {
      if (row.id) categoryIdMap.set(row.id, found.id);
      summary.categories.skipped += 1;
    } else {
      categoriesToInsert.push(row);
      existingCategories.set(categoryKey(row), row);
      summary.categories.inserted += 1;
    }
  }

  const creditCardIdMap = new Map<string, string>();
  const existingCards = new Map(existing.creditCards.map((row) => [cardKey(row), row]));
  const creditCardsToInsert: BackupCreditCard[] = [];
  for (const row of data.creditCards) {
    const found = existingCards.get(cardKey(row));
    if (found) {
      if (row.id && found.id) creditCardIdMap.set(row.id, found.id);
      summary.creditCards.skipped += 1;
    } else {
      creditCardsToInsert.push(row);
      existingCards.set(cardKey(row), row);
      summary.creditCards.inserted += 1;
    }
  }

  const accountName = (id: string | null | undefined, pool: BackupAccount[]) =>
    norm(pool.find((row) => row.id === id)?.name);
  const categoryName = (id: string | null | undefined, pool: BackupCategory[]) =>
    norm(pool.find((row) => row.id === id)?.name);

  const recurringKey = (row: BackupRecurring, accounts: BackupAccount[], categories: BackupCategory[]) =>
    [norm(row.description), row.amount_cents, row.day_of_month ?? '', row.next_due_on,
     accountName(row.account_id, accounts), categoryName(row.category_id, categories)].join('|');
  const recurringCounts = new Map<string, number>();
  for (const row of existing.recurring) {
    const key = recurringKey(row, existing.accounts, existing.categories);
    recurringCounts.set(key, (recurringCounts.get(key) ?? 0) + 1);
  }
  const recurringToInsert: BackupRecurring[] = [];
  for (const row of data.recurring) {
    const key = recurringKey(row, data.accounts, data.categories);
    const available = recurringCounts.get(key) ?? 0;
    if (available > 0) {
      recurringCounts.set(key, available - 1);
      summary.recurring.skipped += 1;
    } else {
      recurringToInsert.push(row);
      summary.recurring.inserted += 1;
    }
  }

  const cardName = (id: string | null | undefined, pool: BackupCreditCard[]) =>
    norm(pool.find((row) => row.id === id)?.name);
  // Parcelas, pagamentos de fatura e pernas de transferência têm
  // external_key estável (installment:<grupo>:<n> /
  // invoice-payment:<uuid> / transfer:<grupo>:out|in): restaurar de
  // novo não duplica. Sem chave, o conteúdo inclui cartão, ciclo,
  // pagamento-de-fatura e direção/contrapartida da transferência para
  // uma perna não ser confundida com despesa/receita igual.
  const transactionKey = (row: BackupTransaction, accounts: BackupAccount[], categories: BackupCategory[], cards: BackupCreditCard[]) =>
    row.external_key
      ? `ext|${row.external_key}`
      : ['content', row.occurred_on, row.kind, row.amount_cents, norm(row.description),
         accountName(row.account_id, accounts), categoryName(row.category_id, categories),
         cardName(row.credit_card_id, cards), row.invoice_cycle ?? '',
         row.is_invoice_payment ? 'fatura' : '',
         row.installment_number ?? '', row.installment_count ?? '',
         row.transfer_leg ?? '',
         accountName(row.transfer_counterpart_account_id, accounts)].join('|');
  const transactionCounts = new Map<string, number>();
  for (const row of existing.transactions) {
    const key = transactionKey(row, existing.accounts, existing.categories, existing.creditCards);
    transactionCounts.set(key, (transactionCounts.get(key) ?? 0) + 1);
  }
  const transactionsToInsert: BackupTransaction[] = [];
  for (const row of data.transactions) {
    const key = transactionKey(row, data.accounts, data.categories, data.creditCards);
    const available = transactionCounts.get(key) ?? 0;
    if (available > 0) {
      transactionCounts.set(key, available - 1);
      summary.transactions.skipped += 1;
    } else {
      transactionsToInsert.push(row);
      summary.transactions.inserted += 1;
    }
  }

  const existingAliases = new Set(
    existing.aliases.map((row) => normalizeAlias(row.raw_description)),
  );
  const aliasesToInsert: BackupAlias[] = [];
  for (const row of data.aliases) {
    const key = normalizeAlias(row.raw_description);
    if (existingAliases.has(key)) {
      summary.aliases.skipped += 1;
    } else {
      aliasesToInsert.push(row);
      existingAliases.add(key);
      summary.aliases.inserted += 1;
    }
  }

  return {
    accountsToInsert, categoriesToInsert, creditCardsToInsert,
    recurringToInsert, transactionsToInsert, aliasesToInsert,
    accountIdMap, categoryIdMap, creditCardIdMap, summary,
  };
}

// ---------------------------------------------------------------------------
// CSV de lançamentos (planilha pt-BR: separador ; e vírgula decimal)
// ---------------------------------------------------------------------------

const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`;
const reais = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');

export function transactionsToCsv(
  transactions: BackupTransaction[],
  accounts: BackupAccount[],
  categories: BackupCategory[],
): string {
  const accountLabel = (id: string | null | undefined) =>
    accounts.find((row) => row.id === id)?.name ?? '';
  const categoryLabel = (id: string | null | undefined) => {
    const category = categories.find((row) => row.id === id);
    if (!category) return '';
    const parent = categories.find((row) => row.id === category.parent_id);
    return parent ? `${parent.name} · ${category.name}` : category.name;
  };
  const kindLabel = { income: 'Receita', expense: 'Despesa', transfer: 'Transferência' } as const;
  const lines = ['Data;Descrição;Categoria;Conta;Tipo;Valor (R$);Observações'];
  const sorted = [...transactions].sort((a, b) => a.occurred_on.localeCompare(b.occurred_on));
  for (const row of sorted) {
    const [year, month, day] = row.occurred_on.split('-');
    // Transferência: a perna que sai é negativa, a que entra é
    // positiva; sem direção (antiga/importada) vai sem sinal inventado.
    const signed = row.kind === 'expense' || row.transfer_leg === 'out'
      ? -row.amount_cents
      : row.amount_cents;
    lines.push([
      `${day}/${month}/${year}`,
      csvCell(row.description),
      csvCell(categoryLabel(row.category_id)),
      csvCell(accountLabel(row.account_id)),
      row.is_invoice_payment ? 'Pagamento de fatura' : kindLabel[row.kind],
      reais(signed),
      csvCell(row.notes ?? ''),
    ].join(';'));
  }
  // BOM para o Excel reconhecer os acentos.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
