import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { localDateKey } from './finance';
import {
  createBackup, parseBackup, planRestore,
  type BackupData, type FluxoBackup, type RestoreSummary,
} from './backup';
import {
  aliasFromDbRow, aliasToDbRow,
  type FluxAlias, type FluxAliasDbRow,
} from './aliases';

export type { FluxAlias } from './aliases';
import type { ImportSource, PlannedImportRow } from './importacao';
import { planGeneration, todayInSaoPaulo } from './recorrencias';
import { invoiceCycleForDate, validDay } from './cartao';
import type { EmailProvider } from './email';

// pdfjs-dist NÃO é importado aqui de propósito: ele (e o worker de ~1,4 MB)
// só é baixado quando um PDF é realmente preparado para análise, via
// import dinâmico em preparePdfForAnalysis.

export type FluxTransaction = { id?: string; user_id: string; account_id?: string | null; category_id?: string | null; kind: 'income' | 'expense' | 'transfer'; description: string; amount_cents: number; occurred_on: string; source?: 'manual' | 'ofx' | 'csv' | 'email' | 'document' | 'recurring'; external_key?: string | null; notes?: string | null; status?: 'paid' | 'pending' | 'ignored' | string | null; credit_card_id?: string | null; installment_group_id?: string | null; installment_number?: number | null; installment_count?: number | null; invoice_cycle?: string | null; is_invoice_payment?: boolean | null; transfer_group_id?: string | null; transfer_leg?: 'out' | 'in' | string | null; transfer_counterpart_account_id?: string | null };
export type FluxAccount = { id?: string; user_id: string; name: string; institution?: string | null; pix_key?: string | null; account_type?: 'checking' | 'savings' | 'wallet' | 'cash' | 'other'; opening_balance_cents?: number; active?: boolean };
export type FluxCategory = { id?: string; user_id: string; name: string; kind: 'income' | 'expense'; parent_id?: string | null; slug?: string | null; color?: string | null; is_system?: boolean; sort_order?: number; archived_at?: string | null };
export type FluxCreditCard = { id?: string; user_id: string; name: string; institution?: string | null; last_four?: string | null; limit_cents?: number; closing_day?: number | null; due_day?: number | null; active?: boolean };
export type FluxRecurring = { id?: string; user_id: string; account_id?: string | null; category_id?: string | null; kind: 'income' | 'expense'; description: string; amount_cents: number; frequency?: 'monthly' | 'yearly'; day_of_month?: number | null; next_due_on: string; variable_amount?: boolean; active?: boolean; notes?: string | null };
export type FluxDocument = { id?: string; user_id: string; source: 'upload' | 'gmail' | 'outlook'; file_name: string; mime_type?: string | null; storage_path?: string | null; sender?: string | null; subject?: string | null; received_at?: string | null; document_type?: 'bill' | 'invoice' | 'statement' | 'receipt' | 'proof' | 'unknown'; credit_card_id?: string | null; account_id?: string | null; category_id?: string | null; subcategory_id?: string | null; institution?: string | null; document_month?: string | null; period_start?: string | null; period_end?: string | null; upload_fingerprint?: string | null; amount_cents?: number | null; due_on?: string | null; status?: 'pending' | 'review' | 'linked' | 'ignored' | 'error'; drive_sync_status?: string | null; drive_sync_error?: string | null; drive_file_id?: string | null; extracted_data?: Record<string, unknown> };

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const timeoutFetch: typeof fetch = (input, init) => {
  const controller = new AbortController(); const timer = window.setTimeout(() => controller.abort(), 60000);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => window.clearTimeout(timer));
};
export const fluxSupabase = (url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }, global: { fetch: timeoutFetch } }) : null) as unknown as SupabaseClient | null;

export async function listTransactions(userId: string) {
  if (!fluxSupabase) return [] as FluxTransaction[];
  const { data, error } = await fluxSupabase.from('flux_transactions').select('*').eq('user_id', userId).order('occurred_on', { ascending: false });
  if (error) throw error; return (data ?? []) as FluxTransaction[];
}
export async function saveTransaction(transaction: FluxTransaction) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_transactions').insert(transaction).select().single();
  if (error) throw error; return data as FluxTransaction;
}
export async function updateTransaction(
  transactionId: string,
  userId: string,
  patch: Partial<Pick<FluxTransaction, 'account_id' | 'category_id' | 'kind' | 'description' | 'amount_cents' | 'occurred_on' | 'credit_card_id' | 'invoice_cycle'>>,
) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase
    .from('flux_transactions')
    .update(patch)
    .eq('id', transactionId)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) throw error; return data as FluxTransaction;
}
export async function deleteTransaction(transactionId: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { error } = await fluxSupabase
    .from('flux_transactions')
    .delete()
    .eq('id', transactionId)
    .eq('user_id', userId);
  if (error) throw error;
}
export async function listAccounts(userId: string) {
  if (!fluxSupabase) return [] as FluxAccount[];
  const { data, error } = await fluxSupabase.from('flux_accounts').select('*').eq('user_id', userId).eq('active', true).order('name');
  if (error) throw error; return (data ?? []) as FluxAccount[];
}
export async function listCategories(userId: string) {
  if (!fluxSupabase) return [];
  const { data, error } = await fluxSupabase.from('flux_categories').select('*').eq('user_id', userId).order('name');
  if (error) throw error; return (data ?? []) as FluxCategory[];
}
export async function saveCategory(category: FluxCategory) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_categories').upsert(category, { onConflict: 'user_id,name,kind' }).select().single();
  if (error) throw error; return data;
}

// ---------------------------------------------------------------------------
// Categorias próprias (regras puras em src/categorias.ts). Criar,
// renomear, cor, trocar tipo sem uso e excluir sem uso usam colunas que
// já existem. Arquivar depende da migration 20261215210000
// (archived_at): sem ela, checkCategoryArchiveSchema avisa e a tela
// desativa só o arquivar — nunca finge que arquivou.
// ---------------------------------------------------------------------------

/** Sonda barata: a coluna archived_at já existe neste banco? */
export async function checkCategoryArchiveSchema(userId: string): Promise<boolean> {
  if (!fluxSupabase) return false;
  const probe = await fluxSupabase
    .from('flux_categories')
    .select('archived_at')
    .eq('user_id', userId)
    .limit(1);
  if (!probe.error) return true;
  if (isSchemaMissingError(probe.error)) return false;
  throw probe.error;
}

export async function createCategory(category: FluxCategory) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase
    .from('flux_categories')
    .insert({ ...category, is_system: false })
    .select()
    .single();
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new Error('Já existe uma categoria com esse nome e tipo.');
    }
    throw error;
  }
  return data as FluxCategory;
}

export async function updateCategory(
  categoryId: string,
  userId: string,
  patch: Partial<Pick<FluxCategory, 'name' | 'kind' | 'parent_id' | 'slug' | 'color' | 'archived_at'>>,
) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase
    .from('flux_categories')
    .update(patch)
    .eq('id', categoryId)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) {
    if (isSchemaMissingError(error) && 'archived_at' in patch) {
      throw new Error('Falta aplicar a migration de categorias (20261215210000) no Supabase para arquivar. Nada foi alterado.');
    }
    if ((error as { code?: string }).code === '23505') {
      throw new Error('Já existe uma categoria com esse nome e tipo.');
    }
    throw error;
  }
  return data as FluxCategory;
}

export async function deleteCategory(categoryId: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { error } = await fluxSupabase
    .from('flux_categories')
    .delete()
    .eq('id', categoryId)
    .eq('user_id', userId);
  if (error) throw error;
}

/**
 * Uso real no banco (a tela não carrega ocorrência descartada nem
 * documento): conferência definitiva antes de excluir ou trocar o
 * tipo. Só contagens, sem conteúdo.
 */
export async function countCategoryUsage(categoryId: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const count = async (table: string, column: string) => {
    const { count: total, error } = await client
      .from(table)
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq(column, categoryId);
    if (error) throw error;
    return total ?? 0;
  };
  const [transactions, recurring, documentsCategory, documentsSubcategory, children] =
    await Promise.all([
      count('flux_transactions', 'category_id'),
      count('flux_recurring_transactions', 'category_id'),
      count('flux_documents', 'category_id'),
      count('flux_documents', 'subcategory_id'),
      count('flux_categories', 'parent_id'),
    ]);
  const documents = documentsCategory + documentsSubcategory;
  return {
    transactions,
    recurring,
    documents,
    children,
    total: transactions + recurring + documents + children,
  };
}
export async function saveAccount(account: FluxAccount) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_accounts').insert(account).select().single();
  if (error) throw error; return data as FluxAccount;
}
export async function updateAccount(accountId: string, userId: string, patch: Partial<Pick<FluxAccount, 'name' | 'institution' | 'pix_key' | 'account_type' | 'opening_balance_cents' | 'active'>>) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_accounts').update(patch).eq('id', accountId).eq('user_id', userId).select().single();
  if (error) throw error; return data as FluxAccount;
}
export async function listCreditCards(userId: string) { if (!fluxSupabase) return [] as FluxCreditCard[]; const { data, error } = await fluxSupabase.from('flux_credit_cards').select('*').eq('user_id', userId).eq('active', true).order('name'); if (error) throw error; return (data ?? []) as FluxCreditCard[]; }
export async function saveCreditCard(card: FluxCreditCard) { if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.'); const { data, error } = await fluxSupabase.from('flux_credit_cards').insert(card).select().single(); if (error) throw error; return data as FluxCreditCard; }
export async function updateCreditCard(cardId: string, userId: string, patch: Partial<Pick<FluxCreditCard, 'name' | 'institution' | 'last_four' | 'limit_cents' | 'closing_day' | 'due_day' | 'active'>>) { if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.'); const { data, error } = await fluxSupabase.from('flux_credit_cards').update(patch).eq('id', cardId).eq('user_id', userId).select().single(); if (error) throw error; return data as FluxCreditCard; }
export async function listRecurring(userId: string) { if (!fluxSupabase) return [] as FluxRecurring[]; const { data, error } = await fluxSupabase.from('flux_recurring_transactions').select('*').eq('user_id', userId).eq('active', true).order('next_due_on'); if (error) throw error; return (data ?? []) as FluxRecurring[]; }
export async function saveRecurring(item: FluxRecurring) { if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.'); const { data, error } = await fluxSupabase.from('flux_recurring_transactions').insert(item).select().single(); if (error) throw error; return data as FluxRecurring; }
export async function saveDocument(document: FluxDocument) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_documents').insert(document).select().single();
  if (error) throw error; return data as FluxDocument;
}
export async function listDocuments(userId: string) {
  if (!fluxSupabase) return [] as FluxDocument[];
  const { data, error } = await fluxSupabase.from('flux_documents').select('*').eq('user_id', userId).order('created_at', { ascending: false });
  if (error) throw error; return (data ?? []) as FluxDocument[];
}
export type DocumentUploadMetadata = { document_type: NonNullable<FluxDocument['document_type']>; credit_card_id?: string | null; credit_card_name?: string | null; account_id?: string | null; institution?: string | null; category_id?: string | null; subcategory_id?: string | null; document_month: string; period_start?: string | null; period_end?: string | null };
const monthLabel = (value: string) => new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(new Date(`${value}-01T12:00:00`));
const safeSegment = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');

export async function uploadDocument(userId: string, file: File, metadata: DocumentUploadMetadata) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const fingerprintBuffer = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const fingerprint = Array.from(new Uint8Array(fingerprintBuffer)).map(byte => byte.toString(16).padStart(2, '0')).join('');
  const { data: existing } = await fluxSupabase.from('flux_documents').select('*').eq('user_id', userId).eq('upload_fingerprint', fingerprint).maybeSingle();
  if (existing) return existing as FluxDocument;
  const [year, month] = metadata.document_month.split('-');
  const shortMonth = new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(new Date(`${metadata.document_month}-01T12:00:00`)).replace('.', '');
  const shortYear = year.slice(-2);
  const institution = metadata.institution || '';
  const generatedName = metadata.document_type === 'invoice'
    ? `Fatura ${institution || metadata.credit_card_name || 'Cartão'} ${shortMonth}/${shortYear}.pdf`
    : metadata.document_type === 'bill'
      ? `${institution || 'Conta'} ${shortMonth}/${shortYear}.pdf`
      : metadata.document_type === 'statement'
        ? `Extrato ${institution || 'bancário'} ${shortMonth}/${shortYear}${file.name.toLowerCase().endsWith('.xlsx') ? '.xlsx' : '.pdf'}`
        : metadata.document_type === 'proof' ? `Contracheque ${shortMonth}/${shortYear}.pdf` : file.name;
  const safeName = safeSegment(generatedName);
  const storagePath = `${userId}/${year}/${month}/${crypto.randomUUID()}-${safeName}`;
  const { error: uploadError } = await fluxSupabase.storage.from('flux-financial-documents').upload(storagePath, file, { contentType: file.type || 'application/octet-stream', upsert: false });
  if (uploadError) throw uploadError;
  return saveDocument({ user_id: userId, source: 'upload', file_name: generatedName, mime_type: file.type || null, storage_path: storagePath, document_type: metadata.document_type, credit_card_id: metadata.credit_card_id ?? null, account_id: metadata.account_id ?? null, category_id: metadata.category_id ?? null, subcategory_id: metadata.subcategory_id ?? null, institution: metadata.institution ?? null, document_month: `${metadata.document_month}-01`, period_start: metadata.period_start ?? null, period_end: metadata.period_end ?? null, upload_fingerprint: fingerprint, status: 'review' });
}
export async function updateDocument(documentId: string, userId: string, patch: Partial<Pick<FluxDocument, 'extracted_data' | 'status' | 'category_id' | 'subcategory_id' | 'institution' | 'document_month' | 'period_start' | 'period_end'>>) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_documents').update(patch).eq('id', documentId).eq('user_id', userId).select().single();
  if (error) throw error;
  return data as FluxDocument;
}
// A tabela real usa alias/alias_normalized/canonical_name (sem
// raw_description); o mapeamento fica em src/aliases.ts.
export async function listAliases(userId: string) {
  if (!fluxSupabase) return [] as FluxAlias[];
  const { data, error } = await fluxSupabase.from('flux_document_aliases').select('*').eq('user_id', userId);
  if (error) throw error;
  return ((data ?? []) as FluxAliasDbRow[]).map(aliasFromDbRow);
}
export async function saveAlias(alias: FluxAlias) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_document_aliases')
    .upsert(aliasToDbRow(alias), { onConflict: 'user_id,alias_normalized' })
    .select().single();
  if (error) throw error; return aliasFromDbRow(data as FluxAliasDbRow);
}
export async function importDocumentTransactions(document: FluxDocument, categories: FluxCategory[], aliases: FluxAlias[]) {
  if (!fluxSupabase || !document.id) throw new Error('Documento ou Supabase indisponível.');
  const data = document.extracted_data ?? {};
  const kind = String(data.document_kind ?? '');
  const categoryByName = (value: unknown) => {
    if (typeof value !== 'string') return document.category_id ?? null;
    const normalized = value.toLowerCase();
    return categories.find(item => item.id === document.subcategory_id || item.id === document.category_id || item.name.toLowerCase() === normalized || normalized.includes(item.name.toLowerCase()))?.id ?? document.subcategory_id ?? document.category_id ?? null;
  };
  const items: Array<Record<string, unknown>> = Array.isArray(data.transactions) ? data.transactions as Array<Record<string, unknown>> : [];
  // Fatura de cartão: a compra vincula ao cartão (conta nula, para não
  // mexer no saldo) e cai no ciclo do fechamento. Sem a migration do
  // cartão, o insert abaixo retira esses campos e importa como antes.
  let cardClosingDay: number | null = null;
  if (document.credit_card_id) {
    const { data: card } = await fluxSupabase.from('flux_credit_cards').select('closing_day').eq('id', document.credit_card_id).eq('user_id', document.user_id).maybeSingle();
    cardClosingDay = validDay((card as { closing_day?: number | null } | null)?.closing_day);
  }
  const rows: FluxTransaction[] = [];
  if (items.length) for (const item of items) {
    const amount = Number(item.amount_cents);
    const date = typeof item.date === 'string' && item.date ? item.date : (document.period_end ?? document.document_month ?? localDateKey());
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const raw = String(item.raw_description ?? item.description ?? item.complement ?? 'Movimentação');
    const alias = aliases.find(entry => entry.raw_description === raw);
    const description = alias?.alias || String(item.description ?? item.complement ?? raw);
    const sourceKey = `${document.id}|${date}|${raw.trim().toLowerCase()}|${Math.round(amount)}`;
    const normalizedKind = String(item.kind ?? '').toLowerCase();
    const installment = item.installment && typeof item.installment === 'object' ? item.installment as Record<string, unknown> : null;
    const installmentNumber = Number(installment?.current ?? item.installment_current);
    const installmentCount = Number(installment?.total ?? item.installment_total);
    rows.push({ user_id: document.user_id, account_id: document.credit_card_id ? null : document.account_id ?? null, category_id: categoryByName(item.suggested_category), kind: normalizedKind.includes('transfer') || normalizedKind.includes('transferência') ? 'transfer' : normalizedKind.includes('income') || normalizedKind.includes('entrada') || normalizedKind.includes('receita') ? 'income' : 'expense', description, amount_cents: Math.round(amount), occurred_on: date, source: 'document', external_key: sourceKey, notes: `Documento: ${document.file_name}`, ...(document.credit_card_id ? { credit_card_id: document.credit_card_id, invoice_cycle: cardClosingDay ? invoiceCycleForDate(date, cardClosingDay) : null, installment_number: Number.isInteger(installmentNumber) && installmentNumber >= 1 && installmentNumber <= 24 ? installmentNumber : null, installment_count: Number.isInteger(installmentCount) && installmentCount >= 2 && installmentCount <= 24 ? installmentCount : null } : {}) });
  } else if (kind === 'utility_bill' || kind === 'payslip' || kind === 'receipt') {
    const amount = kind === 'payslip' ? Number(data.net_cents ?? data.amount_cents) : Number(data.amount_cents ?? document.amount_cents);
    if (Number.isFinite(amount) && amount > 0) {
      const date = String(data.due_on ?? document.period_end ?? document.document_month ?? localDateKey());
      rows.push({ user_id: document.user_id, account_id: document.account_id ?? null, category_id: categoryByName(kind === 'payslip' ? 'Salário' : undefined), kind: kind === 'payslip' ? 'income' : 'expense', description: kind === 'payslip' ? 'Salário líquido' : String(data.institution ?? document.institution ?? 'Conta'), amount_cents: Math.round(amount), occurred_on: date, source: 'document', external_key: `${document.id}|${date}|${kind}|${Math.round(amount)}`, notes: `Documento: ${document.file_name}` });
    }
  }
  if (!rows.length) throw new Error('Nenhum lançamento importável foi encontrado.');
  const keys = rows.map(row => row.external_key).filter(Boolean) as string[];
  const { data: existing, error: existingError } = await fluxSupabase.from('flux_transactions').select('external_key').eq('user_id', document.user_id).in('external_key', keys);
  if (existingError) throw existingError;
  const seen = new Set((existing ?? []).map(row => row.external_key));
  const pending = rows.filter(row => !seen.has(row.external_key));
  if (pending.length) {
    const { error } = await fluxSupabase.from('flux_transactions').insert(pending);
    if (error && isSchemaMissingError(error) && pending.some(row => row.credit_card_id)) {
      // Migration do cartão ainda não aplicada: importa sem o vínculo
      // (como era antes) em vez de falhar a importação inteira.
      const stripped = pending.map(({ credit_card_id: _c, invoice_cycle: _i, installment_number: _n, installment_count: _t, ...rest }) => rest);
      const { error: retryError } = await fluxSupabase.from('flux_transactions').insert(stripped);
      if (retryError) throw retryError;
    } else if (error) throw error;
  }
  const { error: docError } = await fluxSupabase.from('flux_documents').update({ status: 'linked' }).eq('id', document.id).eq('user_id', document.user_id);
  if (docError) throw docError;
  return { inserted: pending.length, skipped: rows.length - pending.length };
}

type PendingUpload = { file: File; metadata: DocumentUploadMetadata; userId: string };
const pendingUploadDb = 'flux-pending-upload-v1';
export async function savePendingUpload(item: PendingUpload) {
  if (!('indexedDB' in window)) return;
  await new Promise<void>((resolve, reject) => { const request = indexedDB.open(pendingUploadDb, 1); request.onupgradeneeded = () => request.result.createObjectStore('queue'); request.onerror = () => reject(request.error); request.onsuccess = () => { const tx = request.result.transaction('queue', 'readwrite'); tx.objectStore('queue').put(item, 'active'); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }; });
}
export async function loadPendingUpload(): Promise<PendingUpload | null> {
  if (!('indexedDB' in window)) return null;
  return new Promise((resolve, reject) => { const request = indexedDB.open(pendingUploadDb, 1); request.onupgradeneeded = () => request.result.createObjectStore('queue'); request.onerror = () => reject(request.error); request.onsuccess = () => { const tx = request.result.transaction('queue', 'readonly'); const get = tx.objectStore('queue').get('active'); get.onsuccess = () => resolve((get.result as PendingUpload | undefined) ?? null); get.onerror = () => reject(get.error); }; });
}
export async function clearPendingUpload() {
  if (!('indexedDB' in window)) return;
  await new Promise<void>((resolve, reject) => { const request = indexedDB.open(pendingUploadDb, 1); request.onerror = () => reject(request.error); request.onsuccess = () => { const tx = request.result.transaction('queue', 'readwrite'); tx.objectStore('queue').delete('active'); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }; });
}
export async function downloadDocument(document: FluxDocument) {
  if (!fluxSupabase || !document.storage_path) throw new Error('Arquivo privado não encontrado.');
  const { data, error } = await fluxSupabase.storage.from('flux-financial-documents').download(document.storage_path);
  if (error || !data) throw error ?? new Error('Não foi possível baixar o arquivo privado.');
  return new File([data], document.file_name, { type: document.mime_type ?? data.type ?? 'application/octet-stream' });
}
export type PdfAnalysisInput = { extracted_text: string; page_images: Array<{ page: number; data_url: string }> };

/**
 * PDF protegido por senha: quem chama tenta o desbloqueio no servidor
 * (unlockDocumentPdf) com as senhas salvas — a senha nunca vem para
 * cá. Sem senha que abra, o documento fica pendente com aviso honesto.
 */
export class PdfPasswordProtectedError extends Error {
  constructor() {
    super('PDF protegido por senha.');
    this.name = 'PdfPasswordProtectedError';
  }
}

const isPdfPasswordError = (error: unknown) =>
  (error as { name?: string } | null)?.name === 'PasswordException';

export async function preparePdfForAnalysis(file: File): Promise<PdfAnalysisInput> {
  const [pdfjsLib, pdfjsWorker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker.default;
  let pdf;
  try {
    pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  } catch (error) {
    if (isPdfPasswordError(error)) throw new PdfPasswordProtectedError();
    throw error;
  }
  const texts: string[] = [];
  const pages: Array<{ page: number; data_url: string }> = [];
  const pageCount = Math.min(pdf.numPages, 3);
  for (let index = 1; index <= pageCount; index += 1) {
    const page = await pdf.getPage(index);
    const content = await page.getTextContent();
    texts.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
  }
  const extracted_text = texts.join('\n').replace(/\s+/g, ' ').trim();
  if (extracted_text.length < 120) {
    for (let index = 1; index <= pageCount; index += 1) {
      const page = await pdf.getPage(index);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 1600 / baseViewport.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Não foi possível preparar a página do PDF.');
      await page.render({ canvasContext: context, viewport }).promise;
      pages.push({ page: index, data_url: canvas.toDataURL('image/jpeg', 0.78) });
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  return { extracted_text, page_images: pages };
}

export async function analyzeDocument(documentId: string, input?: PdfAnalysisInput) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.functions.invoke('analyze-document', { body: { document_id: documentId, ...(input ?? {}) } });
  if (error) {
    const context = (error as { context?: Response }).context;
    if (context) {
      try { const body = await context.clone().json() as { detail?: string; error?: string }; throw new Error(body.detail || body.error || error.message); } catch (contextError) { if (contextError instanceof Error && contextError.message !== error.message) throw contextError; }
    }
    throw error;
  }
  return data as { document_id: string; status: 'review'; extracted_data: Record<string, unknown> };
}
export async function syncDocumentDrive(documentId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.functions.invoke('analyze-document', { body: { document_id: documentId, action: 'sync_only' } });
  if (error) throw error;
  return data as { document_id: string; google_sync: { status: string; error?: string } };
}

// ---------------------------------------------------------------------------
// Backup completo e restauração mesclada (lógica pura em src/backup.ts).
// A restauração nunca apaga nem sobrescreve: só insere o que falta, com
// dedupe por conteúdo/external_key. Se cair no meio, rodar de novo é seguro.
// ---------------------------------------------------------------------------

async function fetchAllRows(table: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from(table).select('*').eq('user_id', userId);
  if (error) throw error;
  return (data ?? []) as Array<Record<string, unknown>>;
}

export async function fetchBackupData(userId: string): Promise<BackupData> {
  const [accounts, categories, creditCards, recurring, transactions, aliases, documents] =
    await Promise.all([
      fetchAllRows('flux_accounts', userId),
      fetchAllRows('flux_categories', userId),
      fetchAllRows('flux_credit_cards', userId),
      fetchAllRows('flux_recurring_transactions', userId),
      fetchAllRows('flux_transactions', userId),
      fetchAllRows('flux_document_aliases', userId),
      fetchAllRows('flux_documents', userId),
    ]);
  return {
    accounts, categories, creditCards, recurring, transactions,
    // Do banco (alias/canonical_name) para o formato do backup
    // (raw_description/alias); sem isso o próprio backup exportado
    // não passaria na validação da restauração.
    aliases: (aliases as unknown as FluxAliasDbRow[]).map(aliasFromDbRow),
    documents,
  } as unknown as BackupData;
}

export async function exportBackup(userId: string): Promise<FluxoBackup> {
  return createBackup(await fetchBackupData(userId), new Date().toISOString());
}

/** Valida o arquivo e mostra o que entraria, sem gravar nada. */
export async function prepareRestore(userId: string, fileText: string) {
  const backup = parseBackup(fileText);
  const plan = planRestore(backup, await fetchBackupData(userId));
  return { backup, summary: plan.summary };
}

export async function restoreBackup(userId: string, backup: FluxoBackup): Promise<RestoreSummary> {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const plan = planRestore(backup, await fetchBackupData(userId));
  const accountIdMap = new Map(plan.accountIdMap);
  const categoryIdMap = new Map(plan.categoryIdMap);
  const creditCardIdMap = new Map(plan.creditCardIdMap);
  let insertedSoFar = 0;
  const remap = (map: Map<string, string>, id: string | null | undefined) =>
    (id ? map.get(id) ?? null : null);
  try {
    for (const row of plan.accountsToInsert) {
      const { data, error } = await client.from('flux_accounts').insert({
        user_id: userId, name: row.name, institution: row.institution ?? null,
        pix_key: row.pix_key ?? null, account_type: row.account_type || 'checking',
        opening_balance_cents: row.opening_balance_cents ?? 0, active: row.active ?? true,
      }).select().single();
      if (error) throw error;
      if (row.id) accountIdMap.set(row.id, (data as FluxAccount).id!);
      insertedSoFar += 1;
    }
    // Categorias: raízes primeiro, depois filhas (parent_id remapeado).
    // Arquivada só viaja se a migration de categorias existir; sem
    // ela, entra ativa e o resumo conta quantas (nada some).
    const hasArchived = plan.categoriesToInsert.some((row) => row.archived_at);
    const categoryArchiveReady = !hasArchived
      || await checkCategoryArchiveSchema(userId);
    if (!categoryArchiveReady) {
      plan.summary.categoryArchiveDropped =
        plan.categoriesToInsert.filter((row) => row.archived_at).length;
    }
    const pendingCategories = [...plan.categoriesToInsert];
    for (let pass = 0; pass < 3 && pendingCategories.length; pass += 1) {
      const ready = pendingCategories.filter(
        (row) => !row.parent_id || categoryIdMap.has(row.parent_id) || pass === 2,
      );
      for (const row of ready) {
        const { data, error } = await client.from('flux_categories').insert({
          user_id: userId, name: row.name, kind: row.kind,
          parent_id: remap(categoryIdMap, row.parent_id),
          slug: row.slug ?? null, color: row.color ?? null,
          is_system: row.is_system ?? false, sort_order: row.sort_order ?? 0,
          ...(categoryArchiveReady && row.archived_at
            ? { archived_at: row.archived_at } : {}),
        }).select().single();
        if (error) throw error;
        if (row.id) categoryIdMap.set(row.id, (data as FluxCategory).id!);
        insertedSoFar += 1;
        pendingCategories.splice(pendingCategories.indexOf(row), 1);
      }
    }
    for (const row of plan.creditCardsToInsert) {
      const { data, error } = await client.from('flux_credit_cards').insert({
        user_id: userId, name: row.name, institution: row.institution ?? null,
        last_four: row.last_four ?? null, limit_cents: row.limit_cents ?? 0,
        closing_day: row.closing_day ?? null, due_day: row.due_day ?? null,
        active: row.active ?? true,
      }).select().single();
      if (error) throw error;
      if (row.id) creditCardIdMap.set(row.id, (data as FluxCreditCard).id!);
      insertedSoFar += 1;
    }
    for (const row of plan.recurringToInsert) {
      const { error } = await client.from('flux_recurring_transactions').insert({
        user_id: userId,
        account_id: remap(accountIdMap, row.account_id),
        category_id: remap(categoryIdMap, row.category_id),
        kind: row.kind, description: row.description, amount_cents: row.amount_cents,
        frequency: row.frequency || 'monthly', day_of_month: row.day_of_month ?? null,
        next_due_on: row.next_due_on, variable_amount: row.variable_amount ?? false,
        active: row.active ?? true, notes: row.notes ?? null,
      });
      if (error) throw error;
      insertedSoFar += 1;
    }
    for (const row of plan.aliasesToInsert) {
      const { error } = await client.from('flux_document_aliases').insert(
        aliasToDbRow({ user_id: userId, raw_description: row.raw_description, alias: row.alias }),
      );
      if (error) throw error;
      insertedSoFar += 1;
    }
    // Campos de cartão só viajam se o backup os tem; sem a migration
    // do cartão no banco, entram sem o vínculo (contados no resumo)
    // em vez de derrubar a restauração inteira.
    const hasCardFields = (row: (typeof plan.transactionsToInsert)[number]) =>
      Boolean(row.credit_card_id || row.installment_group_id || row.invoice_cycle || row.is_invoice_payment);
    const cardSchemaReady = !plan.transactionsToInsert.some(hasCardFields)
      || await checkCardSchema(userId);
    if (!cardSchemaReady) {
      plan.summary.cardFieldsDropped = plan.transactionsToInsert.filter(hasCardFields).length;
    }
    // Idem para as pernas de transferência: sem a migration, entram
    // como kind 'transfer' sem grupo/direção (não movem saldo) e o
    // resumo conta quantas ficaram assim.
    const hasTransferFields = (row: (typeof plan.transactionsToInsert)[number]) =>
      Boolean(row.transfer_group_id || row.transfer_leg || row.transfer_counterpart_account_id);
    const transferSchemaReady = !plan.transactionsToInsert.some(hasTransferFields)
      || await checkTransferSchema(userId);
    if (!transferSchemaReady) {
      plan.summary.transferFieldsDropped = plan.transactionsToInsert.filter(hasTransferFields).length;
    }
    const transactionRows = plan.transactionsToInsert.map((row) => ({
      user_id: userId,
      account_id: remap(accountIdMap, row.account_id),
      category_id: remap(categoryIdMap, row.category_id),
      kind: row.kind, description: row.description, amount_cents: row.amount_cents,
      occurred_on: row.occurred_on, source: row.source || 'manual',
      external_key: row.external_key ?? null, notes: row.notes ?? null,
      // 'paid' é o default do banco; só pending/ignored viajam, para
      // backup antigo continuar restaurável antes da migration.
      ...(row.status === 'pending' || row.status === 'ignored' ? { status: row.status } : {}),
      ...(cardSchemaReady && hasCardFields(row) ? {
        credit_card_id: remap(creditCardIdMap, row.credit_card_id),
        installment_group_id: row.installment_group_id ?? null,
        installment_number: row.installment_number ?? null,
        installment_count: row.installment_count ?? null,
        invoice_cycle: row.invoice_cycle ?? null,
        is_invoice_payment: Boolean(row.is_invoice_payment),
      } : {}),
      ...(transferSchemaReady && hasTransferFields(row) ? {
        transfer_group_id: row.transfer_group_id ?? null,
        transfer_leg: row.transfer_leg ?? null,
        transfer_counterpart_account_id: remap(accountIdMap, row.transfer_counterpart_account_id),
      } : {}),
    }));
    for (let start = 0; start < transactionRows.length; start += 100) {
      const chunk = transactionRows.slice(start, start + 100);
      const { error } = await client.from('flux_transactions').insert(chunk);
      if (error) throw error;
      insertedSoFar += chunk.length;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'erro desconhecido';
    throw new Error(
      `Restauração interrompida (${detail}). Já entraram ${insertedSoFar} registro(s); ` +
      'nada foi apagado e importar o mesmo arquivo de novo não duplica o que já entrou.',
    );
  }
  return plan.summary;
}

// ---------------------------------------------------------------------------
// Importação de extrato OFX/CSV (parsers/prévia puros em src/importacao.ts).
// Insere só as linhas selecionadas na prévia, em lote; se um lote falhar,
// tenta linha a linha para contar exatamente o que entrou/foi ignorado.
// A unique (user_id, source, external_key) é a última trava contra
// duplicar: reimportar o mesmo arquivo não cria lançamento repetido.
// ---------------------------------------------------------------------------

export type StatementImportResult = { inserted: number; skipped: number; errors: number };

export async function importStatementTransactions(
  userId: string,
  accountId: string,
  source: ImportSource,
  rows: PlannedImportRow[],
  fileName: string,
): Promise<StatementImportResult> {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const payload = rows.filter(row => row.selected && row.selectable).map(row => ({
    user_id: userId,
    account_id: accountId,
    category_id: row.category_id,
    kind: row.kind,
    description: row.displayDescription,
    amount_cents: row.amount_cents,
    occurred_on: row.occurred_on,
    source,
    external_key: row.external_key,
    notes: `Importado de ${fileName}${row.memo ? ` · ${row.memo}` : ''}${row.description !== row.displayDescription ? ` · descrição original: ${row.description}` : ''}`,
  }));
  let inserted = 0;
  let skipped = 0;
  let errors = 0;
  for (let start = 0; start < payload.length; start += 200) {
    const chunk = payload.slice(start, start + 200);
    const { error } = await client.from('flux_transactions').insert(chunk);
    if (!error) { inserted += chunk.length; continue; }
    // Lote falhou (ex.: uma chave já existia): linha a linha para não
    // perder as boas e contar duplicados/erros com exatidão.
    for (const row of chunk) {
      const { error: rowError } = await client.from('flux_transactions').insert(row);
      if (!rowError) inserted += 1;
      else if ((rowError as { code?: string }).code === '23505') skipped += 1;
      else errors += 1;
    }
  }
  return { inserted, skipped, errors };
}


// ---------------------------------------------------------------------------
// Recorrências que geram lançamentos (calendário/plano puros em
// src/recorrencias.ts). Cada ocorrência nasce status 'pending' (a
// vencer), source 'recurring' e external_key estável
// recurring:<id>:<data>; a unique (user_id, source, external_key) é a
// última trava — gerar de novo nunca duplica, e ocorrência descartada
// (status 'ignored') não renasce porque a chave continua existindo.
//
// Depende da migration 20261211140000 (status + source 'recurring').
// Sem ela, a geração detecta a ausência e NÃO gera nada (em vez de
// criar lançamento "pago" disfarçado): retorna schemaMissing.
// ---------------------------------------------------------------------------

export type RecurringGenerationResult = {
  generated: number;
  skipped: number;
  capped: boolean;
  schemaMissing: boolean;
};

const isSchemaMissingError = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code;
  const message = error instanceof Error ? error.message : String((error as { message?: string } | null)?.message ?? '');
  // 42703 undefined_column, PGRST204 coluna fora do cache do PostgREST,
  // 23514 check_violation (source 'recurring' ainda não aceito).
  return code === '42703' || code === 'PGRST204' || code === '23514'
    || /does not exist|column.*(status|credit_card_id|invoice_cycle|installment|is_invoice_payment|transfer_group_id|transfer_leg|transfer_counterpart)/i.test(message);
};

export async function generateRecurringTransactions(
  userId: string,
  recurring: FluxRecurring[],
  existingTransactions: FluxTransaction[],
  today: string = todayInSaoPaulo(),
): Promise<RecurringGenerationResult> {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const existingKeys = new Set(
    existingTransactions
      .filter(row => row.source === 'recurring' && row.external_key)
      .map(row => row.external_key as string),
  );
  const { planned, capped } = planGeneration(recurring, existingKeys, today);
  if (!planned.length) return { generated: 0, skipped: 0, capped, schemaMissing: false };

  // Sonda barata: se a coluna status não existe, não tenta gerar.
  const probe = await client.from('flux_transactions').select('status').eq('user_id', userId).limit(1);
  if (probe.error) {
    if (isSchemaMissingError(probe.error)) return { generated: 0, skipped: planned.length, capped, schemaMissing: true };
    throw probe.error;
  }

  const payload = planned.map(row => ({
    user_id: userId,
    account_id: row.accountId,
    category_id: row.categoryId,
    kind: row.kind,
    description: row.description,
    amount_cents: row.amountCents,
    occurred_on: row.date,
    source: 'recurring' as const,
    external_key: row.externalKey,
    status: 'pending' as const,
    notes: row.variableAmount
      ? 'Gerado pela recorrência (valor variável — confira antes de pagar).'
      : 'Gerado pela recorrência.',
  }));

  let generated = 0;
  let skipped = 0;
  for (let start = 0; start < payload.length; start += 200) {
    const chunk = payload.slice(start, start + 200);
    const { error } = await client.from('flux_transactions').insert(chunk);
    if (!error) { generated += chunk.length; continue; }
    if (isSchemaMissingError(error)) {
      return { generated, skipped: skipped + (payload.length - generated - skipped), capped, schemaMissing: true };
    }
    // Lote falhou (ex.: chave criada por outra aba): linha a linha.
    for (const row of chunk) {
      const { error: rowError } = await client.from('flux_transactions').insert(row);
      if (!rowError) generated += 1;
      else if ((rowError as { code?: string }).code === '23505') skipped += 1;
      else if (isSchemaMissingError(rowError)) {
        return { generated, skipped: skipped + 1, capped, schemaMissing: true };
      } else throw rowError;
    }
  }
  return { generated, skipped, capped, schemaMissing: false };
}

/** Marca uma ocorrência pendente como paga/recebida (um clique). */
export async function markTransactionPaid(transactionId: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase
    .from('flux_transactions')
    .update({ status: 'paid' })
    .eq('id', transactionId)
    .eq('user_id', userId)
    .select()
    .single();
  if (error) throw error;
  return data as FluxTransaction;
}

/**
 * Descarta uma ocorrência gerada sem apagar a linha: status 'ignored'
 * mantém a external_key, então ela não renasce na próxima geração.
 */
export async function ignoreTransaction(transactionId: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { error } = await fluxSupabase
    .from('flux_transactions')
    .update({ status: 'ignored' })
    .eq('id', transactionId)
    .eq('user_id', userId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Cartão: fatura e compras parceladas (ciclo/parcelas puros em
// src/cartao.ts). Depende da migration 20261214170000
// (credit_card_id, installment_*, invoice_cycle, is_invoice_payment).
// Sem ela, checkCardSchema avisa e a tela desativa compra no cartão e
// pagamento de fatura — nunca grava como despesa de conta disfarçada,
// porque isso contaria a compra no lugar errado e quebraria o saldo.
// ---------------------------------------------------------------------------

/** Sonda barata: as colunas do cartão já existem neste banco? */
export async function checkCardSchema(userId: string): Promise<boolean> {
  if (!fluxSupabase) return false;
  const probe = await fluxSupabase
    .from('flux_transactions')
    .select('credit_card_id')
    .eq('user_id', userId)
    .limit(1);
  if (!probe.error) return true;
  if (isSchemaMissingError(probe.error)) return false;
  throw probe.error;
}

/**
 * Grava as parcelas de uma compra em lote. external_key estável por
 * grupo+parcela: repetir a gravação do mesmo grupo não duplica
 * (unique user_id+source+external_key); parcelas que já existem são
 * contadas como ignoradas.
 */
export async function saveInstallmentPurchase(rows: FluxTransaction[]) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const { data, error } = await client.from('flux_transactions').insert(rows).select();
  if (!error) return { inserted: (data ?? []).length, skipped: 0, rows: (data ?? []) as FluxTransaction[] };
  if (isSchemaMissingError(error)) {
    throw new Error('Falta aplicar a migration do cartão (20261214170000) no Supabase. Nada foi gravado.');
  }
  // Lote falhou (ex.: parcela já existia): linha a linha.
  let inserted = 0;
  let skipped = 0;
  const saved: FluxTransaction[] = [];
  for (const row of rows) {
    const { data: one, error: rowError } = await client.from('flux_transactions').insert(row).select().single();
    if (!rowError) { inserted += 1; saved.push(one as FluxTransaction); }
    else if ((rowError as { code?: string }).code === '23505') skipped += 1;
    else throw rowError;
  }
  return { inserted, skipped, rows: saved };
}

/** Exclui esta parcela e as seguintes do mesmo grupo. */
export async function deleteInstallmentsFrom(groupId: string, fromNumber: number, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { error } = await fluxSupabase
    .from('flux_transactions')
    .delete()
    .eq('user_id', userId)
    .eq('installment_group_id', groupId)
    .gte('installment_number', fromNumber);
  if (error) throw error;
}

/**
 * Registra o pagamento (total ou parcial) de uma fatura: saída da
 * conta escolhida, marcada is_invoice_payment para ficar fora dos
 * totais de despesa do mês (a compra já foi a despesa) e dentro do
 * saldo da conta. Desfazer = excluir este lançamento (a fatura volta
 * a aguardar pagamento, sem apagar compra nenhuma).
 */
export async function payInvoice(input: {
  userId: string;
  accountId: string;
  creditCardId: string;
  cardName: string;
  cycle: string;
  amountCents: number;
  date: string;
}) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const row: FluxTransaction = {
    user_id: input.userId,
    account_id: input.accountId,
    category_id: null,
    credit_card_id: input.creditCardId,
    kind: 'expense',
    description: `Pagamento fatura ${input.cardName} ${input.cycle}`,
    amount_cents: input.amountCents,
    occurred_on: input.date,
    source: 'manual',
    external_key: `invoice-payment:${crypto.randomUUID()}`,
    invoice_cycle: input.cycle,
    is_invoice_payment: true,
    status: 'paid',
    notes: 'Pagamento de fatura de cartão (fora dos totais de despesa: a compra já contou).',
  };
  const { data, error } = await fluxSupabase.from('flux_transactions').insert(row).select().single();
  if (error) {
    if (isSchemaMissingError(error)) {
      throw new Error('Falta aplicar a migration do cartão (20261214170000) no Supabase. Nada foi gravado.');
    }
    throw error;
  }
  return data as FluxTransaction;
}

// ---------------------------------------------------------------------------
// Transferência entre contas (plano puro em src/transferencia.ts).
// Depende da migration 20261214220000 (transfer_group_id,
// transfer_leg, transfer_counterpart_account_id). Sem ela,
// checkTransferSchema avisa e a tela desativa a transferência —
// nunca grava como despesa/receita disfarçada, porque isso inflaria
// os totais do mês. As duas pernas nascem juntas, ligadas pelo grupo;
// editar/excluir mexe no par, nunca deixa perna órfã.
// ---------------------------------------------------------------------------

/** Sonda barata: as colunas da transferência já existem neste banco? */
export async function checkTransferSchema(userId: string): Promise<boolean> {
  if (!fluxSupabase) return false;
  const probe = await fluxSupabase
    .from('flux_transactions')
    .select('transfer_group_id')
    .eq('user_id', userId)
    .limit(1);
  if (!probe.error) return true;
  if (isSchemaMissingError(probe.error)) return false;
  throw probe.error;
}

/**
 * Grava as duas pernas em lote (insert único = atômico: ou entram as
 * duas, ou nenhuma). external_key estável por grupo+perna: repetir a
 * gravação do mesmo grupo não duplica. Se o lote falhar por chave já
 * existente, tenta perna a perna contando ignoradas; se uma perna
 * entrar e a outra falhar de verdade, desfaz a que entrou para não
 * deixar perna órfã movendo saldo sozinha.
 */
export async function saveTransfer(rows: FluxTransaction[]) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const { data, error } = await client.from('flux_transactions').insert(rows).select();
  if (!error) return { inserted: (data ?? []).length, skipped: 0, rows: (data ?? []) as FluxTransaction[] };
  if (isSchemaMissingError(error)) {
    throw new Error('Falta aplicar a migration da transferência (20261214220000) no Supabase. Nada foi gravado.');
  }
  let inserted = 0;
  let skipped = 0;
  const saved: FluxTransaction[] = [];
  for (const row of rows) {
    const { data: one, error: rowError } = await client.from('flux_transactions').insert(row).select().single();
    if (!rowError) { inserted += 1; saved.push(one as FluxTransaction); }
    else if ((rowError as { code?: string }).code === '23505') skipped += 1;
    else {
      // Desfaz o que entrou nesta tentativa: perna órfã não pode ficar.
      for (const orphan of saved) {
        if (orphan.id) await client.from('flux_transactions').delete().eq('id', orphan.id).eq('user_id', orphan.user_id);
      }
      throw rowError;
    }
  }
  return { inserted, skipped, rows: saved };
}

/**
 * Edita o par inteiro: valor, data e descrição nas duas pernas e as
 * contas cruzadas (origem/destino podem trocar). Filtrado por usuário
 * + grupo + perna, para nunca tocar lançamento de outra pessoa.
 */
export async function updateTransferGroup(input: {
  groupId: string;
  userId: string;
  fromAccountId: string;
  toAccountId: string;
  description: string;
  amountCents: number;
  date: string;
}) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const client = fluxSupabase;
  const legs = [
    { leg: 'out', account_id: input.fromAccountId, transfer_counterpart_account_id: input.toAccountId },
    { leg: 'in', account_id: input.toAccountId, transfer_counterpart_account_id: input.fromAccountId },
  ];
  for (const leg of legs) {
    const { error } = await client
      .from('flux_transactions')
      .update({
        account_id: leg.account_id,
        transfer_counterpart_account_id: leg.transfer_counterpart_account_id,
        description: input.description,
        amount_cents: input.amountCents,
        occurred_on: input.date,
      })
      .eq('user_id', input.userId)
      .eq('transfer_group_id', input.groupId)
      .eq('transfer_leg', leg.leg);
    if (error) {
      if (isSchemaMissingError(error)) {
        throw new Error('Falta aplicar a migration da transferência (20261214220000) no Supabase. Nada foi alterado nesta perna.');
      }
      throw error;
    }
  }
}

/** Exclui as duas pernas do grupo juntas. */
export async function deleteTransferGroup(groupId: string, userId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { error } = await fluxSupabase
    .from('flux_transactions')
    .delete()
    .eq('user_id', userId)
    .eq('transfer_group_id', groupId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// E-mail (Gmail/Outlook) somente leitura — regras puras em src/email.ts,
// trabalho pesado na edge function email-documents. O cliente nunca vê
// token: só provedor, e-mail mascarado, status e última sincronização.
// Sem migration/secrets/apps OAuth, o status volta "aguardando
// configuração" e a tela mostra o passo a passo — nada fingido.
// ---------------------------------------------------------------------------

export type { EmailProvider } from './email';

export type EmailConnection = {
  id: string;
  provider: EmailProvider;
  email_masked: string | null;
  status: string;
  last_sync_at: string | null;
  last_sync_summary: {
    messages_examined?: number; imported?: number; duplicates?: number;
    skipped?: number; errors?: number;
  } | null;
  last_error: string | null;
  search_terms: string[] | null;
  window_days: number | null;
};

export type EmailStatus = {
  configured: Record<EmailProvider, boolean>;
  missing: Record<EmailProvider, string[]>;
  migration_applied: boolean;
  connections: EmailConnection[];
  pending_review: number;
  redirect_uri: string;
};

export type EmailSyncResult = {
  provider: EmailProvider;
  terms: string[];
  window_days: number;
  messages_examined: number;
  imported: number;
  duplicates: number;
  skipped: number;
  errors: number;
};

export class EmailFunctionError extends Error {
  code: string;
  missing: string[];
  constructor(message: string, code: string, missing: string[] = []) {
    super(message);
    this.code = code;
    this.missing = missing;
  }
}

async function invokeEmailFunction<T>(body: Record<string, unknown>): Promise<T> {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.functions.invoke('email-documents', { body });
  if (error) {
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const parsed = await context.clone().json() as {
          error?: string; code?: string; missing?: string[];
        };
        if (parsed.error || parsed.code) {
          throw new EmailFunctionError(
            parsed.error || 'Não foi possível concluir a ação de e-mail.',
            parsed.code || 'email_failed',
            parsed.missing ?? [],
          );
        }
      } catch (parseError) {
        if (parseError instanceof EmailFunctionError) throw parseError;
      }
      if (context.status === 404) {
        throw new EmailFunctionError(
          'A função de e-mail ainda não foi publicada no Supabase.',
          'function_not_deployed',
        );
      }
    }
    throw error;
  }
  return data as T;
}

export const getEmailStatus = () =>
  invokeEmailFunction<EmailStatus>({ action: 'status' });

export const startEmailConnect = (provider: EmailProvider) =>
  invokeEmailFunction<{ auth_url: string; provider: EmailProvider }>({
    action: 'start', provider,
  });

export const syncEmailDocuments = (
  provider: EmailProvider,
  terms: string[],
  windowDays: number,
) => invokeEmailFunction<EmailSyncResult>({
  action: 'sync', provider, terms, window_days: windowDays,
});

export const disconnectEmail = (provider: EmailProvider) =>
  invokeEmailFunction<{ provider: EmailProvider; disconnected: boolean; revoked_at_provider: boolean }>({
    action: 'disconnect', provider,
  });

// ---------------------------------------------------------------------------
// Senhas de PDF por tipo de documento (regras puras em
// src/documentPasswords.ts, trabalho pesado na edge function
// document-passwords). O cliente nunca vê o valor: só rótulo +
// "salva". O desbloqueio acontece no servidor e devolve só o
// texto/imagens extraídos, no mesmo formato de preparePdfForAnalysis.
// Sem migration/deploy, o estado volta "aguardando configuração".
// ---------------------------------------------------------------------------

export type DocumentPasswordEntry = {
  id: string;
  label: string;
  saved: true;
  created_at: string;
  updated_at: string;
};

export type DocumentPasswordsStatus = {
  configured: boolean;
  migration_applied: boolean;
  passwords: DocumentPasswordEntry[];
};

export class DocumentPasswordsFunctionError extends Error {
  code: string;
  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

async function invokeDocumentPasswordsFunction<T>(body: Record<string, unknown>): Promise<T> {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.functions.invoke('document-passwords', { body });
  if (error) {
    const context = (error as { context?: Response }).context;
    if (context) {
      try {
        const parsed = await context.clone().json() as { error?: string; code?: string };
        if (parsed.error || parsed.code) {
          throw new DocumentPasswordsFunctionError(
            parsed.error || 'Não foi possível concluir a ação de senhas de documentos.',
            parsed.code || 'document_passwords_failed',
          );
        }
      } catch (parseError) {
        if (parseError instanceof DocumentPasswordsFunctionError) throw parseError;
      }
      if (context.status === 404) {
        throw new DocumentPasswordsFunctionError(
          'A função de senhas de documentos ainda não foi publicada no Supabase.',
          'function_not_deployed',
        );
      }
    }
    throw error;
  }
  return data as T;
}

export const listDocumentPasswords = () =>
  invokeDocumentPasswordsFunction<DocumentPasswordsStatus>({ action: 'list' });

export const saveDocumentPassword = (label: string, password: string) =>
  invokeDocumentPasswordsFunction<{ password: DocumentPasswordEntry; replaced: boolean }>({
    action: 'save', label, password,
  });

export const deleteDocumentPassword = (id: string) =>
  invokeDocumentPasswordsFunction<{ deleted: boolean }>({ action: 'delete', id });

/**
 * Desbloqueia no servidor o PDF de um documento já salvo, tentando as
 * senhas cadastradas (a do tipo correspondente primeiro). Devolve o
 * mesmo PdfAnalysisInput da leitura local; se nenhuma senha abrir,
 * lança DocumentPasswordsFunctionError com a mensagem honesta.
 */
export async function unlockDocumentPdf(documentId: string): Promise<PdfAnalysisInput> {
  const result = await invokeDocumentPasswordsFunction<{
    protected: boolean;
    unlocked: boolean;
    extracted_text: string;
    page_images: Array<{ page: number; data_url: string }>;
  }>({ action: 'unlock', document_id: documentId });
  return { extracted_text: result.extracted_text, page_images: result.page_images };
}
