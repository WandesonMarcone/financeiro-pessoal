// Importação de extrato OFX/CSV: parsers e planejamento puros, sem rede.
// Nada aqui grava no banco — a prévia (planImport) marca duplicados e
// sugere categoria/apelido, e só a confirmação do usuário insere.
// Testado em tests/importacao.test.mjs com fixtures sintéticas.

import { normalizeAlias, type FluxAlias } from './aliases.ts';

export type ImportKind = 'income' | 'expense';
export type ImportSource = 'ofx' | 'csv';

export type ImportedRow = {
  /** Linha no arquivo (CSV) ou posição do bloco STMTTRN (OFX), 1-based. */
  line: number;
  occurred_on: string; // YYYY-MM-DD
  /** Descrição como veio no arquivo. */
  description: string;
  amount_cents: number; // sempre > 0; o sinal vira kind
  kind: ImportKind;
  fitid?: string | null;
  memo?: string | null;
  trnType?: string | null;
};

export type ImportParseError = { line: number; message: string };

export type ImportParseResult = {
  source: ImportSource;
  rows: ImportedRow[];
  errors: ImportParseError[];
  /** Dados da conta no arquivo (só OFX), apenas para exibir na prévia. */
  accountInfo?: { bankId?: string; branchId?: string; accountId?: string; accountType?: string };
};

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 5000;

/**
 * Decodifica o arquivo: tenta UTF-8 estrito e cai para windows-1252
 * (bancos brasileiros frequentemente exportam OFX/CSV em latin1).
 */
export function decodeStatementText(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  let text = utf8;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  // UTF-8 válido mas com muitos caracteres de substituição também indica
  // latin1 disfarçado; nesse caso o windows-1252 costuma recuperar acentos.
  const replacements = (utf8.match(/�/g) ?? []).length;
  if (replacements > 0 && text === utf8) {
    const latin = new TextDecoder('windows-1252').decode(bytes);
    if (!(latin.match(/�/g) ?? []).length) text = latin;
  }
  return text.replace(/^\uFEFF/, '');
}

const pad2 = (value: number) => String(value).padStart(2, '0');

function validDateKey(year: number, month: number, day: number): string | null {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Datas aceitas: dd/mm/aaaa, dd-mm-aaaa, aaaa-mm-dd (e dd.mm.aaaa). */
export function parseImportDate(raw: string): string | null {
  const value = raw.trim();
  let match = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (match) return validDateKey(Number(match[1]), Number(match[2]), Number(match[3]));
  match = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:[ ].*)?$/);
  if (match) return validDateKey(Number(match[3]), Number(match[2]), Number(match[1]));
  match = value.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2})$/);
  if (match) return validDateKey(2000 + Number(match[3]), Number(match[2]), Number(match[1]));
  return null;
}

/**
 * Valor monetário para centavos com sinal.
 * pt-BR: 1.234,56 / -45,90 / R$ 1.234,56 / (45,90)
 * en:    1234.56 / -45.90 / 1,234.56
 * localeHint resolve o ambíguo "1.234" (milhar pt-BR x decimal en).
 */
export function parseImportAmount(raw: string, localeHint: 'pt' | 'en' = 'pt'): number | null {
  let value = raw.trim().replace(/R\$\s*/gi, '').replace(/\s+/g, '');
  if (!value) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(value)) { sign = -1; value = value.slice(1, -1); }
  if (value.endsWith('-')) { sign = -1; value = value.slice(0, -1); }
  if (value.startsWith('-')) { sign = -1; value = value.slice(1); }
  else if (value.startsWith('+')) value = value.slice(1);
  if (!/^[\d.,]+$/.test(value)) return null;

  const hasDot = value.includes('.');
  const hasComma = value.includes(',');
  let normalized: string;
  if (hasDot && hasComma) {
    // O último separador é o decimal.
    normalized = value.lastIndexOf(',') > value.lastIndexOf('.')
      ? value.replace(/\./g, '').replace(',', '.')
      : value.replace(/,/g, '');
  } else if (hasComma) {
    const parts = value.split(',');
    normalized = parts.length > 2 || (parts[1]?.length === 3 && localeHint === 'en')
      ? value.replace(/,/g, '')
      : value.replace(',', '.');
  } else if (hasDot) {
    const parts = value.split('.');
    normalized = parts.length > 2 || (parts[1]?.length === 3 && localeHint === 'pt')
      ? value.replace(/\./g, '')
      : value;
  } else {
    normalized = value;
  }
  const amount = Number(normalized);
  if (!Number.isFinite(amount)) return null;
  return sign * Math.round(amount * 100);
}

const decodeEntities = (value: string) => value
  .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
  .replace(/&apos;/gi, "'").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&amp;/gi, '&');

/** Campo OFX: aceita SGML (<TAG>valor) e XML (<TAG>valor</TAG>). */
function ofxField(block: string, tag: string): string | null {
  const match = block.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i'));
  if (!match) return null;
  const value = decodeEntities(match[1]).trim();
  return value || null;
}

function parseOfxDate(raw: string): string | null {
  // DTPOSTED: YYYYMMDD[HHMMSS[.XXX]][[gmt offset:tz]] — a data é a do banco.
  const match = raw.trim().match(/^(\d{4})(\d{2})(\d{2})/);
  if (!match) return parseImportDate(raw);
  return validDateKey(Number(match[1]), Number(match[2]), Number(match[3]));
}

export function parseOfx(text: string): ImportParseResult {
  const rows: ImportedRow[] = [];
  const errors: ImportParseError[] = [];
  const accountBlock = text.match(/<(?:BANKACCTFROM|CCACCTFROM)>([\s\S]*?)(?:<\/(?:BANKACCTFROM|CCACCTFROM)>|<BANKTRANLIST>|<CREDITCARDMSGSRSV1>)/i)?.[1] ?? '';
  const accountInfo = {
    bankId: ofxField(accountBlock, 'BANKID') ?? undefined,
    branchId: ofxField(accountBlock, 'BRANCHID') ?? undefined,
    accountId: ofxField(accountBlock, 'ACCTID') ?? undefined,
    accountType: ofxField(accountBlock, 'ACCTTYPE') ?? undefined,
  };

  const blocks = [...text.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|(?=<\/BANKTRANLIST>))/gi)];
  if (!blocks.length) {
    throw new Error('Nenhuma movimentação (STMTTRN) foi encontrada neste OFX. Confira se o arquivo é um extrato OFX válido.');
  }
  blocks.forEach((blockMatch, index) => {
    const block = blockMatch[1];
    const line = index + 1;
    const rawDate = ofxField(block, 'DTPOSTED') ?? ofxField(block, 'DTUSER') ?? '';
    const occurredOn = parseOfxDate(rawDate);
    const rawAmount = ofxField(block, 'TRNAMT') ?? '';
    const signedCents = parseImportAmount(rawAmount, 'en');
    const name = ofxField(block, 'NAME');
    const memo = ofxField(block, 'MEMO');
    const trnType = ofxField(block, 'TRNTYPE');
    const description = (name || memo || trnType || '').trim();
    if (!occurredOn) { errors.push({ line, message: `Data inválida no OFX: "${rawDate || '(vazia)'}".` }); return; }
    if (signedCents === null || signedCents === 0) { errors.push({ line, message: `Valor inválido ou zerado no OFX: "${rawAmount || '(vazio)'}".` }); return; }
    if (!description) { errors.push({ line, message: 'Movimentação sem descrição (NAME/MEMO) no OFX.' }); return; }
    rows.push({
      line,
      occurred_on: occurredOn,
      description,
      amount_cents: Math.abs(signedCents),
      kind: signedCents > 0 ? 'income' : 'expense',
      fitid: ofxField(block, 'FITID'),
      memo: memo && memo !== description ? memo : null,
      trnType,
    });
  });
  return { source: 'ofx', rows, errors, accountInfo };
}

/** Divide uma linha CSV respeitando aspas. */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') { current += '"'; i += 1; }
        else inQuotes = false;
      } else current += char;
    } else if (char === '"') inQuotes = true;
    else if (char === delimiter) { cells.push(current.trim()); current = ''; }
    else current += char;
  }
  cells.push(current.trim());
  return cells;
}

const normalizeHeader = (value: string) => normalizeAlias(value).replace(/[^a-z0-9/ ]/g, ' ').replace(/\s+/g, ' ').trim();

const HEADER_ALIASES: Record<string, string[]> = {
  date: ['data', 'date', 'dt', 'data lancamento', 'data da transacao', 'data transacao', 'posted', 'data movimento', 'data do lancamento'],
  description: ['descricao', 'historico', 'memo', 'description', 'lancamento', 'detalhes', 'estabelecimento', 'nome', 'name', 'transacao', 'descricao lancamento'],
  amount: ['valor', 'amount', 'value', 'montante', 'valor rs', 'valor r', 'total'],
  type: ['tipo', 'type', 'd/c', 'dc', 'natureza'],
  debit: ['debito', 'debit', 'saida', 'saidas', 'despesa'],
  credit: ['credito', 'credit', 'entrada', 'entradas', 'receita'],
};

function detectDelimiter(headerLine: string): string {
  const candidates = [';', ',', '\t'];
  let best = ';';
  let bestCount = -1;
  for (const candidate of candidates) {
    const count = splitCsvLine(headerLine, candidate).length;
    if (count > bestCount) { best = candidate; bestCount = count; }
  }
  return best;
}

export function parseCsv(text: string): ImportParseResult {
  const lines = text.split(/\r\n|\r|\n/).filter((line, index, all) => line.trim() || index < all.length - 1);
  const firstContent = lines.findIndex(line => line.trim());
  if (firstContent < 0) throw new Error('O arquivo CSV está vazio.');
  const delimiter = detectDelimiter(lines[firstContent]);
  const localeHint = delimiter === ',' ? 'en' : 'pt';
  const header = splitCsvLine(lines[firstContent], delimiter).map(normalizeHeader);
  const column = (key: string) => header.findIndex(cell => HEADER_ALIASES[key].includes(cell));
  const dateCol = column('date');
  const descriptionCol = column('description');
  const amountCol = column('amount');
  const typeCol = column('type');
  const debitCol = column('debit');
  const creditCol = column('credit');
  if (dateCol < 0 || descriptionCol < 0 || (amountCol < 0 && debitCol < 0 && creditCol < 0)) {
    throw new Error('Não reconheci o cabeçalho do CSV. Ele precisa ter colunas de data, descrição/histórico e valor (ou débito/crédito separados) — por exemplo: Data;Descrição;Valor. Sem cabeçalho reconhecível eu não adivinho as colunas.');
  }

  const rows: ImportedRow[] = [];
  const errors: ImportParseError[] = [];
  for (let index = firstContent + 1; index < lines.length; index += 1) {
    const rawLine = lines[index];
    if (!rawLine.trim()) continue;
    const line = index + 1;
    const cells = splitCsvLine(rawLine, delimiter);
    const occurredOn = parseImportDate(cells[dateCol] ?? '');
    const description = (cells[descriptionCol] ?? '').trim();
    if (!occurredOn) { errors.push({ line, message: `Data inválida: "${cells[dateCol] ?? ''}".` }); continue; }
    if (!description) { errors.push({ line, message: 'Descrição vazia.' }); continue; }

    let signedCents: number | null = null;
    if (amountCol >= 0 && (cells[amountCol] ?? '').trim()) {
      signedCents = parseImportAmount(cells[amountCol], localeHint);
      if (signedCents !== null && typeCol >= 0) {
        const type = normalizeAlias(cells[typeCol] ?? '');
        if (['d', 'debito', 'despesa', 'saida'].includes(type)) signedCents = -Math.abs(signedCents);
        else if (['c', 'credito', 'receita', 'entrada'].includes(type)) signedCents = Math.abs(signedCents);
      }
    } else if (debitCol >= 0 || creditCol >= 0) {
      const debit = debitCol >= 0 ? parseImportAmount(cells[debitCol] ?? '', localeHint) : null;
      const credit = creditCol >= 0 ? parseImportAmount(cells[creditCol] ?? '', localeHint) : null;
      if (debit) signedCents = -Math.abs(debit);
      else if (credit) signedCents = Math.abs(credit);
    }
    if (signedCents === null || signedCents === 0) {
      errors.push({ line, message: 'Valor inválido, vazio ou zerado.' });
      continue;
    }
    rows.push({
      line,
      occurred_on: occurredOn,
      description,
      amount_cents: Math.abs(signedCents),
      kind: signedCents > 0 ? 'income' : 'expense',
    });
  }
  if (!rows.length && !errors.length) throw new Error('Nenhuma movimentação foi encontrada neste CSV.');
  return { source: 'csv', rows, errors };
}

/** Detecta OFX pelo conteúdo/extensão; o resto é tratado como CSV. */
export function parseStatement(text: string, fileName = ''): ImportParseResult {
  const looksOfx = /<OFX>|OFXHEADER|<STMTTRN>/i.test(text.slice(0, 4000)) || /\.ofx$/i.test(fileName);
  const result = looksOfx ? parseOfx(text) : parseCsv(text);
  if (result.rows.length + result.errors.length > MAX_IMPORT_ROWS) {
    throw new Error(`O arquivo tem mais de ${MAX_IMPORT_ROWS.toLocaleString('pt-BR')} movimentações. Exporte um período menor do banco e importe em partes.`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Planejamento da prévia: duplicados + sugestões (sem gravar nada)
// ---------------------------------------------------------------------------

export type ExistingImportTransaction = {
  account_id?: string | null;
  category_id?: string | null;
  kind: string;
  description: string;
  amount_cents: number;
  occurred_on: string;
  source?: string | null;
  external_key?: string | null;
};

export type DuplicateReason = 'external_key' | 'content' | 'file_fitid' | 'file_content';

export type PlannedImportRow = ImportedRow & {
  /** Descrição de exibição (apelido conhecido, se houver). */
  displayDescription: string;
  external_key: string;
  status: 'new' | 'duplicate';
  duplicateReason?: DuplicateReason;
  /** false quando a chave única impediria inserir (FITID já existente). */
  selectable: boolean;
  selected: boolean;
  category_id: string | null;
  categorySource: 'history' | null;
};

/** Hash curto e estável (cyrb53) para a chave de conteúdo. */
export function contentHash(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i += 1) {
    const char = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ char, 2654435761);
    h2 = Math.imul(h2 ^ char, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

const contentKey = (accountId: string, row: { occurred_on: string; kind: string; amount_cents: number }, description: string) =>
  `${accountId}|${row.occurred_on}|${row.kind}|${row.amount_cents}|${normalizeAlias(description)}`;

/**
 * Monta a prévia para uma conta destino:
 * - duplicado por FITID/external_key (não selecionável: a unique barraria);
 * - duplicado por conteúdo com contagem (desmarcado, mas pode remarcar —
 *   duas compras iguais no mesmo dia podem ser legítimas);
 * - duplicado dentro do próprio arquivo;
 * - descrição de exibição pelo apelido conhecido;
 * - categoria sugerida pela mais usada no histórico com a mesma descrição.
 */
export function planImport(
  parsed: ImportParseResult,
  existing: ExistingImportTransaction[],
  accountId: string,
  aliases: FluxAlias[] = [],
): PlannedImportRow[] {
  const aliasByRaw = new Map(aliases.map(alias => [normalizeAlias(alias.raw_description), alias.alias]));
  const existingKeys = new Set(existing.map(row => row.external_key).filter(Boolean) as string[]);
  const contentCounts = new Map<string, number>();
  for (const row of existing) {
    if (row.account_id !== accountId) continue;
    const key = contentKey(accountId, row, row.description);
    contentCounts.set(key, (contentCounts.get(key) ?? 0) + 1);
  }
  // Histórico de categorias: descrição normalizada + tipo -> contagem por categoria.
  const history = new Map<string, Map<string, number>>();
  for (const row of existing) {
    if (!row.category_id) continue;
    const key = `${row.kind}|${normalizeAlias(row.description)}`;
    const byCategory = history.get(key) ?? new Map<string, number>();
    byCategory.set(row.category_id, (byCategory.get(row.category_id) ?? 0) + 1);
    history.set(key, byCategory);
  }
  const suggestCategory = (kind: ImportKind, descriptions: string[]): string | null => {
    for (const description of descriptions) {
      const byCategory = history.get(`${kind}|${normalizeAlias(description)}`);
      if (!byCategory?.size) continue;
      return [...byCategory.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
    return null;
  };

  const seenFitids = new Set<string>();
  const seenContentInFile = new Map<string, number>();
  const occurrenceInFile = new Map<string, number>();

  return parsed.rows.map(row => {
    const displayDescription = aliasByRaw.get(normalizeAlias(row.description)) ?? row.description;
    const baseContent = contentKey(accountId, row, row.description);
    const occurrence = (occurrenceInFile.get(baseContent) ?? 0) + 1;
    occurrenceInFile.set(baseContent, occurrence);
    const external_key = row.fitid
      ? `${parsed.source}:${accountId}:${row.fitid}`
      : `${parsed.source}:${accountId}:h:${contentHash(baseContent)}:${occurrence}`;

    let status: PlannedImportRow['status'] = 'new';
    let duplicateReason: DuplicateReason | undefined;
    let selectable = true;

    const fitidKey = row.fitid ? `${parsed.source}:${accountId}:${row.fitid}` : null;
    if (fitidKey && seenFitids.has(fitidKey)) {
      status = 'duplicate'; duplicateReason = 'file_fitid'; selectable = false;
    } else if (existingKeys.has(external_key) || (row.fitid && existingKeys.has(row.fitid))) {
      status = 'duplicate'; duplicateReason = 'external_key'; selectable = false;
    } else {
      // Conteúdo com contagem: consome uma ocorrência existente por linha,
      // conferindo descrição bruta e de exibição (apelido).
      const displayContent = contentKey(accountId, row, displayDescription);
      const available = Math.max(contentCounts.get(baseContent) ?? 0, contentCounts.get(displayContent) ?? 0);
      if (available > 0) {
        status = 'duplicate'; duplicateReason = 'content';
        if ((contentCounts.get(baseContent) ?? 0) > 0) contentCounts.set(baseContent, (contentCounts.get(baseContent) ?? 0) - 1);
        else contentCounts.set(displayContent, (contentCounts.get(displayContent) ?? 0) - 1);
      } else if ((seenContentInFile.get(baseContent) ?? 0) > 0 && !row.fitid) {
        status = 'duplicate'; duplicateReason = 'file_content';
      }
    }
    if (fitidKey) seenFitids.add(fitidKey);
    seenContentInFile.set(baseContent, (seenContentInFile.get(baseContent) ?? 0) + 1);

    const category_id = suggestCategory(row.kind, [displayDescription, row.description]);
    return {
      ...row,
      displayDescription,
      external_key,
      status,
      duplicateReason,
      selectable,
      selected: status === 'new',
      category_id,
      categorySource: category_id ? 'history' : null,
    };
  });
}

export type ImportSummary = {
  total: number;
  newCount: number;
  duplicateCount: number;
  selectedCount: number;
  incomeCents: number;
  expenseCents: number;
};

export function summarizeImport(rows: PlannedImportRow[]): ImportSummary {
  const selected = rows.filter(row => row.selected);
  return {
    total: rows.length,
    newCount: rows.filter(row => row.status === 'new').length,
    duplicateCount: rows.filter(row => row.status === 'duplicate').length,
    selectedCount: selected.length,
    incomeCents: selected.filter(row => row.kind === 'income').reduce((sum, row) => sum + row.amount_cents, 0),
    expenseCents: selected.filter(row => row.kind === 'expense').reduce((sum, row) => sum + row.amount_cents, 0),
  };
}
